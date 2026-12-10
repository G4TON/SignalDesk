"""Educational paper-trading portfolio, order book, risk, analytics & corporate-action routes."""

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import enforce_rate_limit, get_current_user
from app.api.serializers import (
    serialize_corporate_action,
    serialize_order,
    serialize_portfolio,
    serialize_trade,
)
from app.core.time_utils import ensure_utc_required
from app.db.models import (
    CorporateAction,
    IdempotencyRecord,
    PaperOrder,
    PaperPortfolio,
    PaperPosition,
    PaperTrade,
    ScenarioRun,
    SignalRecord,
    User,
)
from app.db.session import get_db
from app.schemas.api import (
    ClosePositionRequest,
    CorporateActionOut,
    CorporateActionRequest,
    PaperOrderOut,
    PaperOrderSubmitResponse,
    PaperPortfolioOut,
    PaperTradeOut,
    PaperTradeRequest,
    PortfolioAnalyticsOut,
    PortfolioCreateRequest,
    PortfolioResetRequest,
)
from app.schemas.enums import OrderStatus, RunScope, ScenarioStatus, SignalState, TradeSide
from app.services.market_data import (
    capture_market_snapshot,
    resolve_instrument,
    seed_instruments_if_empty,
)
from app.services.paper_analytics import (
    apply_corporate_action,
    compute_portfolio_analytics,
    export_trades_csv,
)
from app.services.paper_orders import (
    cancel_paper_order,
    evaluate_stop_target_triggers,
    submit_paper_order,
)
from app.services.paper_trading import (
    create_paper_portfolio,
    execute_paper_trade,
    get_or_create_baseline_portfolio,
    reset_paper_portfolio,
)

router = APIRouter(
    prefix="/portfolios", tags=["Paper Trading"], dependencies=[Depends(enforce_rate_limit)]
)


def _load_owned_portfolio(db: Session, portfolio_id: str, user_id: str) -> PaperPortfolio:
    portfolio = db.get(PaperPortfolio, portfolio_id)
    if not portfolio:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Paper portfolio not found."
        )
    if portfolio.user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Access denied to portfolio."
        )
    return portfolio


def _validate_signal_guardrail(
    db: Session,
    *,
    signal_id: str | None,
    portfolio: PaperPortfolio,
    instrument_id: str,
    side: TradeSide,
    ref_price: float,
    user_id: str,
    override_confirmed: bool,
) -> None:
    if not signal_id:
        return
    sig = db.get(SignalRecord, signal_id)
    if not sig:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Signal not found.")
    if sig.run_scope == RunScope.SCENARIO.value and sig.user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Access denied to scenario signal."
        )
    if sig.run_scope != portfolio.run_scope:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Signal scope (BASELINE vs SCENARIO) must match portfolio scope.",
        )
    if sig.instrument_id != instrument_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Signal instrument does not match requested trade instrument.",
        )

    if side == TradeSide.BUY:
        if sig.state in {SignalState.EXPIRED.value, SignalState.CLOSED.value, SignalState.WAIT.value}:
            if not override_confirmed:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Cannot execute BUY against signal in {sig.state} state without explicit override confirmation.",
                )
        expiry = ensure_utc_required(sig.forecast_expiry)
        if datetime.now(UTC) >= expiry and not override_confirmed:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Signal has expired; explicit override confirmation required to trade anyway.",
            )
        if sig.state != SignalState.BUY_CONDITION_MET.value and not override_confirmed:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Signal state is {sig.state} (not BUY_CONDITION_MET); explicit override confirmation required.",
            )
        if (
            ref_price < sig.eligible_entry_min or ref_price > sig.eligible_entry_max
        ) and not override_confirmed:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    f"Reference price ₹{ref_price:.2f} is outside entry band "
                    f"₹{sig.eligible_entry_min:.2f}–₹{sig.eligible_entry_max:.2f}; explicit override required."
                ),
            )


@router.get("", response_model=list[PaperPortfolioOut])
def list_portfolios(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[PaperPortfolioOut]:
    get_or_create_baseline_portfolio(db, user.user_id)
    rows = db.scalars(
        select(PaperPortfolio)
        .where(PaperPortfolio.user_id == user.user_id)
        .order_by(PaperPortfolio.created_at.asc())
    ).all()
    out: list[PaperPortfolioOut] = []
    for p in rows:
        evaluate_stop_target_triggers(db, portfolio=p)
        out.append(serialize_portfolio(db, p))
    return out


@router.post("", response_model=PaperPortfolioOut, status_code=status.HTTP_201_CREATED)
def create_portfolio(
    body: PortfolioCreateRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> PaperPortfolioOut:
    pf = create_paper_portfolio(
        db,
        user_id=user.user_id,
        name=body.name,
        initial_capital=body.initial_capital,
        product_type=body.product_type,
        max_position_pct=body.max_position_pct,
        max_sector_exposure_pct=body.max_sector_exposure_pct,
        max_positions=body.max_positions,
        daily_loss_limit_pct=body.daily_loss_limit_pct,
        risk_per_trade_pct=body.risk_per_trade_pct,
    )
    return serialize_portfolio(db, pf)


@router.post("/{portfolio_id}/reset", response_model=PaperPortfolioOut)
def reset_portfolio(
    portfolio_id: str,
    body: PortfolioResetRequest | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> PaperPortfolioOut:
    portfolio = _load_owned_portfolio(db, portfolio_id, user.user_id)
    reset_pf = reset_paper_portfolio(
        db,
        portfolio=portfolio,
        starting_capital=body.starting_capital if body else None,
        actor_user_id=user.user_id,
    )
    return serialize_portfolio(db, reset_pf)


@router.post("/trades", response_model=PaperTradeOut, status_code=status.HTTP_201_CREATED)
def submit_paper_trade(
    body: PaperTradeRequest,
    idempotency_key_header: str | None = Header(default=None, alias="Idempotency-Key"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> PaperTradeOut:
    portfolio = _load_owned_portfolio(db, body.portfolio_id, user.user_id)
    if portfolio.run_scope == RunScope.SCENARIO.value and portfolio.scenario_id:
        scen = db.get(ScenarioRun, portfolio.scenario_id)
        if not scen or scen.status != ScenarioStatus.ACTIVE.value:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot execute paper trades in an invalidated scenario portfolio.",
            )

    idp_key = body.idempotency_key or idempotency_key_header
    if idp_key:
        existing_idp = db.scalar(
            select(IdempotencyRecord).where(
                IdempotencyRecord.user_id == user.user_id,
                IdempotencyRecord.endpoint == "paper_trade",
                IdempotencyRecord.idempotency_key == idp_key,
            )
        )
        if existing_idp and existing_idp.response_body.get("trade_id"):
            existing_trade = db.get(PaperTrade, existing_idp.response_body["trade_id"])
            if existing_trade:
                return serialize_trade(existing_trade)

    seed_instruments_if_empty(db)
    inst = resolve_instrument(db, body.instrument_id)
    if not inst:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Instrument not found.")

    snap = capture_market_snapshot(db, inst)
    _validate_signal_guardrail(
        db,
        signal_id=body.signal_id,
        portfolio=portfolio,
        instrument_id=inst.instrument_id,
        side=body.side,
        ref_price=float(snap.raw_price),
        user_id=user.user_id,
        override_confirmed=body.override_confirmed,
    )

    trade = execute_paper_trade(
        db,
        portfolio=portfolio,
        instrument=inst,
        side=body.side,
        requested_quantity=body.quantity,
        order_type=body.order_type.value,
        product_type=body.product_type,
        limit_price=body.limit_price,
        stop_loss_price=body.stop_loss_price,
        take_profit_price=body.take_profit_price,
        signal_id=body.signal_id,
        override_confirmed=body.override_confirmed,
        notes=body.notes,
        idempotency_key=idp_key,
        snapshot_override=snap,
    )
    if idp_key:
        db.add(
            IdempotencyRecord(
                user_id=user.user_id,
                endpoint="paper_trade",
                idempotency_key=idp_key,
                request_hash=f"{portfolio.portfolio_id}:{inst.instrument_id}:{body.quantity}",
                response_status=201,
                response_body={"trade_id": trade.trade_id},
            )
        )
        db.flush()
    return serialize_trade(trade)


@router.post(
    "/orders",
    response_model=PaperOrderSubmitResponse,
    status_code=status.HTTP_201_CREATED,
)
def submit_order(
    body: PaperTradeRequest,
    idempotency_key_header: str | None = Header(default=None, alias="Idempotency-Key"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> PaperOrderSubmitResponse:
    portfolio = _load_owned_portfolio(db, body.portfolio_id, user.user_id)
    if portfolio.run_scope == RunScope.SCENARIO.value and portfolio.scenario_id:
        scen = db.get(ScenarioRun, portfolio.scenario_id)
        if not scen or scen.status != ScenarioStatus.ACTIVE.value:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot submit paper orders in an invalidated scenario portfolio.",
            )

    seed_instruments_if_empty(db)
    inst = resolve_instrument(db, body.instrument_id)
    if not inst:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Instrument not found.")

    snap = capture_market_snapshot(db, inst)
    _validate_signal_guardrail(
        db,
        signal_id=body.signal_id,
        portfolio=portfolio,
        instrument_id=inst.instrument_id,
        side=body.side,
        ref_price=float(snap.raw_price),
        user_id=user.user_id,
        override_confirmed=body.override_confirmed,
    )

    try:
        st, trade, order, msg = submit_paper_order(
            db,
            portfolio=portfolio,
            instrument=inst,
            side=body.side,
            quantity=body.quantity,
            order_type=body.order_type,
            product_type=body.product_type,
            limit_price=body.limit_price,
            trigger_price=body.trigger_price,
            stop_loss_price=body.stop_loss_price,
            take_profit_price=body.take_profit_price,
            signal_id=body.signal_id,
            override_confirmed=body.override_confirmed,
            notes=body.notes,
            idempotency_key=body.idempotency_key or idempotency_key_header,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return PaperOrderSubmitResponse(
        status=st,
        trade=serialize_trade(trade) if trade else None,
        order=serialize_order(order) if order else None,
        message=msg,
    )


@router.get("/{portfolio_id}/orders", response_model=list[PaperOrderOut])
def list_orders(
    portfolio_id: str,
    status_filter: OrderStatus | None = Query(default=None, alias="status"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[PaperOrderOut]:
    _load_owned_portfolio(db, portfolio_id, user.user_id)
    stmt = (
        select(PaperOrder)
        .where(PaperOrder.portfolio_id == portfolio_id)
        .order_by(PaperOrder.created_at.desc())
        .limit(100)
    )
    if status_filter:
        stmt = stmt.where(PaperOrder.status == status_filter.value)
    rows = list(db.scalars(stmt).all())
    return [serialize_order(o) for o in rows]


@router.post("/{portfolio_id}/orders/{order_id}/cancel", response_model=PaperOrderOut)
def cancel_order(
    portfolio_id: str,
    order_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> PaperOrderOut:
    portfolio = _load_owned_portfolio(db, portfolio_id, user.user_id)
    try:
        cancelled = cancel_paper_order(
            db, portfolio=portfolio, order_id=order_id, actor_user_id=user.user_id
        )
    except KeyError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return serialize_order(cancelled)


@router.post(
    "/{portfolio_id}/positions/{instrument_id}/close",
    response_model=PaperTradeOut,
    status_code=status.HTTP_201_CREATED,
)
def close_position(
    portfolio_id: str,
    instrument_id: str,
    body: ClosePositionRequest | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> PaperTradeOut:
    portfolio = _load_owned_portfolio(db, portfolio_id, user.user_id)
    inst = resolve_instrument(db, instrument_id)
    if not inst:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Instrument not found.")
    pos = db.scalar(
        select(PaperPosition).where(
            PaperPosition.portfolio_id == portfolio.portfolio_id,
            PaperPosition.instrument_id == inst.instrument_id,
        )
    )
    if not pos or pos.quantity <= 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"No open position held in {inst.ticker}.",
        )
    sell_qty = body.quantity if (body and body.quantity is not None) else pos.quantity
    trade = execute_paper_trade(
        db,
        portfolio=portfolio,
        instrument=inst,
        side=TradeSide.SELL,
        requested_quantity=sell_qty,
        order_type="MARKET",
        signal_id=pos.signal_id,
        notes=(body.notes if body and body.notes else "Closed position from holdings table."),
        trigger_reason="POSITION_CLOSE",
        idempotency_key=body.idempotency_key if body else None,
    )
    return serialize_trade(trade)


@router.post("/{portfolio_id}/evaluate-triggers", response_model=list[PaperTradeOut])
def trigger_check(
    portfolio_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[PaperTradeOut]:
    portfolio = _load_owned_portfolio(db, portfolio_id, user.user_id)
    trades = evaluate_stop_target_triggers(db, portfolio=portfolio)
    return [serialize_trade(t) for t in trades]


@router.get("/{portfolio_id}/trades", response_model=list[PaperTradeOut])
def list_portfolio_trades(
    portfolio_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[PaperTradeOut]:
    _load_owned_portfolio(db, portfolio_id, user.user_id)
    rows = db.scalars(
        select(PaperTrade)
        .where(PaperTrade.portfolio_id == portfolio_id)
        .order_by(PaperTrade.executed_at.desc())
        .limit(100)
    ).all()
    return [serialize_trade(t) for t in rows]


@router.get("/{portfolio_id}/trades/export")
def export_portfolio_trades_csv(
    portfolio_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> Response:
    _load_owned_portfolio(db, portfolio_id, user.user_id)
    rows = list(
        db.scalars(
            select(PaperTrade)
            .where(PaperTrade.portfolio_id == portfolio_id)
            .order_by(PaperTrade.executed_at.desc())
            .limit(500)
        ).all()
    )
    csv_body = export_trades_csv(rows)
    return Response(
        content=csv_body,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="trades_{portfolio_id}.csv"'},
    )


@router.get("/{portfolio_id}/analytics", response_model=PortfolioAnalyticsOut)
def get_portfolio_analytics(
    portfolio_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> PortfolioAnalyticsOut:
    portfolio = _load_owned_portfolio(db, portfolio_id, user.user_id)
    return PortfolioAnalyticsOut.model_validate(compute_portfolio_analytics(db, portfolio))


@router.post(
    "/corporate-actions",
    response_model=CorporateActionOut,
    status_code=status.HTTP_201_CREATED,
)
def record_corporate_action(
    body: CorporateActionRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> CorporateActionOut:
    seed_instruments_if_empty(db)
    inst = resolve_instrument(db, body.instrument_id)
    if not inst:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Instrument not found.")
    action = apply_corporate_action(
        db,
        instrument=inst,
        action_type=body.action_type,
        ratio_or_amount=body.ratio_or_amount,
        ex_date=body.ex_date,
        notes=body.notes,
        actor_user_id=user.user_id,
    )
    return serialize_corporate_action(action)


@router.get("/corporate-actions/history", response_model=list[CorporateActionOut])
def list_corporate_actions(
    instrument_id: str | None = Query(default=None),
    db: Session = Depends(get_db),
    _user: User = Depends(get_current_user),
) -> list[CorporateActionOut]:
    stmt = select(CorporateAction).order_by(CorporateAction.ex_date.desc()).limit(50)
    if instrument_id:
        stmt = stmt.where(CorporateAction.instrument_id == instrument_id)
    return [serialize_corporate_action(a) for a in db.scalars(stmt).all()]
