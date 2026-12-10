"""BUY/SELL Signal Engine with idempotent upsert, strict transitions, risk/reward & blocker checks."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.time_utils import ensure_utc_required
from app.db.models import (
    ForecastOutcome,
    ForecastRun,
    MarketSnapshot,
    ModelReliabilitySnapshot,
    SignalRecord,
    SignalTransition,
)
from app.schemas.enums import MarketSessionStatus, SignalState
from app.services.audit import record_audit_event
from app.services.forecast import HORIZON_DAYS

# Explicit directed state transition graph enforced by backend
ALLOWED_SIGNAL_TRANSITIONS: dict[SignalState, set[SignalState]] = {
    SignalState.NO_SIGNAL: {SignalState.WATCH, SignalState.BUY_CONDITION_MET, SignalState.WAIT},
    SignalState.WATCH: {
        SignalState.BUY_CONDITION_MET,
        SignalState.WAIT,
        SignalState.RECHECK_REQUIRED,
        SignalState.EXPIRED,
        SignalState.NO_SIGNAL,
    },
    SignalState.BUY_CONDITION_MET: {
        SignalState.HOLD,
        SignalState.WAIT,
        SignalState.RECHECK_REQUIRED,
        SignalState.EXPIRED,
        SignalState.EXIT_CONDITION_MET,
    },
    SignalState.HOLD: {
        SignalState.EXIT_CONDITION_MET,
        SignalState.RECHECK_REQUIRED,
        SignalState.EXPIRED,
        SignalState.CLOSED,
    },
    SignalState.EXIT_CONDITION_MET: {
        SignalState.CLOSED,
        SignalState.RECHECK_REQUIRED,
        SignalState.EXPIRED,
    },
    SignalState.WAIT: {
        SignalState.WATCH,
        SignalState.BUY_CONDITION_MET,
        SignalState.RECHECK_REQUIRED,
        SignalState.EXPIRED,
        SignalState.NO_SIGNAL,
    },
    SignalState.RECHECK_REQUIRED: {
        SignalState.WATCH,
        SignalState.BUY_CONDITION_MET,
        SignalState.HOLD,
        SignalState.WAIT,
        SignalState.EXPIRED,
        SignalState.NO_SIGNAL,
    },
    SignalState.EXPIRED: {SignalState.RECHECK_REQUIRED, SignalState.CLOSED},
    SignalState.CLOSED: set(),
}


def get_allowed_transitions(state: SignalState) -> list[SignalState]:
    """Return ordered canonical next states from the single source of truth."""
    allowed = ALLOWED_SIGNAL_TRANSITIONS.get(state, set())
    order = list(SignalState)
    return [st for st in order if st in allowed]


def build_signal_dedup_key(
    *,
    instrument_id: str,
    run_scope: str,
    forecast_horizon: str,
    return_definition: str,
    scenario_id: str | None = None,
) -> str:
    """Canonical idempotency/deduplication key across signal dimensions."""
    return f"{instrument_id}|{run_scope}|{forecast_horizon}|{return_definition}|{scenario_id or 'BASELINE'}"


def _are_signals_suspended(db: Session) -> tuple[bool, str | None]:
    latest = db.scalar(
        select(ModelReliabilitySnapshot)
        .order_by(ModelReliabilitySnapshot.evaluated_at.desc())
        .limit(1)
    )
    if latest and latest.signals_suspended:
        return True, latest.suspension_reason or "Signals suspended due to model reliability check."
    return False, None


def _compute_signal_levels_and_qty(
    *,
    forecast: ForecastRun,
    price: float,
    virtual_capital: float | None,
    settings,
) -> tuple[float, float, float, float, float, int]:
    """Derive entry band, profit target, volatility stop, R:R ratio, and permitted paper quantity."""
    entry_min = round(price * (1.0 - settings.entry_band_lower_pct), 2)
    entry_max = round(price * (1.0 + settings.entry_band_upper_pct), 2)

    target_move_pct = max(settings.min_stop_distance_pct, forecast.upper_estimate * 0.80)
    profit_target = round(price * (1.0 + target_move_pct), 2)

    stop_distance_pct = max(
        settings.min_stop_distance_pct,
        forecast.forecast_uncertainty * settings.stop_loss_volatility_multiplier,
    )
    risk_threshold = round(max(0.01, price * (1.0 - stop_distance_pct)), 2)

    actual_target_move = (profit_target - price) / max(price, 1e-6)
    actual_stop_dist = (price - risk_threshold) / max(price, 1e-6)
    risk_reward_ratio = round(actual_target_move / max(actual_stop_dist, 1e-6), 2)

    capital = virtual_capital if virtual_capital and virtual_capital > 0 else settings.default_starting_capital
    alloc_qty = int((capital * settings.signal_allocation_pct) // price)
    risk_qty = int((capital * settings.default_risk_per_trade_pct) // max(0.01, price - risk_threshold))
    est_qty = max(1, min(alloc_qty, risk_qty) if alloc_qty > 0 and risk_qty > 0 else max(alloc_qty, 1))
    return entry_min, entry_max, profit_target, risk_threshold, risk_reward_ratio, est_qty


def _collect_signal_blockers(
    *,
    forecast: ForecastRun,
    snapshot: MarketSnapshot,
    net_ret: float,
    risk_reward_ratio: float,
    verified_claim_count: int,
    checked_forecast_count: int,
    suspended: bool,
    suspension_reason: str | None,
    settings,
) -> list[str]:
    """Collect plain-language blocker explanations preventing immediate BUY_CONDITION_MET."""
    checks = [
        (suspended, suspension_reason or "Signals suspended by reliability drift guard."),
        (snapshot.is_halted or snapshot.circuit_limit_hit, "Instrument trading halted or daily circuit limit hit."),
        (
            snapshot.market_session_status != MarketSessionStatus.OPEN.value,
            f"NSE market session is {snapshot.market_session_status}.",
        ),
        (
            verified_claim_count < settings.min_verified_claims_for_high_conf,
            f"Low confidence: only {verified_claim_count} checked report(s) (< {settings.min_verified_claims_for_high_conf}).",
        ),
        (
            checked_forecast_count < settings.min_checked_forecasts_for_high_conf,
            f"Low confidence: only {checked_forecast_count} checked track-record forecast(s) (< {settings.min_checked_forecasts_for_high_conf}).",
        ),
        (
            forecast.probability_positive < settings.min_win_prob_for_high_conf,
            f"Low confidence: win probability {forecast.probability_positive:.0%} (< {settings.min_win_prob_for_high_conf:.0%}).",
        ),
        (
            risk_reward_ratio < settings.min_risk_reward_ratio,
            f"Risk/reward ratio {risk_reward_ratio:.2f}x is below minimum {settings.min_risk_reward_ratio:.2f}x.",
        ),
        (
            net_ret < settings.min_signal_net_return,
            f"Net expected return {net_ret:+.2%} is below +{settings.min_signal_net_return:.2%} entry threshold.",
        ),
        (
            forecast.probability_positive < settings.min_signal_win_probability,
            f"Win probability {forecast.probability_positive:.0%} is below {settings.min_signal_win_probability:.0%} BUY threshold.",
        ),
    ]
    return [msg for failed, msg in checks if failed]


def _evaluate_signal_blockers_and_state(
    *,
    forecast: ForecastRun,
    snapshot: MarketSnapshot,
    net_ret: float,
    risk_reward_ratio: float,
    verified_claim_count: int,
    checked_forecast_count: int,
    suspended: bool,
    suspension_reason: str | None,
    settings,
) -> tuple[SignalState, list[str], bool, str | None]:
    """Compute confidence flags, plain blocker explanations, and gated SignalState."""
    is_low_confidence = bool(forecast.is_low_confidence) or (
        verified_claim_count < settings.min_verified_claims_for_high_conf
        or checked_forecast_count < settings.min_checked_forecasts_for_high_conf
        or forecast.probability_positive < settings.min_win_prob_for_high_conf
    )
    blockers = _collect_signal_blockers(
        forecast=forecast,
        snapshot=snapshot,
        net_ret=net_ret,
        risk_reward_ratio=risk_reward_ratio,
        verified_claim_count=verified_claim_count,
        checked_forecast_count=checked_forecast_count,
        suspended=suspended,
        suspension_reason=suspension_reason,
        settings=settings,
    )

    recheck_reason: str | None = None
    if suspended or snapshot.is_halted or snapshot.circuit_limit_hit:
        state = SignalState.WAIT
        recheck_reason = suspension_reason or "Trading paused or daily price limit reached."
    elif net_ret <= settings.exit_signal_net_return_threshold:
        state = SignalState.EXIT_CONDITION_MET
    elif (
        net_ret >= settings.min_signal_net_return
        and forecast.probability_positive >= settings.min_signal_win_probability
        and risk_reward_ratio >= settings.min_risk_reward_ratio
        and not is_low_confidence
        and snapshot.market_session_status == MarketSessionStatus.OPEN.value
    ):
        state = SignalState.BUY_CONDITION_MET
        blockers = []
    elif net_ret > 0.0 and forecast.probability_positive >= settings.min_watch_win_probability:
        state = SignalState.WATCH
    else:
        state = SignalState.NO_SIGNAL

    return state, blockers, is_low_confidence, recheck_reason


def create_or_update_signal_from_forecast(
    db: Session,
    *,
    forecast: ForecastRun,
    snapshot: MarketSnapshot,
    user_id: str | None = None,
    virtual_capital: float | None = None,
) -> SignalRecord:
    """Idempotently create or update a BUY/SELL/WATCH signal from a validated forecast run.

    Never creates a simulated position automatically when displaying a BUY signal.
    """
    settings = get_settings()
    suspended, suspension_reason = _are_signals_suspended(db)
    price = float(forecast.starting_price)
    days = HORIZON_DAYS.get(forecast.forecast_horizon, 30)
    now = datetime.now(UTC)
    expiry_days = max(settings.signal_min_expiry_days, min(days, settings.signal_max_expiry_days))
    expiry = now + timedelta(days=expiry_days)

    cost_pct = float((forecast.transaction_cost_assumptions or {}).get("total_round_trip_cost_pct", 0.0))
    gross_ret = (
        float(forecast.gross_expected_return)
        if forecast.gross_expected_return is not None
        else round(forecast.expected_return + cost_pct, 5)
    )
    net_ret = (
        float(forecast.net_expected_return)
        if forecast.net_expected_return is not None
        else float(forecast.expected_return)
    )

    entry_min, entry_max, profit_target, risk_threshold, risk_reward_ratio, est_qty = (
        _compute_signal_levels_and_qty(
            forecast=forecast, price=price, virtual_capital=virtual_capital, settings=settings
        )
    )
    stop_loss_method = "VOLATILITY_STOP"
    verified_claim_count = len(forecast.evidence_ids or [])
    checked_forecast_count = int(db.scalar(select(func.count(ForecastOutcome.outcome_id))) or 0)

    state, blocker_reasons, is_low_confidence, recheck_reason = _evaluate_signal_blockers_and_state(
        forecast=forecast,
        snapshot=snapshot,
        net_ret=net_ret,
        risk_reward_ratio=risk_reward_ratio,
        verified_claim_count=verified_claim_count,
        checked_forecast_count=checked_forecast_count,
        suspended=suspended,
        suspension_reason=suspension_reason,
        settings=settings,
    )

    dedup_key = build_signal_dedup_key(
        instrument_id=forecast.instrument_id,
        run_scope=forecast.run_scope,
        forecast_horizon=forecast.forecast_horizon,
        return_definition=forecast.return_definition,
        scenario_id=forecast.scenario_id,
    )
    existing = db.scalar(select(SignalRecord).where(SignalRecord.dedup_key == dedup_key))

    entry_text = (
        f"Practice buying between ₹{entry_min:,.2f}–₹{entry_max:,.2f} while the market is open and trading normally."
    )
    invalidation_text = (
        f"Pause or exit if the price hits ₹{risk_threshold:,.2f} (volatility safety stop, "
        f"R:R {risk_reward_ratio:.2f}x) or new verified news disproves the thesis."
    )

    if existing:
        prev_state = existing.state
        existing.forecast_id = forecast.forecast_id
        existing.ticker = forecast.ticker
        existing.user_id = user_id or existing.user_id
        existing.state = state.value
        existing.entry_conditions = entry_text
        existing.eligible_entry_min = entry_min
        existing.eligible_entry_max = entry_max
        existing.profit_target = profit_target
        existing.risk_threshold = risk_threshold
        existing.stop_loss_method = stop_loss_method
        existing.risk_reward_ratio = risk_reward_ratio
        existing.thesis_invalidation = invalidation_text
        existing.forecast_expiry = expiry
        existing.estimated_quantity = est_qty
        existing.estimated_gross_return = round(gross_ret, 5)
        existing.estimated_net_return = round(net_ret, 5)
        existing.blocker_reasons = blocker_reasons
        existing.is_low_confidence = is_low_confidence
        existing.verified_claim_count = verified_claim_count
        existing.checked_forecast_count = checked_forecast_count
        existing.recheck_reason = recheck_reason
        existing.updated_at = now
        db.flush()

        if prev_state != state.value:
            db.add(
                SignalTransition(
                    signal_id=existing.signal_id,
                    from_state=prev_state,
                    to_state=state.value,
                    reason="Signal refreshed deterministically from latest forecast run.",
                    actor_user_id=user_id,
                )
            )
        record_audit_event(
            db,
            action="SIGNAL_UPSERTED",
            resource_type="signal",
            resource_id=existing.signal_id,
            actor_user_id=user_id,
            run_scope=forecast.run_scope,
            payload_summary={"state": existing.state, "forecast_id": forecast.forecast_id, "dedup_key": dedup_key},
        )
        return existing

    signal = SignalRecord(
        instrument_id=forecast.instrument_id,
        ticker=forecast.ticker,
        forecast_id=forecast.forecast_id,
        run_scope=forecast.run_scope,
        forecast_horizon=forecast.forecast_horizon,
        return_definition=forecast.return_definition,
        dedup_key=dedup_key,
        scenario_id=forecast.scenario_id,
        user_id=user_id,
        state=state.value,
        entry_conditions=entry_text,
        eligible_entry_min=entry_min,
        eligible_entry_max=entry_max,
        profit_target=profit_target,
        risk_threshold=risk_threshold,
        stop_loss_method=stop_loss_method,
        risk_reward_ratio=risk_reward_ratio,
        thesis_invalidation=invalidation_text,
        forecast_expiry=expiry,
        estimated_quantity=est_qty,
        estimated_gross_return=round(gross_ret, 5),
        estimated_net_return=round(net_ret, 5),
        blocker_reasons=blocker_reasons,
        is_low_confidence=is_low_confidence,
        verified_claim_count=verified_claim_count,
        checked_forecast_count=checked_forecast_count,
        recheck_reason=recheck_reason,
        updated_at=now,
    )
    db.add(signal)
    db.flush()

    record_audit_event(
        db,
        action="SIGNAL_CREATED",
        resource_type="signal",
        resource_id=signal.signal_id,
        actor_user_id=user_id,
        run_scope=forecast.run_scope,
        payload_summary={"state": signal.state, "forecast_id": forecast.forecast_id, "dedup_key": dedup_key},
    )
    return signal


def sync_signal_state_on_trade(
    db: Session,
    *,
    signal_id: str | None,
    executed_buy: bool,
    position_fully_closed: bool,
    actor_user_id: str | None,
    reason: str,
) -> SignalRecord | None:
    """Keep linked SignalRecord state synchronized when paper trades open or close positions."""
    if not signal_id:
        return None
    signal = db.get(SignalRecord, signal_id)
    if not signal:
        return None
    current = SignalState(signal.state)
    target: SignalState | None = None
    if executed_buy and current == SignalState.BUY_CONDITION_MET:
        target = SignalState.HOLD
    elif position_fully_closed and current in {
        SignalState.HOLD,
        SignalState.EXIT_CONDITION_MET,
        SignalState.EXPIRED,
    }:
        target = SignalState.CLOSED
    if target is not None and target in ALLOWED_SIGNAL_TRANSITIONS.get(current, set()):
        return transition_signal_state(
            db,
            signal=signal,
            target_state=target,
            reason=reason,
            actor_user_id=actor_user_id,
        )
    return signal


def revalidate_signal(
    db: Session, signal: SignalRecord, latest_price: float | None = None
) -> SignalRecord:
    """Expire stale signals or flag RECHECK_REQUIRED on material price drift / model suspension."""
    now = datetime.now(UTC)
    expiry = ensure_utc_required(signal.forecast_expiry)

    current_state = SignalState(signal.state)
    if current_state in {SignalState.CLOSED, SignalState.EXPIRED}:
        return signal

    suspended, reason = _are_signals_suspended(db)
    if suspended:
        return transition_signal_state(
            db,
            signal=signal,
            target_state=SignalState.WAIT,
            reason=reason or "Model reliability check suspended active signals.",
            actor_user_id=None,
        )

    if now >= expiry:
        return transition_signal_state(
            db,
            signal=signal,
            target_state=SignalState.EXPIRED,
            reason="Signal forecast horizon validity window expired.",
            actor_user_id=None,
        )

    if latest_price is not None:
        if current_state == SignalState.HOLD and latest_price >= signal.profit_target:
            return transition_signal_state(
                db,
                signal=signal,
                target_state=SignalState.EXIT_CONDITION_MET,
                reason=f"Price ₹{latest_price:.2f} reached profit target ₹{signal.profit_target:.2f}.",
                actor_user_id=None,
            )
        if latest_price <= signal.risk_threshold and current_state in {
            SignalState.HOLD,
            SignalState.BUY_CONDITION_MET,
        }:
            return transition_signal_state(
                db,
                signal=signal,
                target_state=SignalState.EXIT_CONDITION_MET,
                reason=f"Price ₹{latest_price:.2f} breached risk threshold ₹{signal.risk_threshold:.2f}.",
                actor_user_id=None,
            )
        if current_state == SignalState.BUY_CONDITION_MET and (
            latest_price > signal.eligible_entry_max * 1.03
            or latest_price < signal.eligible_entry_min * 0.97
        ):
            return transition_signal_state(
                db,
                signal=signal,
                target_state=SignalState.RECHECK_REQUIRED,
                reason=f"Price ₹{latest_price:.2f} moved outside eligible entry band.",
                actor_user_id=None,
            )
    return signal


def transition_signal_state(
    db: Session,
    *,
    signal: SignalRecord,
    target_state: SignalState,
    reason: str,
    actor_user_id: str | None,
) -> SignalRecord:
    """Enforce controlled signal state transitions and record audit trail."""
    current = SignalState(signal.state)
    if current == target_state:
        return signal
    allowed = ALLOWED_SIGNAL_TRANSITIONS.get(current, set())
    if target_state not in allowed:
        raise ValueError(f"Invalid signal transition from {current.value} to {target_state.value}")

    if target_state == SignalState.BUY_CONDITION_MET:
        suspended, susp_reason = _are_signals_suspended(db)
        if suspended:
            raise ValueError(
                susp_reason or "Cannot activate BUY signal while model signals are suspended."
            )

    prev = signal.state
    signal.state = target_state.value
    signal.recheck_reason = (
        reason
        if target_state in {SignalState.RECHECK_REQUIRED, SignalState.WAIT}
        else signal.recheck_reason
    )
    signal.updated_at = datetime.now(UTC)

    db.add(
        SignalTransition(
            signal_id=signal.signal_id,
            from_state=prev,
            to_state=target_state.value,
            reason=reason,
            actor_user_id=actor_user_id,
        )
    )
    db.flush()

    record_audit_event(
        db,
        action="SIGNAL_TRANSITIONED",
        resource_type="signal",
        resource_id=signal.signal_id,
        actor_user_id=actor_user_id,
        run_scope=signal.run_scope,
        payload_summary={"from": prev, "to": target_state.value, "reason": reason},
    )
    return signal
