"""Deterministic financial forecast calculation engine."""

import math
from datetime import UTC, datetime
from statistics import NormalDist
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.time_utils import ensure_utc_required, ist_date_str
from app.db.models import (
    ForecastOutcome,
    ForecastRun,
    Instrument,
    MarketSnapshot,
    ModelReliabilitySnapshot,
)
from app.schemas.enums import ProductType, ReturnDefinition, RunScope
from app.services.agents import (
    filter_claims_for_scope,
    persist_agent_messages,
    run_multi_agent_research,
)
from app.services.audit import record_audit_event
from app.services.fees import estimate_round_trip_signal_costs

HORIZON_DAYS: dict[str, int] = {"7D": 7, "30D": 30, "90D": 90}
_STD_NORMAL = NormalDist(mu=0.0, sigma=1.0)


def _normal_cdf(x: float) -> float:
    return _STD_NORMAL.cdf(x)


def confidence_band_z_score(confidence_level: float) -> float:
    """Derive symmetric two-sided normal z-multiplier from configured interval level (e.g. 0.80 -> 1.2816)."""
    clamped = max(0.51, min(0.999, float(confidence_level)))
    return round(_STD_NORMAL.inv_cdf((1.0 + clamped) / 2.0), 4)


def downside_quantile_z_score(downside_confidence: float) -> float:
    """Derive one-sided tail normal z-multiplier from configured downside level (e.g. 0.95 -> 1.6449)."""
    clamped = max(0.51, min(0.999, float(downside_confidence)))
    return round(_STD_NORMAL.inv_cdf(clamped), 4)


def compute_round_trip_cost_ratio(
    spread_bps: float,
    *,
    reference_price: float = 1000.0,
    estimated_quantity: int = 100,
    avg_daily_volume_20d: float = 1_000_000.0,
    product_type: ProductType = ProductType.DELIVERY,
    settings: Settings | None = None,
) -> tuple[float, dict[str, Any]]:
    """Compute unified signal round-trip fee + slippage estimate from the canonical fee engine."""
    return estimate_round_trip_signal_costs(
        reference_price=reference_price,
        estimated_quantity=estimated_quantity,
        avg_daily_volume_20d=avg_daily_volume_20d,
        bid_ask_spread_bps=spread_bps,
        product_type=product_type,
        settings=settings,
    )


def generate_deterministic_forecast(
    db: Session,
    *,
    instrument: Instrument,
    snapshot: MarketSnapshot,
    forecast_horizon: str = "30D",
    return_definition: ReturnDefinition = ReturnDefinition.TOTAL_RETURN,
    run_scope: RunScope = RunScope.BASELINE,
    baseline_forecast_id: str | None = None,
    scenario_id: str | None = None,
    user_id: str | None = None,
    included_claim_ids: list[str] | None = None,
    price_shock_pct: float = 0.0,
    volatility_multiplier: float = 1.0,
    sentiment_delta: float = 0.0,
    scenario_context: str | None = None,
    use_llm: bool = True,
) -> ForecastRun:
    """Compute a deterministic, reproducible, evidence-traced forecast run.

    Volatility scaling notes:
    - `snapshot.volatility_annualized` represents annualized return volatility derived from
      trailing daily log/pct returns over `volatility_lookback_days` * sqrt(`trading_days_per_year`).
    - Because horizons (`7D`, `30D`, `90D`) are measured in calendar days, horizon time fraction is
      `t_years = days / 365.0` (avoiding the inflation caused by mixing calendar days with 252
      trading days). Horizon sigma scales as `eff_vol * sqrt(t_years) * evidence_penalty`.
    """
    if forecast_horizon not in HORIZON_DAYS:
        raise ValueError(f"Unsupported forecast horizon: {forecast_horizon}")
    if snapshot.adjusted_price <= 0:
        raise ValueError("Starting price must be strictly positive")
    if run_scope == RunScope.SCENARIO and not baseline_forecast_id:
        raise ValueError("Scenario forecast must reference a baseline_forecast_id")

    settings = get_settings()
    days = HORIZON_DAYS[forecast_horizon]
    t_years = days / 365.0

    claims = filter_claims_for_scope(
        db,
        instrument_id=instrument.instrument_id,
        run_scope=run_scope,
        user_id=user_id,
        included_claim_ids=included_claim_ids,
    )
    messages, agent_metrics = run_multi_agent_research(
        db,
        instrument=instrument,
        snapshot=snapshot,
        claims=claims,
        run_scope=run_scope,
        scenario_context=scenario_context,
        use_llm=use_llm,
    )

    # Starting price incorporates scenario market shock only inside SCENARIO scope
    base_price = float(snapshot.adjusted_price)
    effective_start_price = round(
        max(
            0.01, base_price * (1.0 + (price_shock_pct if run_scope == RunScope.SCENARIO else 0.0))
        ),
        2,
    )
    eff_vol = max(
        0.05,
        snapshot.volatility_annualized
        * (volatility_multiplier if run_scope == RunScope.SCENARIO else 1.0),
    )

    # Deterministic expected return formula:
    # Base annualized drift (8.5%) + evidence-weighted agent tilt (up to +/- 14% ann.)
    # + dividend yield (only in TOTAL_RETURN, distinguishing PRICE_RETURN vs TOTAL_RETURN).
    evidence_tilt = agent_metrics["evidence_weighted_tilt"] + (
        sentiment_delta if run_scope == RunScope.SCENARIO else 0.0
    )
    annual_price_drift = 0.085 + 0.14 * max(-1.0, min(1.0, evidence_tilt))
    div_component = (
        snapshot.dividend_yield if return_definition == ReturnDefinition.TOTAL_RETURN else 0.0
    )
    gross_expected_return = (annual_price_drift + div_component) * t_years

    # Unified cost model (using indicative signal quantity from config capital & allocation)
    indicative_alloc = settings.default_starting_capital * settings.signal_allocation_pct
    indicative_qty = max(1, int(indicative_alloc // effective_start_price))
    cost_ratio, cost_assumptions = estimate_round_trip_signal_costs(
        reference_price=effective_start_price,
        estimated_quantity=indicative_qty,
        avg_daily_volume_20d=snapshot.avg_daily_volume_20d,
        bid_ask_spread_bps=snapshot.bid_ask_spread_bps,
        product_type=ProductType.DELIVERY,
        settings=settings,
    )
    net_expected_return = gross_expected_return - cost_ratio

    # Horizon uncertainty scaled by sqrt(t_years) and widened when evidence quality is weak
    evidence_penalty = 1.0 + 0.35 * (1.0 - agent_metrics["evidence_quality_score"])
    sigma_horizon = eff_vol * math.sqrt(t_years) * evidence_penalty

    conf_level = settings.forecast_band_confidence
    band_z = confidence_band_z_score(conf_level)
    down_z = downside_quantile_z_score(settings.downside_confidence)

    gross_est = round(gross_expected_return, 5)
    net_est = round(net_expected_return, 5)
    # Central forecast band is derived from GROSS expected return; Net return is tracked separately
    central_est = gross_est
    lower_est = round(gross_expected_return - band_z * sigma_horizon, 5)
    upper_est = round(gross_expected_return + band_z * sigma_horizon, 5)
    downside_est = round(net_expected_return - down_z * sigma_horizon, 5)

    # Probability of positive net return under normal return approximation
    z_score = net_expected_return / max(sigma_horizon, 1e-4)
    prob_positive = round(max(0.02, min(0.98, _normal_cdf(z_score))), 4)

    # Evidence & track-record confidence evaluation
    checked_forecasts_count = int(db.scalar(select(func.count(ForecastOutcome.outcome_id))) or 0)
    confidence_warnings: list[str] = []
    if len(claims) < settings.min_verified_claims_for_high_conf:
        confidence_warnings.append(
            f"Only {len(claims)} checked report(s); below {settings.min_verified_claims_for_high_conf} minimum for high confidence."
        )
    if checked_forecasts_count < settings.min_checked_forecasts_for_high_conf:
        confidence_warnings.append(
            f"Only {checked_forecasts_count} evaluated track-record forecast(s); below {settings.min_checked_forecasts_for_high_conf} minimum."
        )
    if prob_positive < settings.min_win_prob_for_high_conf:
        confidence_warnings.append(
            f"Estimated win probability {prob_positive:.0%} is below {settings.min_win_prob_for_high_conf:.0%} threshold."
        )
    is_low_confidence = len(confidence_warnings) > 0

    latest_rel = db.scalar(
        select(ModelReliabilitySnapshot)
        .order_by(ModelReliabilitySnapshot.evaluated_at.desc())
        .limit(1)
    )
    if latest_rel and latest_rel.is_calibrated and not getattr(latest_rel, "is_warming_up", False):
        calibration_notice = (
            f"Track record check ({int(conf_level * 100)}% band): Past price ranges held {latest_rel.interval_coverage_rate:.1%} across {latest_rel.evaluated_forecasts} checked forecast(s)."
        )
    else:
        calibration_notice = (
            f"Note ({int(conf_level * 100)}% model band): Price ranges are math-based estimates — track-record checks are still warming up."
        )

    # Build projected price trajectory points (central trajectory follows GROSS expected return; date_label in IST)
    steps = min(days, 10)
    projected_series: list[dict[str, Any]] = []
    now = datetime.now(UTC)
    for i in range(steps + 1):
        frac = i / steps
        day_offset = round(days * frac)
        scale = math.sqrt(frac) if frac > 0 else 0.0
        central_p = effective_start_price * (1.0 + gross_expected_return * frac)
        lower_p = effective_start_price * (
            1.0 + gross_expected_return * frac - band_z * sigma_horizon * scale
        )
        upper_p = effective_start_price * (
            1.0 + gross_expected_return * frac + band_z * sigma_horizon * scale
        )
        downside_p = effective_start_price * (
            1.0 + net_expected_return * frac - down_z * sigma_horizon * scale
        )
        projected_series.append(
            {
                "day_offset": day_offset,
                "date_label": ist_date_str(now, offset_days=day_offset),
                "lower_price": round(max(0.01, lower_p), 2),
                "central_price": round(max(0.01, central_p), 2),
                "upper_price": round(max(0.01, upper_p), 2),
                "downside_price": round(max(0.01, downside_p), 2),
            }
        )

    evidence_ids = sorted({eid for m in messages for eid in m.evidence_ids})
    llm_summary = agent_metrics.get("llm_plain_summary")
    llm_prefix = f"{llm_summary} " if isinstance(llm_summary, str) and llm_summary.strip() else ""
    simple_explanation = (
        f"{llm_prefix}For {instrument.company_name} ({instrument.ticker}), our research reviewed {len(claims)} "
        f"checked report(s), starting at ₹{effective_start_price:,.2f}. Over {forecast_horizon}, the gross model path is "
        f"{gross_est:+.2%} ({return_definition.value.lower().replace('_', ' ')}) and net expected return after ~{cost_ratio:.2%} "
        f"estimated fees & slippage is {net_est:+.2%}, with roughly a {prob_positive:.0%} chance of finishing positive "
        f"and a {int(settings.downside_confidence * 100)}% downside bound of {downside_est:+.2%}. "
        f"This is educational paper-trading research, not investment advice."
    )

    forecast = ForecastRun(
        run_scope=run_scope.value,
        baseline_forecast_id=baseline_forecast_id,
        scenario_id=scenario_id,
        user_id=user_id,
        instrument_id=instrument.instrument_id,
        ticker=instrument.ticker,
        starting_price=effective_start_price,
        price_timestamp=ensure_utc_required(snapshot.event_time),
        return_definition=return_definition.value,
        forecast_horizon=forecast_horizon,
        benchmark="NIFTY 50",
        expected_return=net_est,
        gross_expected_return=gross_est,
        net_expected_return=net_est,
        lower_estimate=lower_est,
        central_estimate=central_est,
        upper_estimate=upper_est,
        downside_estimate=downside_est,
        confidence_level=conf_level,
        confidence_z_score=band_z,
        forecast_uncertainty=round(sigma_horizon, 5),
        probability_positive=prob_positive,
        is_low_confidence=is_low_confidence,
        confidence_warnings=confidence_warnings,
        transaction_cost_assumptions=cost_assumptions,
        evidence_ids=evidence_ids,
        market_snapshot_id=snapshot.snapshot_id,
        model_version=settings.model_version,
        formula_version=settings.formula_version,
        calibration_notice=calibration_notice,
        simple_explanation=simple_explanation,
        projected_series=projected_series,
        generated_at=now,
    )
    db.add(forecast)
    db.flush()

    persist_agent_messages(
        db, forecast_id=forecast.forecast_id, run_scope=run_scope, messages=messages
    )
    record_audit_event(
        db,
        action="FORECAST_GENERATED",
        resource_type="forecast_run",
        resource_id=forecast.forecast_id,
        actor_user_id=user_id,
        run_scope=run_scope.value,
        payload_summary={
            "instrument_id": instrument.instrument_id,
            "horizon": forecast_horizon,
            "gross_expected_return": gross_est,
            "net_expected_return": net_est,
            "snapshot_id": snapshot.snapshot_id,
        },
    )
    return forecast
