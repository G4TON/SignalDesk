"""Unified Indian equity transaction cost, fee, and slippage model.

Both signal/forecast pre-trade cost estimates and simulated paper-trade executions
call the exact same fee and slippage functions configured in Settings.
"""

from dataclasses import dataclass

from app.core.config import Settings, get_settings
from app.schemas.enums import ProductType, TradeSide


@dataclass(frozen=True)
class FeeBreakdown:
    brokerage: float
    stt: float
    exchange_txn: float
    sebi_charges: float
    stamp_duty: float
    gst: float
    total_charges: float
    cost_pct: float


@dataclass(frozen=True)
class SlippageBreakdown:
    half_spread_ratio: float
    impact_ratio: float
    total_friction_ratio: float
    spread_cost_inr: float
    slippage_cost_inr: float


def calculate_indian_equity_charges(
    notional: float,
    side: TradeSide,
    *,
    product_type: ProductType = ProductType.DELIVERY,
    settings: Settings | None = None,
) -> FeeBreakdown:
    """Calculate itemized Indian regulatory & brokerage charges from config."""
    cfg = settings or get_settings()
    safe_notional = max(0.0, float(notional))
    if safe_notional <= 0.0:
        return FeeBreakdown(0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)

    if product_type == ProductType.INTRADAY:
        brok_rate = cfg.intraday_brokerage_pct
        brok_cap = cfg.intraday_brokerage_cap_inr
        stt_rate = cfg.intraday_stt_pct
        exch_rate = cfg.intraday_exchange_txn_pct
        sebi_rate = cfg.intraday_sebi_pct
        stamp_rate = cfg.intraday_stamp_duty_pct
        stt = safe_notional * stt_rate if side == TradeSide.SELL else 0.0
    else:
        brok_rate = cfg.delivery_brokerage_pct
        brok_cap = cfg.delivery_brokerage_cap_inr
        stt_rate = cfg.delivery_stt_pct
        exch_rate = cfg.delivery_exchange_txn_pct
        sebi_rate = cfg.delivery_sebi_pct
        stamp_rate = cfg.delivery_stamp_duty_pct
        stt = safe_notional * stt_rate

    raw_brokerage = safe_notional * brok_rate
    brokerage = min(brok_cap, raw_brokerage) if brok_cap > 0 else raw_brokerage
    exchange_txn = safe_notional * exch_rate
    sebi_charges = safe_notional * sebi_rate
    stamp_duty = safe_notional * stamp_rate if side == TradeSide.BUY else 0.0
    gst = cfg.gst_rate * (brokerage + exchange_txn + sebi_charges)

    total = round(brokerage + stt + exchange_txn + sebi_charges + stamp_duty + gst, 2)
    cost_pct = round(total / safe_notional, 6)
    return FeeBreakdown(
        brokerage=round(brokerage, 2),
        stt=round(stt, 2),
        exchange_txn=round(exchange_txn, 2),
        sebi_charges=round(sebi_charges, 2),
        stamp_duty=round(stamp_duty, 2),
        gst=round(gst, 2),
        total_charges=total,
        cost_pct=cost_pct,
    )


def calculate_slippage_and_spread(
    *,
    reference_price: float,
    quantity: int,
    avg_daily_volume_20d: float,
    bid_ask_spread_bps: float,
    settings: Settings | None = None,
) -> SlippageBreakdown:
    """Compute one-way half-spread + ADV participation impact slippage."""
    cfg = settings or get_settings()
    safe_price = max(0.0, float(reference_price))
    safe_qty = max(0, int(quantity))
    max_fillable = max(1, int(avg_daily_volume_20d * cfg.max_adv_participation))
    participation = min(1.0, safe_qty / max(1, max_fillable)) if safe_qty > 0 else 0.0

    half_spread_ratio = max(0.0, float(bid_ask_spread_bps) / 2.0) / 10_000.0
    impact_ratio = cfg.slippage_base_pct + cfg.slippage_impact_pct * participation
    total_friction = half_spread_ratio + impact_ratio

    spread_cost_inr = round(safe_qty * safe_price * half_spread_ratio, 2)
    slippage_cost_inr = round(safe_qty * safe_price * impact_ratio, 2)
    return SlippageBreakdown(
        half_spread_ratio=round(half_spread_ratio, 6),
        impact_ratio=round(impact_ratio, 6),
        total_friction_ratio=round(total_friction, 6),
        spread_cost_inr=spread_cost_inr,
        slippage_cost_inr=slippage_cost_inr,
    )


def estimate_round_trip_signal_costs(
    *,
    reference_price: float,
    estimated_quantity: int,
    avg_daily_volume_20d: float,
    bid_ask_spread_bps: float,
    product_type: ProductType = ProductType.DELIVERY,
    settings: Settings | None = None,
) -> tuple[float, dict]:
    """Derive signal round-trip fee + slippage estimate from the exact execution fee model.

    Fees/taxes are computed by calling calculate_indian_equity_charges for BUY + SELL,
    and slippage + spread are tracked separately in the returned assumptions map.
    """
    cfg = settings or get_settings()
    safe_price = max(0.01, float(reference_price))
    safe_qty = max(1, int(estimated_quantity))
    notional = round(safe_price * safe_qty, 2)

    buy_fees = calculate_indian_equity_charges(
        notional, TradeSide.BUY, product_type=product_type, settings=cfg
    )
    sell_fees = calculate_indian_equity_charges(
        notional, TradeSide.SELL, product_type=product_type, settings=cfg
    )
    slip = calculate_slippage_and_spread(
        reference_price=safe_price,
        quantity=safe_qty,
        avg_daily_volume_20d=avg_daily_volume_20d,
        bid_ask_spread_bps=bid_ask_spread_bps,
        settings=cfg,
    )

    fees_total_inr = round(buy_fees.total_charges + sell_fees.total_charges, 2)
    fees_pct = round(fees_total_inr / max(notional, 1e-6), 6)
    round_trip_spread_pct = round(slip.half_spread_ratio * 2.0, 6)
    round_trip_slippage_pct = round(slip.impact_ratio * 2.0, 6)
    total_round_trip_pct = round(fees_pct + round_trip_spread_pct + round_trip_slippage_pct, 6)

    assumptions = {
        "is_estimate": True,
        "product_type": product_type.value,
        "reference_notional_inr": notional,
        "reference_quantity": safe_qty,
        "brokerage_inr": round(buy_fees.brokerage + sell_fees.brokerage, 2),
        "stt_inr": round(buy_fees.stt + sell_fees.stt, 2),
        "exchange_txn_inr": round(buy_fees.exchange_txn + sell_fees.exchange_txn, 2),
        "sebi_inr": round(buy_fees.sebi_charges + sell_fees.sebi_charges, 2),
        "stamp_duty_inr": buy_fees.stamp_duty,
        "gst_inr": round(buy_fees.gst + sell_fees.gst, 2),
        "estimated_fees_inr": fees_total_inr,
        "estimated_fees_pct": fees_pct,
        "estimated_slippage_pct": round_trip_slippage_pct,
        "bid_ask_spread_pct": round_trip_spread_pct,
        "total_round_trip_cost_pct": total_round_trip_pct,
    }
    return total_round_trip_pct, assumptions
