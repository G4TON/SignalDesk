"""BUY/SELL signals and forecast endpoints."""

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import enforce_rate_limit, get_optional_user
from app.api.serializers import serialize_forecast, serialize_signal
from app.db.models import ForecastRun, MarketSnapshot, ScenarioRun, SignalRecord, User
from app.db.session import get_db
from app.schemas.api import ForecastOut, ForecastRerunRequest, SignalOut, SignalTransitionRequest
from app.schemas.enums import RunScope, ScenarioStatus
from app.services.forecast import generate_deterministic_forecast
from app.services.market_data import (
    capture_market_snapshot,
    resolve_instrument,
    seed_instruments_if_empty,
)
from app.services.scenario import build_scenario_context
from app.services.signals import (
    build_signal_dedup_key,
    create_or_update_signal_from_forecast,
    revalidate_signal,
    transition_signal_state,
)
from app.services.verification import (
    safe_ingest_live_news_for_instrument,
    seed_verified_claims_for_instrument,
)

router = APIRouter(tags=["Signals & Forecasts"], dependencies=[Depends(enforce_rate_limit)])


@router.get("/signals", response_model=list[SignalOut])
def list_signals(
    run_scope: RunScope | None = Query(default=None),
    instrument_id: str | None = Query(default=None),
    db: Session = Depends(get_db),
    user: User | None = Depends(get_optional_user),
) -> list[SignalOut]:
    stmt = select(SignalRecord).order_by(SignalRecord.updated_at.desc()).limit(100)
    if run_scope:
        stmt = stmt.where(SignalRecord.run_scope == run_scope.value)
    if instrument_id:
        stmt = stmt.where(SignalRecord.instrument_id == instrument_id)
    rows = list(db.scalars(stmt).all())
    visible: list[SignalOut] = []
    seen_keys: set[str] = set()
    for sig in rows:
        if sig.run_scope == RunScope.SCENARIO.value and (not user or sig.user_id != user.user_id):
            continue
        dedup_key = sig.dedup_key or build_signal_dedup_key(
            instrument_id=sig.instrument_id,
            run_scope=sig.run_scope,
            forecast_horizon=getattr(sig, "forecast_horizon", "30D"),
            return_definition=getattr(sig, "return_definition", "TOTAL_RETURN"),
            scenario_id=sig.scenario_id,
        )
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)
        latest_snap = db.scalar(
            select(MarketSnapshot)
            .where(MarketSnapshot.instrument_id == sig.instrument_id)
            .order_by(MarketSnapshot.fetched_at.desc())
            .limit(1)
        )
        sig = revalidate_signal(db, sig, latest_snap.raw_price if latest_snap else None)
        fct = db.get(ForecastRun, sig.forecast_id)
        ref_price = latest_snap.raw_price if latest_snap else (fct.starting_price if fct else None)
        visible.append(serialize_signal(sig, reference_price=ref_price))
    return visible


@router.get("/signals/{signal_id}", response_model=SignalOut)
def get_signal(
    signal_id: str,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_optional_user),
) -> SignalOut:
    sig = db.get(SignalRecord, signal_id)
    if not sig:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Signal not found.")
    if sig.run_scope == RunScope.SCENARIO.value and (not user or sig.user_id != user.user_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Access denied to scenario signal."
        )
    latest_snap = db.scalar(
        select(MarketSnapshot)
        .where(MarketSnapshot.instrument_id == sig.instrument_id)
        .order_by(MarketSnapshot.fetched_at.desc())
        .limit(1)
    )
    sig = revalidate_signal(db, sig, latest_snap.raw_price if latest_snap else None)
    fct = db.get(ForecastRun, sig.forecast_id)
    ref_price = latest_snap.raw_price if latest_snap else (fct.starting_price if fct else None)
    return serialize_signal(sig, reference_price=ref_price)


@router.post("/signals/{signal_id}/transition", response_model=SignalOut)
def transition_signal(
    signal_id: str,
    body: SignalTransitionRequest,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_optional_user),
) -> SignalOut:
    sig = db.get(SignalRecord, signal_id)
    if not sig:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Signal not found.")
    if sig.run_scope == RunScope.SCENARIO.value and (not user or sig.user_id != user.user_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Access denied to scenario signal."
        )
    try:
        updated = transition_signal_state(
            db,
            signal=sig,
            target_state=body.target_state,
            reason=body.reason,
            actor_user_id=user.user_id if user else None,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return serialize_signal(updated)


@router.get("/forecasts/{forecast_id}", response_model=ForecastOut)
def get_forecast(
    forecast_id: str,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_optional_user),
) -> ForecastOut:
    fct = db.get(ForecastRun, forecast_id)
    if not fct:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Forecast run not found.")
    if fct.run_scope == RunScope.SCENARIO.value and (not user or fct.user_id != user.user_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Access denied to scenario forecast."
        )
    return serialize_forecast(db, fct)


@router.post(
    "/forecasts/{instrument_id}/rerun",
    response_model=ForecastOut,
    status_code=status.HTTP_201_CREATED,
)
def rerun_analysis(
    instrument_id: str,
    body: ForecastRerunRequest,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_optional_user),
) -> ForecastOut:
    seed_instruments_if_empty(db)
    inst = resolve_instrument(db, instrument_id)
    if not inst:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Instrument not found.")
    seed_verified_claims_for_instrument(db, inst)

    if body.scenario_id:
        if not user:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Authentication required for scenario rerun.",
            )
        scen = db.get(ScenarioRun, body.scenario_id)
        if not scen or scen.user_id != user.user_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Scenario not found.")
        if scen.status != ScenarioStatus.ACTIVE.value:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot rerun forecast on an invalidated scenario.",
            )
        base_fct = db.get(ForecastRun, scen.baseline_forecast_id)
        if base_fct and base_fct.instrument_id != inst.instrument_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Scenario baseline forecast belongs to a different instrument.",
            )
        snap = db.get(MarketSnapshot, scen.baseline_snapshot_id)
        if not snap:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Baseline snapshot missing."
            )
        fct = generate_deterministic_forecast(
            db,
            instrument=inst,
            snapshot=snap,
            forecast_horizon=body.forecast_horizon,
            return_definition=body.return_definition,
            run_scope=RunScope.SCENARIO,
            baseline_forecast_id=scen.baseline_forecast_id,
            scenario_id=scen.scenario_id,
            user_id=user.user_id,
            included_claim_ids=list(scen.included_claim_ids or []),
            scenario_context=build_scenario_context(scen),
        )
        scen.latest_scenario_forecast_id = fct.forecast_id
    else:
        safe_ingest_live_news_for_instrument(db, inst, max_new_claims=3)
        snap = capture_market_snapshot(db, inst)
        fct = generate_deterministic_forecast(
            db,
            instrument=inst,
            snapshot=snap,
            forecast_horizon=body.forecast_horizon,
            return_definition=body.return_definition,
            run_scope=RunScope.BASELINE,
            user_id=user.user_id if user else None,
        )
    create_or_update_signal_from_forecast(
        db,
        forecast=fct,
        snapshot=snap,
        user_id=user.user_id if user else None,
    )
    return serialize_forecast(db, fct)
