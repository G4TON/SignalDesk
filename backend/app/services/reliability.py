"""Model quality monitoring, out-of-sample outcome tracking, and signal suspension."""

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.time_utils import ensure_utc_required
from app.db.models import (
    ForecastOutcome,
    ForecastRun,
    ModelReliabilitySnapshot,
    PaperTrade,
)
from app.schemas.enums import OutcomeSourceType
from app.services.audit import record_audit_event


def record_forecast_outcome(
    db: Session,
    *,
    forecast: ForecastRun,
    realized_price: float,
    benchmark_return: float,
    realized_at: datetime,
    actor_user_id: str | None = None,
    source_type: OutcomeSourceType = OutcomeSourceType.MANUAL,
    paper_trade_id: str | None = None,
) -> ModelReliabilitySnapshot:
    """Record realized outcome for an existing forecast (preventing look-ahead bias & double counting)."""
    realized_return = round((realized_price - forecast.starting_price) / forecast.starting_price, 5)
    expected_net = (
        forecast.net_expected_return
        if forecast.net_expected_return is not None
        else forecast.expected_return
    )
    within_interval = forecast.lower_estimate <= realized_return <= forecast.upper_estimate
    direction_correct = (realized_return >= 0 and expected_net >= 0) or (
        realized_return < 0 and expected_net < 0
    )
    abs_error = round(abs(realized_return - expected_net), 5)

    existing = db.scalar(
        select(ForecastOutcome).where(ForecastOutcome.forecast_id == forecast.forecast_id)
    )
    if existing:
        if source_type == OutcomeSourceType.PAPER_TRADE:
            # Never overwrite or double-count if an outcome for this forecast already exists
            return get_latest_reliability(db)
        existing.realized_price = realized_price
        existing.realized_return = realized_return
        existing.benchmark_return = benchmark_return
        existing.within_interval = within_interval
        existing.direction_correct = direction_correct
        existing.abs_error = abs_error
        existing.realized_at = ensure_utc_required(realized_at)
    else:
        if paper_trade_id:
            dup_trade = db.scalar(
                select(ForecastOutcome).where(ForecastOutcome.paper_trade_id == paper_trade_id)
            )
            if dup_trade:
                return get_latest_reliability(db)
        db.add(
            ForecastOutcome(
                forecast_id=forecast.forecast_id,
                paper_trade_id=paper_trade_id,
                instrument_id=forecast.instrument_id,
                ticker=forecast.ticker,
                source_type=source_type.value,
                starting_price=forecast.starting_price,
                predicted_return=expected_net,
                realized_price=realized_price,
                realized_return=realized_return,
                benchmark_return=benchmark_return,
                within_interval=within_interval,
                direction_correct=direction_correct,
                abs_error=abs_error,
                realized_at=ensure_utc_required(realized_at),
            )
        )
    db.flush()

    snapshot = evaluate_model_reliability(db, actor_user_id=actor_user_id)
    return snapshot


def record_closed_trade_outcome(
    db: Session,
    *,
    trade: PaperTrade,
    entry_price: float,
    realized_price: float,
    benchmark_return: float,
    forecast_id: str | None = None,
    actor_user_id: str | None = None,
) -> ModelReliabilitySnapshot | None:
    """Automatically record a Track Record entry when a paper position closes (without double-counting)."""
    if entry_price <= 0 or realized_price <= 0:
        return None
    existing_by_trade = db.scalar(
        select(ForecastOutcome).where(ForecastOutcome.paper_trade_id == trade.trade_id)
    )
    if existing_by_trade:
        return get_latest_reliability(db)

    if forecast_id:
        fct = db.get(ForecastRun, forecast_id)
        if fct:
            existing_fct = db.scalar(
                select(ForecastOutcome).where(ForecastOutcome.forecast_id == fct.forecast_id)
            )
            if existing_fct:
                return get_latest_reliability(db)
            return record_forecast_outcome(
                db,
                forecast=fct,
                realized_price=realized_price,
                benchmark_return=benchmark_return,
                realized_at=ensure_utc_required(trade.executed_at),
                actor_user_id=actor_user_id,
                source_type=OutcomeSourceType.PAPER_TRADE,
                paper_trade_id=trade.trade_id,
            )

    realized_return = round((realized_price - entry_price) / entry_price, 5)
    # Without a specific forecast reference, evaluate long directional alignment cleanly
    predicted_return = 0.0
    direction_correct = realized_return >= 0
    abs_error = round(abs(realized_return - predicted_return), 5)
    db.add(
        ForecastOutcome(
            forecast_id=None,
            paper_trade_id=trade.trade_id,
            instrument_id=trade.instrument_id,
            ticker=trade.ticker,
            source_type=OutcomeSourceType.PAPER_TRADE.value,
            starting_price=entry_price,
            predicted_return=predicted_return,
            realized_price=realized_price,
            realized_return=realized_return,
            benchmark_return=benchmark_return,
            within_interval=True,
            direction_correct=direction_correct,
            abs_error=abs_error,
            realized_at=ensure_utc_required(trade.executed_at),
        )
    )
    db.flush()
    return evaluate_model_reliability(db, actor_user_id=actor_user_id)


def evaluate_model_reliability(
    db: Session, *, actor_user_id: str | None = None
) -> ModelReliabilitySnapshot:
    """Compute walk-forward reliability metrics using configurable warming and drift windows."""
    settings = get_settings()
    outcomes = list(
        db.scalars(select(ForecastOutcome).order_by(ForecastOutcome.realized_at.asc())).all()
    )
    n = len(outcomes)
    min_samples = settings.reliability_warming_min_samples
    drift_win = settings.reliability_drift_window
    is_warming_up = n < min_samples

    if n == 0:
        snap = ModelReliabilitySnapshot(
            model_version=settings.model_version,
            formula_version=settings.formula_version,
            evaluated_forecasts=0,
            directional_accuracy=None,
            mean_absolute_error=None,
            interval_coverage_rate=None,
            benchmark_excess_return=None,
            drift_score=0.0,
            is_calibrated=False,
            is_warming_up=True,
            signals_suspended=False,
            suspension_reason=None,
            evaluated_at=datetime.now(UTC),
        )
        db.add(snap)
        db.flush()
        return snap

    dir_acc = round(sum(1 for o in outcomes if o.direction_correct) / n, 4)
    mae = round(sum(o.abs_error for o in outcomes) / n, 5)
    coverage = round(sum(1 for o in outcomes if o.within_interval) / n, 4)
    excess = round(sum((o.realized_return - o.benchmark_return) for o in outcomes) / n, 5)

    # Drift compares configurable recent window MAE & directional accuracy against baseline
    recent = outcomes[-min(drift_win, n) :]
    recent_mae = sum(o.abs_error for o in recent) / len(recent)
    recent_dir_acc = sum(1 for o in recent if o.direction_correct) / len(recent)
    drift_score = round(abs(recent_mae - 0.04) + max(0.0, 0.50 - recent_dir_acc) * 0.25, 4)

    is_calibrated = (not is_warming_up) and coverage >= 0.65
    signals_suspended = False
    suspension_reason = None
    if n >= min(3, min_samples) and (
        recent_dir_acc < 0.40
        or recent_mae > 0.18
        or drift_score > settings.reliability_drift_suspend_threshold
    ):
        signals_suspended = True
        suspension_reason = (
            f"Model reliability degraded (recent_dir_accuracy={recent_dir_acc:.1%}, recent_mae={recent_mae:.2%}, "
            f"drift={drift_score:.3f}); active signals suspended pending recalibration."
        )

    snap = ModelReliabilitySnapshot(
        model_version=settings.model_version,
        formula_version=settings.formula_version,
        evaluated_forecasts=n,
        directional_accuracy=dir_acc,
        mean_absolute_error=mae,
        interval_coverage_rate=coverage,
        benchmark_excess_return=excess,
        drift_score=drift_score,
        is_calibrated=is_calibrated,
        is_warming_up=is_warming_up,
        signals_suspended=signals_suspended,
        suspension_reason=suspension_reason,
        evaluated_at=datetime.now(UTC),
    )
    db.add(snap)
    db.flush()

    record_audit_event(
        db,
        action="MODEL_RELIABILITY_EVALUATED",
        resource_type="model_reliability",
        resource_id=snap.reliability_id,
        actor_user_id=actor_user_id,
        payload_summary={
            "evaluated_forecasts": n,
            "is_warming_up": is_warming_up,
            "directional_accuracy": dir_acc,
            "drift_score": drift_score,
            "is_calibrated": is_calibrated,
            "signals_suspended": signals_suspended,
        },
    )
    return snap


def get_latest_reliability(db: Session) -> ModelReliabilitySnapshot:
    """Return latest reliability snapshot, creating an initial uncalibrated record if none exists."""
    latest = db.scalar(
        select(ModelReliabilitySnapshot)
        .order_by(ModelReliabilitySnapshot.evaluated_at.desc())
        .limit(1)
    )
    if latest:
        return latest
    return evaluate_model_reliability(db)
