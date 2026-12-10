"""Core paper-trading execution, valuation, portfolio lifecycle, and risk-limit engine."""

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.time_utils import ensure_utc_required, ist_date_str
from app.db.models import (
    Instrument,
    MarketSnapshot,
    PaperOrder,
    PaperPortfolio,
    PaperPosition,
    PaperTrade,
    SignalRecord,
)
from app.schemas.enums import (
    OrderType,
    ProductType,
    RunScope,
    TradeExecutionStatus,
    TradeSide,
)
from app.services.audit import record_audit_event
from app.services.fees import calculate_indian_equity_charges, calculate_slippage_and_spread
from app.services.market_data import capture_market_snapshot
from app.services.reliability import record_closed_trade_outcome
from app.services.signals import sync_signal_state_on_trade


def _portfolio_limits(portfolio: PaperPortfolio) -> dict[str, Any]:
    cfg = get_settings()
    return {
        "max_position_pct": float(portfolio.max_position_pct or cfg.default_max_position_pct),
        "max_sector_exposure_pct": float(
            portfolio.max_sector_exposure_pct or cfg.default_max_sector_exposure_pct
        ),
        "max_positions": int(portfolio.max_positions or cfg.default_max_positions),
        "daily_loss_limit_pct": float(
            portfolio.daily_loss_limit_pct or cfg.default_daily_loss_limit_pct
        ),
        "risk_per_trade_pct": float(portfolio.risk_per_trade_pct or cfg.default_risk_per_trade_pct),
        "max_drawdown_pct": float(cfg.default_max_drawdown_pct),
        "max_adv_participation": float(cfg.max_adv_participation),
    }


def get_or_create_baseline_portfolio(db: Session, user_id: str) -> PaperPortfolio:
    """Return user's default isolated BASELINE paper portfolio using configured starting capital."""
    cfg = get_settings()
    portfolio = db.scalar(
        select(PaperPortfolio)
        .where(
            PaperPortfolio.user_id == user_id,
            PaperPortfolio.run_scope == RunScope.BASELINE.value,
            PaperPortfolio.scenario_id.is_(None),
        )
        .order_by(PaperPortfolio.created_at.asc())
        .limit(1)
    )
    if not portfolio:
        start_cap = float(cfg.default_starting_capital)
        portfolio = PaperPortfolio(
            user_id=user_id,
            name="Primary Practice Portfolio",
            run_scope=RunScope.BASELINE.value,
            scenario_id=None,
            product_type=ProductType.DELIVERY.value,
            initial_capital=start_cap,
            available_cash=start_cap,
            peak_equity=start_cap,
            daily_loss_anchor_equity=start_cap,
            daily_loss_anchor_date=ist_date_str(),
        )
        db.add(portfolio)
        db.flush()
    return portfolio


def create_paper_portfolio(
    db: Session,
    *,
    user_id: str,
    name: str,
    initial_capital: float,
    product_type: ProductType = ProductType.DELIVERY,
    max_position_pct: float | None = None,
    max_sector_exposure_pct: float | None = None,
    max_positions: int | None = None,
    daily_loss_limit_pct: float | None = None,
    risk_per_trade_pct: float | None = None,
) -> PaperPortfolio:
    """Create a named baseline portfolio with adjustable capital and custom risk limits."""
    cap = round(float(initial_capital), 2)
    portfolio = PaperPortfolio(
        user_id=user_id,
        name=name.strip(),
        run_scope=RunScope.BASELINE.value,
        scenario_id=None,
        product_type=product_type.value,
        initial_capital=cap,
        available_cash=cap,
        peak_equity=cap,
        daily_loss_anchor_equity=cap,
        daily_loss_anchor_date=ist_date_str(),
        max_position_pct=max_position_pct,
        max_sector_exposure_pct=max_sector_exposure_pct,
        max_positions=max_positions,
        daily_loss_limit_pct=daily_loss_limit_pct,
        risk_per_trade_pct=risk_per_trade_pct,
    )
    db.add(portfolio)
    db.flush()
    record_audit_event(
        db,
        action="PAPER_PORTFOLIO_CREATED",
        resource_type="paper_portfolio",
        resource_id=portfolio.portfolio_id,
        actor_user_id=user_id,
        run_scope=portfolio.run_scope,
        payload_summary={"name": portfolio.name, "initial_capital": portfolio.initial_capital},
    )
    return portfolio


def reset_paper_portfolio(
    db: Session,
    *,
    portfolio: PaperPortfolio,
    starting_capital: float | None = None,
    actor_user_id: str,
) -> PaperPortfolio:
    """Reset portfolio cash, positions, orders, and realized counters cleanly."""
    cfg = get_settings()
    new_cap = round(float(starting_capital or portfolio.initial_capital or cfg.default_starting_capital), 2)
    db.execute(delete(PaperPosition).where(PaperPosition.portfolio_id == portfolio.portfolio_id))
    db.execute(delete(PaperOrder).where(PaperOrder.portfolio_id == portfolio.portfolio_id))
    db.execute(delete(PaperTrade).where(PaperTrade.portfolio_id == portfolio.portfolio_id))
    portfolio.initial_capital = new_cap
    portfolio.available_cash = new_cap
    portfolio.peak_equity = new_cap
    portfolio.realized_pnl_gross = 0.0
    portfolio.realized_pnl_net = 0.0
    portfolio.total_fees_paid = 0.0
    portfolio.daily_loss_anchor_equity = new_cap
    portfolio.daily_loss_anchor_date = ist_date_str()
    db.flush()

    record_audit_event(
        db,
        action="PAPER_PORTFOLIO_RESET",
        resource_type="paper_portfolio",
        resource_id=portfolio.portfolio_id,
        actor_user_id=actor_user_id,
        run_scope=portfolio.run_scope,
        payload_summary={"starting_capital": new_cap},
    )
    return portfolio


def _latest_snapshots_map(db: Session, instrument_ids: list[str]) -> dict[str, MarketSnapshot]:
    """Batch-load the latest MarketSnapshot per instrument in a single ordered query."""
    unique_ids = sorted(set(instrument_ids))
    if not unique_ids:
        return {}
    rows = db.scalars(
        select(MarketSnapshot)
        .where(MarketSnapshot.instrument_id.in_(unique_ids))
        .order_by(MarketSnapshot.fetched_at.desc())
    ).all()
    latest: dict[str, MarketSnapshot] = {}
    for row in rows:
        if row.instrument_id not in latest:
            latest[row.instrument_id] = row
    return latest


def compute_portfolio_valuation(
    db: Session, portfolio: PaperPortfolio
) -> tuple[float, float, list[dict[str, Any]]]:
    """Compute equity, drawdown, and per-position metrics reconciling directly to total equity."""
    cfg = get_settings()
    positions = [
        p
        for p in db.scalars(
            select(PaperPosition).where(PaperPosition.portfolio_id == portfolio.portfolio_id)
        ).all()
        if p.quantity > 0
    ]
    snaps_by_inst = _latest_snapshots_map(db, [p.instrument_id for p in positions])
    pos_views: list[dict[str, Any]] = []
    holdings_value = 0.0

    for pos in positions:
        latest_snap = snaps_by_inst.get(pos.instrument_id)
        mark_price = float(latest_snap.raw_price if latest_snap else pos.average_price)
        mv = round(pos.quantity * mark_price, 2)
        gross_cost = pos.quantity * pos.average_price
        pnl_excl_fees = round(mv - gross_cost, 2)

        prod = ProductType(getattr(pos, "product_type", ProductType.DELIVERY.value))
        est_exit_fees = calculate_indian_equity_charges(
            mv, TradeSide.SELL, product_type=prod, settings=cfg
        ).total_charges
        basis_with_fees = (
            float(pos.cost_basis_with_fees)
            if getattr(pos, "cost_basis_with_fees", 0.0) > 0
            else round(
                gross_cost
                + calculate_indian_equity_charges(
                    gross_cost, TradeSide.BUY, product_type=prod, settings=cfg
                ).total_charges,
                2,
            )
        )
        pnl_incl_fees = round((mv - est_exit_fees) - basis_with_fees, 2)
        ret_excl = round((mark_price - pos.average_price) / max(pos.average_price, 1e-6), 5)
        ret_incl = round(pnl_incl_fees / max(basis_with_fees, 1e-6), 5)

        stop_p = getattr(pos, "stop_loss_price", None)
        target_p = getattr(pos, "take_profit_price", None)
        dist_stop = round((mark_price - stop_p) / mark_price, 5) if stop_p and mark_price > 0 else None
        dist_target = round((target_p - mark_price) / mark_price, 5) if target_p and mark_price > 0 else None

        trigger_status = "NONE"
        if stop_p is not None and mark_price <= stop_p:
            trigger_status = "STOP_HIT"
        elif target_p is not None and mark_price >= target_p:
            trigger_status = "TARGET_HIT"

        holdings_value += mv
        pos_views.append(
            {
                "instrument_id": pos.instrument_id,
                "ticker": pos.ticker,
                "sector": pos.sector,
                "quantity": pos.quantity,
                "average_price": round(pos.average_price, 2),
                "cost_basis_with_fees": round(basis_with_fees, 2),
                "current_price": round(mark_price, 2),
                "market_value": mv,
                "unrealized_pnl": pnl_excl_fees,
                "unrealized_pnl_excl_fees": pnl_excl_fees,
                "unrealized_pnl_incl_fees": pnl_incl_fees,
                "return_pct_excl_fees": ret_excl,
                "return_pct_incl_fees": ret_incl,
                "stop_loss_price": stop_p,
                "take_profit_price": target_p,
                "distance_to_stop_pct": dist_stop,
                "distance_to_target_pct": dist_target,
                "trigger_status": trigger_status,
                "product_type": prod,
                "signal_id": getattr(pos, "signal_id", None),
                "forecast_id": getattr(pos, "forecast_id", None),
                "opened_at": ensure_utc_required(pos.opened_at or pos.updated_at),
            }
        )

    total_equity = round(portfolio.available_cash + holdings_value, 2)
    if total_equity > portfolio.peak_equity:
        portfolio.peak_equity = total_equity

    today_ist = ist_date_str()
    if portfolio.daily_loss_anchor_date != today_ist:
        portfolio.daily_loss_anchor_date = today_ist
        portfolio.daily_loss_anchor_equity = total_equity

    drawdown_pct = round(
        max(0.0, (portfolio.peak_equity - total_equity) / max(portfolio.peak_equity, 1.0)), 4
    )
    return total_equity, drawdown_pct, pos_views


def _record_rejected_trade(
    db: Session,
    *,
    portfolio: PaperPortfolio,
    instrument: Instrument,
    snapshot: MarketSnapshot,
    side: TradeSide,
    product_type: ProductType,
    requested_quantity: int,
    reason: str,
    assumptions: dict[str, Any],
    notes: str | None = None,
    override_confirmed: bool = False,
) -> PaperTrade:
    trade = PaperTrade(
        portfolio_id=portfolio.portfolio_id,
        instrument_id=instrument.instrument_id,
        ticker=instrument.ticker,
        side=side.value,
        product_type=product_type.value,
        requested_quantity=requested_quantity,
        executed_quantity=0,
        execution_status=TradeExecutionStatus.REJECTED.value,
        reference_price=snapshot.raw_price,
        execution_price=snapshot.raw_price,
        estimated_fees_and_taxes=0.0,
        slippage_cost=0.0,
        spread_cost=0.0,
        rejection_reason=reason,
        notes=notes,
        override_confirmed=override_confirmed,
        execution_assumptions=assumptions,
        snapshot_id=snapshot.snapshot_id,
    )
    db.add(trade)
    db.flush()
    record_audit_event(
        db,
        action="PAPER_TRADE_REJECTED",
        resource_type="paper_trade",
        resource_id=trade.trade_id,
        actor_user_id=portfolio.user_id,
        run_scope=portfolio.run_scope,
        payload_summary={"reason": reason, "ticker": instrument.ticker, "qty": requested_quantity},
    )
    return trade


def _build_signal_snapshot(sig: SignalRecord | None) -> dict[str, Any] | None:
    if not sig:
        return None
    return {
        "signal_id": sig.signal_id,
        "forecast_id": sig.forecast_id,
        "state": sig.state,
        "eligible_entry_min": sig.eligible_entry_min,
        "eligible_entry_max": sig.eligible_entry_max,
        "profit_target": sig.profit_target,
        "risk_threshold": sig.risk_threshold,
    }


def _estimate_period_benchmark_return(
    db: Session, *, instrument_id: str, opened_at: datetime | None
) -> float:
    """Estimate market proxy return over holding window from stored snapshots (0.0 if single point)."""
    if not opened_at:
        return 0.0
    snaps = list(
        db.scalars(
            select(MarketSnapshot)
            .where(MarketSnapshot.instrument_id == instrument_id)
            .order_by(MarketSnapshot.fetched_at.asc())
        ).all()
    )
    if len(snaps) < 2 or snaps[0].raw_price <= 0:
        return 0.0
    return round(((snaps[-1].raw_price - snaps[0].raw_price) / snaps[0].raw_price) * 0.5, 5)


def _validate_trade_preconditions(
    *,
    instrument: Instrument,
    snapshot: MarketSnapshot,
    side: TradeSide,
    requested_quantity: int,
    order_type: str,
    limit_price: float | None,
    max_order_quantity: int,
    existing_pos: PaperPosition | None,
) -> str | None:
    """Validate order structure, instrument availability, and sell ownership before pricing."""
    if requested_quantity <= 0 or requested_quantity > max_order_quantity:
        return f"Quantity must be between 1 and {max_order_quantity}."
    if instrument.status != "ACTIVE" or instrument.delisted_at is not None:
        return f"Instrument is {instrument.status}; trading disabled."
    if snapshot.is_halted or snapshot.circuit_limit_hit:
        return "Trading halt or circuit limit active on instrument."
    if order_type == OrderType.LIMIT.value:
        if limit_price is None:
            return "Limit order requires a positive limit_price."
        ref_price = float(snapshot.raw_price)
        if (side == TradeSide.BUY and limit_price < ref_price * 0.995) or (
            side == TradeSide.SELL and limit_price > ref_price * 1.005
        ):
            return f"Limit price ₹{limit_price:.2f} did not cross simulated market price ₹{ref_price:.2f}."
    if side == TradeSide.SELL:
        if not existing_pos or existing_pos.quantity <= 0:
            return "No open paper position to sell."
        if requested_quantity > existing_pos.quantity:
            return f"Cannot sell {requested_quantity} shares; only {existing_pos.quantity} held."
    return None


def _validate_buy_risk_limits(
    *,
    portfolio: PaperPortfolio,
    instrument: Instrument,
    limits: dict[str, Any],
    total_equity: float,
    drawdown_pct: float,
    pos_views: list[dict[str, Any]],
    notional: float,
    fees_taxes: float,
    exec_price: float,
    exec_qty: int,
    eff_stop: float | None,
    existing_pos: PaperPosition | None,
    assumptions: dict[str, Any],
) -> str | None:
    """Enforce drawdown, daily loss, max positions, cash, single-stock, and sector caps."""
    if drawdown_pct >= limits["max_drawdown_pct"]:
        return f"Drawdown limit reached ({drawdown_pct:.1%} >= {limits['max_drawdown_pct']:.0%}); new BUY orders blocked."

    anchor_eq = float(portfolio.daily_loss_anchor_equity or portfolio.initial_capital)
    daily_loss_pct = max(0.0, (anchor_eq - total_equity) / max(anchor_eq, 1.0))
    if daily_loss_pct >= limits["daily_loss_limit_pct"]:
        return f"Daily loss limit reached ({daily_loss_pct:.1%} >= {limits['daily_loss_limit_pct']:.0%}); new BUY orders blocked."

    open_inst_ids = {p["instrument_id"] for p in pos_views}
    if instrument.instrument_id not in open_inst_ids and len(open_inst_ids) >= limits["max_positions"]:
        return f"Max open positions limit reached ({limits['max_positions']})."

    total_outlay = notional + fees_taxes
    if total_outlay > portfolio.available_cash:
        return f"Insufficient virtual cash: required ₹{total_outlay:,.2f}, available ₹{portfolio.available_cash:,.2f}."

    current_inst_val = sum(p["market_value"] for p in pos_views if p["instrument_id"] == instrument.instrument_id)
    if (current_inst_val + notional) / max(total_equity, 1.0) > limits["max_position_pct"]:
        return f"Position-size limit exceeded (max {limits['max_position_pct']:.0%} of equity per stock)."

    current_sector_val = sum(p["market_value"] for p in pos_views if p["sector"] == instrument.sector)
    if (current_sector_val + notional) / max(total_equity, 1.0) > limits["max_sector_exposure_pct"]:
        return f"Sector exposure limit exceeded (max {limits['max_sector_exposure_pct']:.0%} in {instrument.sector})."

    if eff_stop is not None and eff_stop < exec_price:
        total_pos_qty = (existing_pos.quantity if existing_pos else 0) + exec_qty
        est_risk = total_pos_qty * (exec_price - eff_stop)
        if est_risk > (total_equity * limits["risk_per_trade_pct"]) * 1.5:
            assumptions["risk_per_trade_warning"] = (
                f"Estimated stop-loss risk ₹{est_risk:,.2f} exceeds standard {limits['risk_per_trade_pct']:.1%} budget."
            )
    return None


def _apply_buy_fill(
    db: Session,
    *,
    portfolio: PaperPortfolio,
    instrument: Instrument,
    existing_pos: PaperPosition | None,
    sig: SignalRecord | None,
    product_type: ProductType,
    exec_qty: int,
    exec_price: float,
    total_outlay: float,
    fees_taxes: float,
    eff_stop: float | None,
    eff_target: float | None,
) -> None:
    portfolio.available_cash = round(portfolio.available_cash - total_outlay, 2)
    portfolio.total_fees_paid = round(float(portfolio.total_fees_paid or 0.0) + fees_taxes, 2)
    if existing_pos:
        old_qty = existing_pos.quantity
        new_qty = old_qty + exec_qty
        existing_pos.average_price = round(
            ((existing_pos.average_price * old_qty) + (exec_price * exec_qty)) / new_qty, 4
        )
        existing_pos.cost_basis_with_fees = round(float(existing_pos.cost_basis_with_fees or 0.0) + total_outlay, 2)
        existing_pos.quantity = new_qty
        if eff_stop is not None:
            existing_pos.stop_loss_price = eff_stop
        if eff_target is not None:
            existing_pos.take_profit_price = eff_target
        if sig:
            existing_pos.signal_id = sig.signal_id
            existing_pos.forecast_id = sig.forecast_id
        existing_pos.product_type = product_type.value
        existing_pos.opened_at = existing_pos.opened_at or datetime.now(UTC)
        existing_pos.updated_at = datetime.now(UTC)
    else:
        db.add(
            PaperPosition(
                portfolio_id=portfolio.portfolio_id,
                instrument_id=instrument.instrument_id,
                ticker=instrument.ticker,
                sector=instrument.sector,
                quantity=exec_qty,
                average_price=exec_price,
                cost_basis_with_fees=round(total_outlay, 2),
                stop_loss_price=eff_stop,
                take_profit_price=eff_target,
                product_type=product_type.value,
                signal_id=sig.signal_id if sig else None,
                forecast_id=sig.forecast_id if sig else None,
                opened_at=datetime.now(UTC),
            )
        )


def _apply_sell_fill(
    *,
    portfolio: PaperPortfolio,
    existing_pos: PaperPosition,
    exec_qty: int,
    exec_price: float,
    notional: float,
    fees_taxes: float,
) -> tuple[float, float, bool, float, str | None, datetime | None]:
    sell_ratio = exec_qty / max(existing_pos.quantity, 1)
    allocated_cost_basis = round(float(existing_pos.cost_basis_with_fees or 0.0) * sell_ratio, 2)
    if allocated_cost_basis <= 0:
        allocated_cost_basis = round(exec_qty * existing_pos.average_price, 2)

    realized_gross = round((exec_price - existing_pos.average_price) * exec_qty, 2)
    realized_net = round((notional - fees_taxes) - allocated_cost_basis, 2)

    portfolio.available_cash = round(portfolio.available_cash + max(0.0, notional - fees_taxes), 2)
    portfolio.realized_pnl_gross = round(float(portfolio.realized_pnl_gross or 0.0) + realized_gross, 2)
    portfolio.realized_pnl_net = round(float(portfolio.realized_pnl_net or 0.0) + realized_net, 2)
    portfolio.total_fees_paid = round(float(portfolio.total_fees_paid or 0.0) + fees_taxes, 2)

    entry_avg = float(existing_pos.average_price)
    linked_fct_id = existing_pos.forecast_id
    opened_ts = existing_pos.opened_at
    existing_pos.cost_basis_with_fees = round(
        max(0.0, float(existing_pos.cost_basis_with_fees or 0.0) - allocated_cost_basis), 2
    )
    existing_pos.quantity -= exec_qty
    existing_pos.updated_at = datetime.now(UTC)

    fully_closed = existing_pos.quantity == 0
    if fully_closed:
        existing_pos.stop_loss_price = None
        existing_pos.take_profit_price = None

    return realized_gross, realized_net, fully_closed, entry_avg, linked_fct_id, opened_ts


def execute_paper_trade(
    db: Session,
    *,
    portfolio: PaperPortfolio,
    instrument: Instrument,
    side: TradeSide,
    requested_quantity: int,
    order_type: str = "MARKET",
    product_type: ProductType = ProductType.DELIVERY,
    limit_price: float | None = None,
    stop_loss_price: float | None = None,
    take_profit_price: float | None = None,
    signal_id: str | None = None,
    override_confirmed: bool = False,
    notes: str | None = None,
    trigger_reason: str | None = None,
    idempotency_key: str | None = None,
    snapshot_override: MarketSnapshot | None = None,
) -> PaperTrade:
    """Execute a validated simulated trade using the shared configured fee, slippage & risk engine."""
    cfg = get_settings()
    limits = _portfolio_limits(portfolio)
    snapshot = snapshot_override or capture_market_snapshot(db, instrument)
    ref_price = float(snapshot.raw_price)
    sig = db.get(SignalRecord, signal_id) if signal_id else None
    eff_stop = stop_loss_price if stop_loss_price is not None else (sig.risk_threshold if sig else None)
    eff_target = take_profit_price if take_profit_price is not None else (sig.profit_target if sig else None)

    assumptions: dict[str, Any] = {
        "simulation_only": True,
        "signal_id": signal_id,
        "provider": snapshot.provider,
        "is_cached_fallback": snapshot.is_cached_fallback,
        "order_type": order_type,
        "product_type": product_type.value,
        "limit_price": limit_price,
        "stop_loss_price": eff_stop,
        "take_profit_price": eff_target,
        "bid_ask_spread_bps": snapshot.bid_ask_spread_bps,
        "adv_20d": snapshot.avg_daily_volume_20d,
        "max_adv_participation": limits["max_adv_participation"],
    }

    existing_pos = db.scalar(
        select(PaperPosition).where(
            PaperPosition.portfolio_id == portfolio.portfolio_id,
            PaperPosition.instrument_id == instrument.instrument_id,
        )
    )
    pre_err = _validate_trade_preconditions(
        instrument=instrument,
        snapshot=snapshot,
        side=side,
        requested_quantity=requested_quantity,
        order_type=order_type,
        limit_price=limit_price,
        max_order_quantity=cfg.max_order_quantity,
        existing_pos=existing_pos,
    )
    if pre_err:
        return _record_rejected_trade(
            db,
            portfolio=portfolio,
            instrument=instrument,
            snapshot=snapshot,
            side=side,
            product_type=product_type,
            requested_quantity=max(0, requested_quantity),
            reason=pre_err,
            assumptions=assumptions,
            notes=notes,
            override_confirmed=override_confirmed,
        )

    total_equity, drawdown_pct, pos_views = compute_portfolio_valuation(db, portfolio)
    max_fillable = max(1, int(snapshot.avg_daily_volume_20d * limits["max_adv_participation"]))
    exec_qty = (
        min(requested_quantity, max_fillable, existing_pos.quantity)
        if side == TradeSide.SELL and existing_pos
        else min(requested_quantity, max_fillable)
    )

    slip = calculate_slippage_and_spread(
        reference_price=ref_price,
        quantity=exec_qty,
        avg_daily_volume_20d=snapshot.avg_daily_volume_20d,
        bid_ask_spread_bps=snapshot.bid_ask_spread_bps,
        settings=cfg,
    )
    direction = 1.0 if side == TradeSide.BUY else -1.0
    exec_price = round(ref_price * (1.0 + direction * slip.total_friction_ratio), 2)
    notional = round(exec_qty * exec_price, 2)
    fee_bd = calculate_indian_equity_charges(notional, side, product_type=product_type, settings=cfg)
    fees_taxes = fee_bd.total_charges
    assumptions["fee_breakdown"] = {
        "brokerage": fee_bd.brokerage,
        "stt": fee_bd.stt,
        "exchange_txn": fee_bd.exchange_txn,
        "sebi_charges": fee_bd.sebi_charges,
        "stamp_duty": fee_bd.stamp_duty,
        "gst": fee_bd.gst,
    }

    realized_gross: float | None = None
    realized_net: float | None = None
    position_fully_closed = False
    entry_avg, linked_fct_id, opened_ts = 0.0, None, None

    if side == TradeSide.BUY:
        buy_err = _validate_buy_risk_limits(
            portfolio=portfolio,
            instrument=instrument,
            limits=limits,
            total_equity=total_equity,
            drawdown_pct=drawdown_pct,
            pos_views=pos_views,
            notional=notional,
            fees_taxes=fees_taxes,
            exec_price=exec_price,
            exec_qty=exec_qty,
            eff_stop=eff_stop,
            existing_pos=existing_pos,
            assumptions=assumptions,
        )
        if buy_err:
            return _record_rejected_trade(
                db,
                portfolio=portfolio,
                instrument=instrument,
                snapshot=snapshot,
                side=side,
                product_type=product_type,
                requested_quantity=requested_quantity,
                reason=buy_err,
                assumptions=assumptions,
                notes=notes,
                override_confirmed=override_confirmed,
            )
        _apply_buy_fill(
            db,
            portfolio=portfolio,
            instrument=instrument,
            existing_pos=existing_pos,
            sig=sig,
            product_type=product_type,
            exec_qty=exec_qty,
            exec_price=exec_price,
            total_outlay=notional + fees_taxes,
            fees_taxes=fees_taxes,
            eff_stop=eff_stop,
            eff_target=eff_target,
        )
    elif existing_pos is not None:
        (
            realized_gross,
            realized_net,
            position_fully_closed,
            entry_avg,
            linked_fct_id,
            opened_ts,
        ) = _apply_sell_fill(
            portfolio=portfolio,
            existing_pos=existing_pos,
            exec_qty=exec_qty,
            exec_price=exec_price,
            notional=notional,
            fees_taxes=fees_taxes,
        )

    status = TradeExecutionStatus.PARTIAL_FILL if exec_qty < requested_quantity else TradeExecutionStatus.FILLED
    trade = PaperTrade(
        portfolio_id=portfolio.portfolio_id,
        instrument_id=instrument.instrument_id,
        ticker=instrument.ticker,
        side=side.value,
        product_type=product_type.value,
        requested_quantity=requested_quantity,
        executed_quantity=exec_qty,
        execution_status=status.value,
        reference_price=ref_price,
        execution_price=exec_price,
        estimated_fees_and_taxes=fees_taxes,
        slippage_cost=slip.slippage_cost_inr,
        spread_cost=slip.spread_cost_inr,
        realized_pnl_gross=realized_gross,
        realized_pnl_net=realized_net,
        notes=notes,
        signal_snapshot=_build_signal_snapshot(sig),
        trigger_reason=trigger_reason or "MANUAL",
        override_confirmed=override_confirmed,
        idempotency_key=idempotency_key,
        execution_assumptions={**assumptions, "max_fillable_adv_qty": max_fillable},
        snapshot_id=snapshot.snapshot_id,
    )
    db.add(trade)
    db.flush()

    if override_confirmed:
        record_audit_event(
            db,
            action="PAPER_TRADE_OVERRIDE_CONFIRMED",
            resource_type="paper_trade",
            resource_id=trade.trade_id,
            actor_user_id=portfolio.user_id,
            run_scope=portfolio.run_scope,
            payload_summary={"signal_id": signal_id, "ticker": instrument.ticker},
        )

    sync_signal_state_on_trade(
        db,
        signal_id=signal_id or (existing_pos.signal_id if existing_pos else None),
        executed_buy=(side == TradeSide.BUY and exec_qty > 0),
        position_fully_closed=position_fully_closed,
        actor_user_id=portfolio.user_id,
        reason=f"Paper {side.value} executed ({exec_qty} {instrument.ticker} @ ₹{exec_price:.2f}).",
    )

    if side == TradeSide.SELL and position_fully_closed and portfolio.run_scope == RunScope.BASELINE.value:
        record_closed_trade_outcome(
            db,
            trade=trade,
            entry_price=entry_avg,
            realized_price=exec_price,
            benchmark_return=_estimate_period_benchmark_return(
                db, instrument_id=instrument.instrument_id, opened_at=opened_ts
            ),
            forecast_id=linked_fct_id,
            actor_user_id=portfolio.user_id,
        )

    record_audit_event(
        db,
        action="PAPER_TRADE_EXECUTED",
        resource_type="paper_trade",
        resource_id=trade.trade_id,
        actor_user_id=portfolio.user_id,
        run_scope=portfolio.run_scope,
        payload_summary={
            "side": side.value,
            "ticker": instrument.ticker,
            "status": status.value,
            "executed_qty": exec_qty,
            "exec_price": exec_price,
            "trigger_reason": trade.trigger_reason,
        },
    )
    return trade
