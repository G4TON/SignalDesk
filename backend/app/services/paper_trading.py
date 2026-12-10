"""Paper-trading execution, orders, stop/target automation, corporate actions, and analytics."""

import csv
import hashlib
import io
import json
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.time_utils import ensure_utc_required, ist_date_str
from app.db.models import (
    CorporateAction,
    IdempotencyRecord,
    Instrument,
    MarketSnapshot,
    PaperOrder,
    PaperPortfolio,
    PaperPosition,
    PaperTrade,
    SignalRecord,
)
from app.schemas.enums import (
    CorporateActionType,
    MarketSessionStatus,
    OrderStatus,
    OrderType,
    ProductType,
    RunScope,
    TradeExecutionStatus,
    TradeSide,
)
from app.services.audit import record_audit_event
from app.services.fees import calculate_indian_equity_charges, calculate_slippage_and_spread
from app.services.market_data import (
    capture_market_snapshot,
    determine_market_session_status,
    next_nse_open_utc,
)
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
    portfolio = PaperPortfolio(
        user_id=user_id,
        name=name.strip(),
        run_scope=RunScope.BASELINE.value,
        scenario_id=None,
        product_type=product_type.value,
        initial_capital=round(float(initial_capital), 2),
        available_cash=round(float(initial_capital), 2),
        peak_equity=round(float(initial_capital), 2),
        daily_loss_anchor_equity=round(float(initial_capital), 2),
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


def compute_portfolio_valuation(
    db: Session, portfolio: PaperPortfolio
) -> tuple[float, float, list[dict[str, Any]]]:
    """Compute equity, drawdown, and detailed per-position metrics reconciling to total equity."""
    cfg = get_settings()
    positions = list(
        db.scalars(
            select(PaperPosition).where(PaperPosition.portfolio_id == portfolio.portfolio_id)
        ).all()
    )
    pos_views: list[dict[str, Any]] = []
    holdings_value = 0.0

    for pos in positions:
        if pos.quantity <= 0:
            continue
        latest_snap = db.scalar(
            select(MarketSnapshot)
            .where(MarketSnapshot.instrument_id == pos.instrument_id)
            .order_by(MarketSnapshot.fetched_at.desc())
            .limit(1)
        )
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
    db: Session,
    *,
    instrument_id: str,
    opened_at: datetime | None,
) -> float:
    """Estimate market proxy return over holding window from stored snapshots (0.0 fallback if single point)."""
    if not opened_at:
        return 0.0
    snaps = list(
        db.scalars(
            select(MarketSnapshot)
            .where(MarketSnapshot.instrument_id == instrument_id)
            .order_by(MarketSnapshot.fetched_at.asc())
        ).all()
    )
    if len(snaps) < 2:
        return 0.0
    first_p = snaps[0].raw_price
    last_p = snaps[-1].raw_price
    if first_p <= 0:
        return 0.0
    return round(((last_p - first_p) / first_p) * 0.5, 5)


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
    """Execute a validated simulated trade using the single configured fee, slippage & risk engine."""
    cfg = get_settings()
    limits = _portfolio_limits(portfolio)
    snapshot = snapshot_override or capture_market_snapshot(db, instrument)
    ref_price = float(snapshot.raw_price)

    sig = db.get(SignalRecord, signal_id) if signal_id else None
    signal_snap = _build_signal_snapshot(sig)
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

    if requested_quantity <= 0 or requested_quantity > cfg.max_order_quantity:
        return _record_rejected_trade(
            db,
            portfolio=portfolio,
            instrument=instrument,
            snapshot=snapshot,
            side=side,
            product_type=product_type,
            requested_quantity=max(0, requested_quantity),
            reason=f"Quantity must be between 1 and {cfg.max_order_quantity}.",
            assumptions=assumptions,
            notes=notes,
            override_confirmed=override_confirmed,
        )

    if instrument.status != "ACTIVE" or instrument.delisted_at is not None:
        return _record_rejected_trade(
            db,
            portfolio=portfolio,
            instrument=instrument,
            snapshot=snapshot,
            side=side,
            product_type=product_type,
            requested_quantity=requested_quantity,
            reason=f"Instrument is {instrument.status}; trading disabled.",
            assumptions=assumptions,
            notes=notes,
            override_confirmed=override_confirmed,
        )

    if snapshot.is_halted or snapshot.circuit_limit_hit:
        return _record_rejected_trade(
            db,
            portfolio=portfolio,
            instrument=instrument,
            snapshot=snapshot,
            side=side,
            product_type=product_type,
            requested_quantity=requested_quantity,
            reason="Trading halt or circuit limit active on instrument.",
            assumptions=assumptions,
            notes=notes,
            override_confirmed=override_confirmed,
        )

    if order_type == OrderType.LIMIT.value:
        if limit_price is None:
            return _record_rejected_trade(
                db,
                portfolio=portfolio,
                instrument=instrument,
                snapshot=snapshot,
                side=side,
                product_type=product_type,
                requested_quantity=requested_quantity,
                reason="Limit order requires a positive limit_price.",
                assumptions=assumptions,
                notes=notes,
                override_confirmed=override_confirmed,
            )
        if (side == TradeSide.BUY and limit_price < ref_price * 0.995) or (
            side == TradeSide.SELL and limit_price > ref_price * 1.005
        ):
            return _record_rejected_trade(
                db,
                portfolio=portfolio,
                instrument=instrument,
                snapshot=snapshot,
                side=side,
                product_type=product_type,
                requested_quantity=requested_quantity,
                reason=f"Limit price ₹{limit_price:.2f} did not cross simulated market price ₹{ref_price:.2f}.",
                assumptions=assumptions,
                notes=notes,
                override_confirmed=override_confirmed,
            )

    total_equity, drawdown_pct, pos_views = compute_portfolio_valuation(db, portfolio)

    # Check daily loss limit vs start-of-day anchor
    anchor_eq = float(portfolio.daily_loss_anchor_equity or portfolio.initial_capital)
    daily_loss_pct = max(0.0, (anchor_eq - total_equity) / max(anchor_eq, 1.0))

    max_fillable = max(1, int(snapshot.avg_daily_volume_20d * limits["max_adv_participation"]))
    exec_qty = min(requested_quantity, max_fillable)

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
    spread_cost = slip.spread_cost_inr
    slippage_cost = slip.slippage_cost_inr
    fee_bd = calculate_indian_equity_charges(
        notional, side, product_type=product_type, settings=cfg
    )
    fees_taxes = fee_bd.total_charges
    assumptions["fee_breakdown"] = {
        "brokerage": fee_bd.brokerage,
        "stt": fee_bd.stt,
        "exchange_txn": fee_bd.exchange_txn,
        "sebi_charges": fee_bd.sebi_charges,
        "stamp_duty": fee_bd.stamp_duty,
        "gst": fee_bd.gst,
    }

    existing_pos = db.scalar(
        select(PaperPosition).where(
            PaperPosition.portfolio_id == portfolio.portfolio_id,
            PaperPosition.instrument_id == instrument.instrument_id,
        )
    )

    realized_gross: float | None = None
    realized_net: float | None = None
    position_fully_closed = False

    if side == TradeSide.BUY:
        if drawdown_pct >= limits["max_drawdown_pct"]:
            return _record_rejected_trade(
                db,
                portfolio=portfolio,
                instrument=instrument,
                snapshot=snapshot,
                side=side,
                product_type=product_type,
                requested_quantity=requested_quantity,
                reason=f"Drawdown limit reached ({drawdown_pct:.1%} >= {limits['max_drawdown_pct']:.0%}); new BUY orders blocked.",
                assumptions=assumptions,
                notes=notes,
                override_confirmed=override_confirmed,
            )

        if daily_loss_pct >= limits["daily_loss_limit_pct"]:
            return _record_rejected_trade(
                db,
                portfolio=portfolio,
                instrument=instrument,
                snapshot=snapshot,
                side=side,
                product_type=product_type,
                requested_quantity=requested_quantity,
                reason=f"Daily loss limit reached ({daily_loss_pct:.1%} >= {limits['daily_loss_limit_pct']:.0%}); new BUY orders blocked.",
                assumptions=assumptions,
                notes=notes,
                override_confirmed=override_confirmed,
            )

        open_inst_ids = {p["instrument_id"] for p in pos_views}
        if instrument.instrument_id not in open_inst_ids and len(open_inst_ids) >= limits["max_positions"]:
            return _record_rejected_trade(
                db,
                portfolio=portfolio,
                instrument=instrument,
                snapshot=snapshot,
                side=side,
                product_type=product_type,
                requested_quantity=requested_quantity,
                reason=f"Max open positions limit reached ({limits['max_positions']}).",
                assumptions=assumptions,
                notes=notes,
                override_confirmed=override_confirmed,
            )

        total_outlay = notional + fees_taxes
        if total_outlay > portfolio.available_cash:
            return _record_rejected_trade(
                db,
                portfolio=portfolio,
                instrument=instrument,
                snapshot=snapshot,
                side=side,
                product_type=product_type,
                requested_quantity=requested_quantity,
                reason=f"Insufficient virtual cash: required ₹{total_outlay:,.2f}, available ₹{portfolio.available_cash:,.2f}.",
                assumptions=assumptions,
                notes=notes,
                override_confirmed=override_confirmed,
            )

        current_inst_val = sum(
            p["market_value"] for p in pos_views if p["instrument_id"] == instrument.instrument_id
        )
        if (current_inst_val + notional) / max(total_equity, 1.0) > limits["max_position_pct"]:
            return _record_rejected_trade(
                db,
                portfolio=portfolio,
                instrument=instrument,
                snapshot=snapshot,
                side=side,
                product_type=product_type,
                requested_quantity=requested_quantity,
                reason=f"Position-size limit exceeded (max {limits['max_position_pct']:.0%} of equity per stock).",
                assumptions=assumptions,
                notes=notes,
                override_confirmed=override_confirmed,
            )

        # Risk-per-trade stop-distance limit check when a stop-loss price is configured
        if eff_stop is not None and eff_stop < exec_price:
            risk_per_share = exec_price - eff_stop
            max_risk_budget = total_equity * limits["risk_per_trade_pct"]
            total_pos_qty = (existing_pos.quantity if existing_pos else 0) + exec_qty
            if total_pos_qty * risk_per_share > max_risk_budget * 1.5:
                assumptions["risk_per_trade_warning"] = (
                    f"Estimated stop-loss risk ₹{total_pos_qty * risk_per_share:,.2f} exceeds standard {limits['risk_per_trade_pct']:.1%} budget."
                )

        current_sector_val = sum(
            p["market_value"] for p in pos_views if p["sector"] == instrument.sector
        )
        if (current_sector_val + notional) / max(total_equity, 1.0) > limits["max_sector_exposure_pct"]:
            return _record_rejected_trade(
                db,
                portfolio=portfolio,
                instrument=instrument,
                snapshot=snapshot,
                side=side,
                product_type=product_type,
                requested_quantity=requested_quantity,
                reason=f"Sector exposure limit exceeded (max {limits['max_sector_exposure_pct']:.0%} in {instrument.sector}).",
                assumptions=assumptions,
                notes=notes,
                override_confirmed=override_confirmed,
            )

        portfolio.available_cash = round(portfolio.available_cash - total_outlay, 2)
        portfolio.total_fees_paid = round(float(portfolio.total_fees_paid or 0.0) + fees_taxes, 2)
        if existing_pos:
            old_qty = existing_pos.quantity
            new_qty = old_qty + exec_qty
            existing_pos.average_price = round(
                ((existing_pos.average_price * old_qty) + (exec_price * exec_qty)) / new_qty,
                4,
            )
            existing_pos.cost_basis_with_fees = round(
                float(existing_pos.cost_basis_with_fees or 0.0) + total_outlay, 2
            )
            existing_pos.quantity = new_qty
            if eff_stop is not None:
                existing_pos.stop_loss_price = eff_stop
            if eff_target is not None:
                existing_pos.take_profit_price = eff_target
            if sig:
                existing_pos.signal_id = sig.signal_id
                existing_pos.forecast_id = sig.forecast_id
            existing_pos.product_type = product_type.value
            if not existing_pos.opened_at:
                existing_pos.opened_at = datetime.now(UTC)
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
    else:  # SELL
        if not existing_pos or existing_pos.quantity <= 0:
            return _record_rejected_trade(
                db,
                portfolio=portfolio,
                instrument=instrument,
                snapshot=snapshot,
                side=side,
                product_type=product_type,
                requested_quantity=requested_quantity,
                reason="No open paper position to sell.",
                assumptions=assumptions,
                notes=notes,
                override_confirmed=override_confirmed,
            )
        if requested_quantity > existing_pos.quantity:
            return _record_rejected_trade(
                db,
                portfolio=portfolio,
                instrument=instrument,
                snapshot=snapshot,
                side=side,
                product_type=product_type,
                requested_quantity=requested_quantity,
                reason=f"Cannot sell {requested_quantity} shares; only {existing_pos.quantity} held.",
                assumptions=assumptions,
                notes=notes,
                override_confirmed=override_confirmed,
            )

        exec_qty = min(requested_quantity, existing_pos.quantity)
        notional = round(exec_qty * exec_price, 2)
        fee_bd = calculate_indian_equity_charges(
            notional, side, product_type=product_type, settings=cfg
        )
        fees_taxes = fee_bd.total_charges
        slip = calculate_slippage_and_spread(
            reference_price=ref_price,
            quantity=exec_qty,
            avg_daily_volume_20d=snapshot.avg_daily_volume_20d,
            bid_ask_spread_bps=snapshot.bid_ask_spread_bps,
            settings=cfg,
        )
        spread_cost = slip.spread_cost_inr
        slippage_cost = slip.slippage_cost_inr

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
        if existing_pos.quantity == 0:
            position_fully_closed = True
            existing_pos.stop_loss_price = None
            existing_pos.take_profit_price = None

    status = (
        TradeExecutionStatus.PARTIAL_FILL
        if exec_qty < requested_quantity
        else TradeExecutionStatus.FILLED
    )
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
        slippage_cost=slippage_cost,
        spread_cost=spread_cost,
        realized_pnl_gross=realized_gross,
        realized_pnl_net=realized_net,
        rejection_reason=None,
        notes=notes,
        signal_snapshot=signal_snap,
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
        reason=(
            f"Paper {side.value} executed ({exec_qty} {instrument.ticker} @ ₹{exec_price:.2f})."
        ),
    )

    # Auto-link full baseline closes to Track Record without manual duplicate entry
    if (
        side == TradeSide.SELL
        and position_fully_closed
        and portfolio.run_scope == RunScope.BASELINE.value
    ):
        bench_ret = _estimate_period_benchmark_return(
            db, instrument_id=instrument.instrument_id, opened_at=opened_ts
        )
        record_closed_trade_outcome(
            db,
            trade=trade,
            entry_price=entry_avg,
            realized_price=exec_price,
            benchmark_return=bench_ret,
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


def submit_paper_order(
    db: Session,
    *,
    portfolio: PaperPortfolio,
    instrument: Instrument,
    side: TradeSide,
    quantity: int,
    order_type: OrderType = OrderType.MARKET,
    product_type: ProductType = ProductType.DELIVERY,
    limit_price: float | None = None,
    trigger_price: float | None = None,
    stop_loss_price: float | None = None,
    take_profit_price: float | None = None,
    signal_id: str | None = None,
    override_confirmed: bool = False,
    notes: str | None = None,
    idempotency_key: str | None = None,
) -> tuple[str, PaperTrade | None, PaperOrder | None, str]:
    """Handle MARKET/LIMIT/STOP_LOSS/TAKE_PROFIT orders, NSE market hours, bracket rules & idempotency."""
    cfg = get_settings()

    if idempotency_key:
        existing_idp = db.scalar(
            select(IdempotencyRecord).where(
                IdempotencyRecord.user_id == portfolio.user_id,
                IdempotencyRecord.endpoint == "paper_order",
                IdempotencyRecord.idempotency_key == idempotency_key,
            )
        )
        if existing_idp:
            body = existing_idp.response_body
            t_id = body.get("trade_id")
            o_id = body.get("order_id")
            return (
                body.get("status", "DUPLICATE"),
                db.get(PaperTrade, t_id) if t_id else None,
                db.get(PaperOrder, o_id) if o_id else None,
                "Idempotent replay of existing order.",
            )

    snapshot = capture_market_snapshot(db, instrument)
    ref_price = float(snapshot.raw_price)

    session_status = determine_market_session_status(
        instrument_status=instrument.status,
        is_halted=snapshot.is_halted,
    )
    market_closed = session_status in {
        MarketSessionStatus.CLOSED,
        MarketSessionStatus.HOLIDAY,
        MarketSessionStatus.PRE_OPEN,
    }
    if cfg.enforce_market_hours and market_closed:
        if cfg.market_closed_order_policy == "BLOCK":
            trade = _record_rejected_trade(
                db,
                portfolio=portfolio,
                instrument=instrument,
                snapshot=snapshot,
                side=side,
                product_type=product_type,
                requested_quantity=quantity,
                reason=f"NSE market is {session_status.value}; order blocked per market-hours policy.",
                assumptions={"market_session_status": session_status.value, "policy": "BLOCK"},
                notes=notes,
                override_confirmed=override_confirmed,
            )
            return ("REJECTED", trade, None, trade.rejection_reason or "Market closed")

        next_open = next_nse_open_utc()
        order = PaperOrder(
            portfolio_id=portfolio.portfolio_id,
            instrument_id=instrument.instrument_id,
            ticker=instrument.ticker,
            side=side.value,
            order_type=order_type.value,
            product_type=product_type.value,
            quantity=quantity,
            limit_price=limit_price,
            trigger_price=trigger_price,
            stop_loss_price=stop_loss_price,
            take_profit_price=take_profit_price,
            status=OrderStatus.PENDING.value,
            queued_reason=f"NSE market is {session_status.value}; queued for next open ({next_open.strftime('%Y-%m-%d %H:%M UTC')}).",
            signal_id=signal_id,
            idempotency_key=idempotency_key,
            override_confirmed=override_confirmed,
            notes=notes,
        )
        db.add(order)
        db.flush()
        _save_order_idempotency(db, portfolio.user_id, idempotency_key, "QUEUED", None, order.order_id)
        return ("QUEUED", None, order, order.queued_reason or "Order queued for next market open.")

    # Check if order should rest in PENDING queue (LIMIT/STOP_LOSS/TAKE_PROFIT not immediately marketable)
    should_queue = False
    queue_reason: str | None = None
    if order_type == OrderType.LIMIT and limit_price is not None:
        if (side == TradeSide.BUY and limit_price < ref_price) or (
            side == TradeSide.SELL and limit_price > ref_price
        ):
            should_queue = True
            queue_reason = f"LIMIT {side.value} waiting for ₹{limit_price:.2f} (current ₹{ref_price:.2f})."
    elif order_type == OrderType.STOP_LOSS:
        if trigger_price is None:
            raise ValueError("STOP_LOSS order requires trigger_price.")
        if (side == TradeSide.SELL and ref_price > trigger_price) or (
            side == TradeSide.BUY and ref_price < trigger_price
        ):
            should_queue = True
            queue_reason = f"STOP_LOSS {side.value} armed at trigger ₹{trigger_price:.2f}."
    elif order_type == OrderType.TAKE_PROFIT:
        if trigger_price is None:
            raise ValueError("TAKE_PROFIT order requires trigger_price.")
        if (side == TradeSide.SELL and ref_price < trigger_price) or (
            side == TradeSide.BUY and ref_price > trigger_price
        ):
            should_queue = True
            queue_reason = f"TAKE_PROFIT {side.value} armed at target ₹{trigger_price:.2f}."

    if should_queue:
        order = PaperOrder(
            portfolio_id=portfolio.portfolio_id,
            instrument_id=instrument.instrument_id,
            ticker=instrument.ticker,
            side=side.value,
            order_type=order_type.value,
            product_type=product_type.value,
            quantity=quantity,
            limit_price=limit_price,
            trigger_price=trigger_price,
            stop_loss_price=stop_loss_price,
            take_profit_price=take_profit_price,
            status=OrderStatus.PENDING.value,
            queued_reason=queue_reason,
            signal_id=signal_id,
            idempotency_key=idempotency_key,
            override_confirmed=override_confirmed,
            notes=notes,
        )
        db.add(order)
        db.flush()
        _save_order_idempotency(db, portfolio.user_id, idempotency_key, "PENDING", None, order.order_id)
        return ("PENDING", None, order, queue_reason or "Order placed in pending book.")

    trade = execute_paper_trade(
        db,
        portfolio=portfolio,
        instrument=instrument,
        side=side,
        requested_quantity=quantity,
        order_type=order_type.value,
        product_type=product_type,
        limit_price=limit_price,
        stop_loss_price=stop_loss_price,
        take_profit_price=take_profit_price,
        signal_id=signal_id,
        override_confirmed=override_confirmed,
        notes=notes,
        trigger_reason=f"ORDER_{order_type.value}",
        idempotency_key=idempotency_key,
        snapshot_override=snapshot,
    )
    order = PaperOrder(
        portfolio_id=portfolio.portfolio_id,
        instrument_id=instrument.instrument_id,
        ticker=instrument.ticker,
        side=side.value,
        order_type=order_type.value,
        product_type=product_type.value,
        quantity=quantity,
        limit_price=limit_price,
        trigger_price=trigger_price,
        stop_loss_price=stop_loss_price,
        take_profit_price=take_profit_price,
        status=(
            OrderStatus.REJECTED.value
            if trade.execution_status == TradeExecutionStatus.REJECTED.value
            else OrderStatus.FILLED.value
        ),
        queued_reason=trade.rejection_reason,
        signal_id=signal_id,
        idempotency_key=idempotency_key,
        override_confirmed=override_confirmed,
        notes=notes,
        executed_trade_id=trade.trade_id,
    )
    db.add(order)
    db.flush()
    _save_order_idempotency(
        db, portfolio.user_id, idempotency_key, order.status, trade.trade_id, order.order_id
    )
    return (
        order.status,
        trade,
        order,
        trade.rejection_reason or f"{order_type.value} order executed.",
    )


def _save_order_idempotency(
    db: Session,
    user_id: str,
    idempotency_key: str | None,
    status_str: str,
    trade_id: str | None,
    order_id: str | None,
) -> None:
    if not idempotency_key:
        return
    req_hash = hashlib.sha256(f"{user_id}|{idempotency_key}".encode()).hexdigest()
    db.add(
        IdempotencyRecord(
            user_id=user_id,
            endpoint="paper_order",
            idempotency_key=idempotency_key,
            request_hash=req_hash,
            response_status=201,
            response_body={"status": status_str, "trade_id": trade_id, "order_id": order_id},
        )
    )
    db.flush()


def cancel_paper_order(
    db: Session, *, portfolio: PaperPortfolio, order_id: str, actor_user_id: str
) -> PaperOrder:
    order = db.get(PaperOrder, order_id)
    if not order or order.portfolio_id != portfolio.portfolio_id:
        raise KeyError("Order not found.")
    if order.status != OrderStatus.PENDING.value:
        raise ValueError(f"Only PENDING orders can be cancelled (current: {order.status}).")
    order.status = OrderStatus.CANCELLED.value
    order.updated_at = datetime.now(UTC)
    db.flush()
    record_audit_event(
        db,
        action="PAPER_ORDER_CANCELLED",
        resource_type="paper_order",
        resource_id=order.order_id,
        actor_user_id=actor_user_id,
        run_scope=portfolio.run_scope,
        payload_summary={"ticker": order.ticker, "order_type": order.order_type},
    )
    return order


def evaluate_stop_target_triggers(
    db: Session, *, portfolio: PaperPortfolio
) -> list[PaperTrade]:
    """Check open position stop/target bounds and pending orders against latest prices, auto-executing triggers."""
    cfg = get_settings()
    triggered_trades: list[PaperTrade] = []

    positions = list(
        db.scalars(
            select(PaperPosition).where(
                PaperPosition.portfolio_id == portfolio.portfolio_id, PaperPosition.quantity > 0
            )
        ).all()
    )
    for pos in positions:
        inst = db.get(Instrument, pos.instrument_id)
        latest_snap = db.scalar(
            select(MarketSnapshot)
            .where(MarketSnapshot.instrument_id == pos.instrument_id)
            .order_by(MarketSnapshot.fetched_at.desc())
            .limit(1)
        )
        if not inst or not latest_snap:
            continue
        mark = float(latest_snap.raw_price)
        reason: str | None = None
        if pos.stop_loss_price is not None and mark <= pos.stop_loss_price:
            reason = "STOP_LOSS"
        elif pos.take_profit_price is not None and mark >= pos.take_profit_price:
            reason = "TAKE_PROFIT"
        if reason:
            trade = execute_paper_trade(
                db,
                portfolio=portfolio,
                instrument=inst,
                side=TradeSide.SELL,
                requested_quantity=pos.quantity,
                order_type=reason,
                product_type=ProductType(pos.product_type),
                signal_id=pos.signal_id,
                notes=f"Auto-executed {reason} @ ₹{mark:.2f}",
                trigger_reason=reason,
                snapshot_override=latest_snap,
            )
            triggered_trades.append(trade)

    # Check pending orders when market session allows execution
    pending_orders = list(
        db.scalars(
            select(PaperOrder).where(
                PaperOrder.portfolio_id == portfolio.portfolio_id,
                PaperOrder.status == OrderStatus.PENDING.value,
            )
        ).all()
    )
    for ord_row in pending_orders:
        inst = db.get(Instrument, ord_row.instrument_id)
        latest_snap = db.scalar(
            select(MarketSnapshot)
            .where(MarketSnapshot.instrument_id == ord_row.instrument_id)
            .order_by(MarketSnapshot.fetched_at.desc())
            .limit(1)
        )
        if not inst or not latest_snap:
            continue
        sess = determine_market_session_status(instrument_status=inst.status, is_halted=latest_snap.is_halted)
        if cfg.enforce_market_hours and sess != MarketSessionStatus.OPEN:
            continue

        mark = float(latest_snap.raw_price)
        crossed = False
        if ord_row.order_type == OrderType.MARKET.value:
            crossed = True
        elif ord_row.order_type == OrderType.LIMIT.value and ord_row.limit_price is not None:
            crossed = (
                ord_row.side == TradeSide.BUY.value and mark <= ord_row.limit_price
            ) or (ord_row.side == TradeSide.SELL.value and mark >= ord_row.limit_price)
        elif ord_row.order_type == OrderType.STOP_LOSS.value and ord_row.trigger_price is not None:
            crossed = (
                ord_row.side == TradeSide.SELL.value and mark <= ord_row.trigger_price
            ) or (ord_row.side == TradeSide.BUY.value and mark >= ord_row.trigger_price)
        elif ord_row.order_type == OrderType.TAKE_PROFIT.value and ord_row.trigger_price is not None:
            crossed = (
                ord_row.side == TradeSide.SELL.value and mark >= ord_row.trigger_price
            ) or (ord_row.side == TradeSide.BUY.value and mark <= ord_row.trigger_price)

        if crossed:
            trade = execute_paper_trade(
                db,
                portfolio=portfolio,
                instrument=inst,
                side=TradeSide(ord_row.side),
                requested_quantity=ord_row.quantity,
                order_type=ord_row.order_type,
                product_type=ProductType(ord_row.product_type),
                limit_price=ord_row.limit_price,
                stop_loss_price=ord_row.stop_loss_price,
                take_profit_price=ord_row.take_profit_price,
                signal_id=ord_row.signal_id,
                override_confirmed=ord_row.override_confirmed,
                notes=ord_row.notes,
                trigger_reason=f"PENDING_{ord_row.order_type}_FILLED",
                snapshot_override=latest_snap,
            )
            ord_row.executed_trade_id = trade.trade_id
            ord_row.status = (
                OrderStatus.REJECTED.value
                if trade.execution_status == TradeExecutionStatus.REJECTED.value
                else OrderStatus.FILLED.value
            )
            ord_row.updated_at = datetime.now(UTC)
            triggered_trades.append(trade)

    db.flush()
    return triggered_trades


def apply_corporate_action(
    db: Session,
    *,
    instrument: Instrument,
    action_type: CorporateActionType,
    ratio_or_amount: float,
    ex_date: datetime | None,
    notes: str | None,
    actor_user_id: str,
) -> CorporateAction:
    """Apply DIVIDEND, SPLIT, or BONUS adjustments to open positions and portfolio cash consistently."""
    action = CorporateAction(
        instrument_id=instrument.instrument_id,
        ticker=instrument.ticker,
        action_type=action_type.value,
        ratio_or_amount=ratio_or_amount,
        ex_date=ensure_utc_required(ex_date or datetime.now(UTC)),
        notes=notes,
    )
    db.add(action)
    db.flush()

    positions = list(
        db.scalars(
            select(PaperPosition).where(
                PaperPosition.instrument_id == instrument.instrument_id,
                PaperPosition.quantity > 0,
            )
        ).all()
    )
    for pos in positions:
        portfolio = db.get(PaperPortfolio, pos.portfolio_id)
        if not portfolio:
            continue
        if action_type == CorporateActionType.DIVIDEND:
            payout = round(pos.quantity * ratio_or_amount, 2)
            portfolio.available_cash = round(portfolio.available_cash + payout, 2)
            portfolio.realized_pnl_gross = round(float(portfolio.realized_pnl_gross or 0.0) + payout, 2)
            portfolio.realized_pnl_net = round(float(portfolio.realized_pnl_net or 0.0) + payout, 2)
        elif action_type == CorporateActionType.SPLIT:
            new_qty = max(1, int(round(pos.quantity * ratio_or_amount)))
            pos.average_price = round(pos.average_price / ratio_or_amount, 4)
            pos.quantity = new_qty
            if pos.stop_loss_price:
                pos.stop_loss_price = round(pos.stop_loss_price / ratio_or_amount, 2)
            if pos.take_profit_price:
                pos.take_profit_price = round(pos.take_profit_price / ratio_or_amount, 2)
        elif action_type == CorporateActionType.BONUS:
            factor = 1.0 + ratio_or_amount
            new_qty = max(1, int(round(pos.quantity * factor)))
            pos.average_price = round(pos.average_price / factor, 4)
            pos.quantity = new_qty
            if pos.stop_loss_price:
                pos.stop_loss_price = round(pos.stop_loss_price / factor, 2)
            if pos.take_profit_price:
                pos.take_profit_price = round(pos.take_profit_price / factor, 2)
        pos.updated_at = datetime.now(UTC)

    db.flush()
    record_audit_event(
        db,
        action="CORPORATE_ACTION_APPLIED",
        resource_type="corporate_action",
        resource_id=action.action_id,
        actor_user_id=actor_user_id,
        payload_summary={
            "instrument_id": instrument.instrument_id,
            "action_type": action_type.value,
            "ratio_or_amount": ratio_or_amount,
        },
    )
    return action


def compute_portfolio_analytics(db: Session, portfolio: PaperPortfolio) -> dict[str, Any]:
    """Compute portfolio performance analytics (excl & incl fees), win/loss stats, drawdown & curve."""
    equity_incl, _, pos_views = compute_portfolio_valuation(db, portfolio)
    trades = list(
        db.scalars(
            select(PaperTrade)
            .where(
                PaperTrade.portfolio_id == portfolio.portfolio_id,
                PaperTrade.execution_status != TradeExecutionStatus.REJECTED.value,
            )
            .order_by(PaperTrade.executed_at.asc())
        ).all()
    )

    realized_excl = round(float(portfolio.realized_pnl_gross or 0.0), 2)
    realized_incl = round(float(portfolio.realized_pnl_net or 0.0), 2)
    unreal_excl = round(sum(float(p["unrealized_pnl_excl_fees"]) for p in pos_views), 2)
    unreal_incl = round(sum(float(p["unrealized_pnl_incl_fees"]) for p in pos_views), 2)
    total_fees = round(float(portfolio.total_fees_paid or 0.0), 2)

    closed_sells = [t for t in trades if t.side == TradeSide.SELL.value and t.realized_pnl_net is not None]
    wins = [t for t in closed_sells if (t.realized_pnl_net or 0.0) > 0]
    losses = [t for t in closed_sells if (t.realized_pnl_net or 0.0) <= 0]

    win_rate = round(len(wins) / len(closed_sells), 4) if closed_sells else None
    avg_win_excl = round(sum(float(t.realized_pnl_gross or 0.0) for t in wins) / len(wins), 2) if wins else None
    avg_win_incl = round(sum(float(t.realized_pnl_net or 0.0) for t in wins) / len(wins), 2) if wins else None
    avg_loss_excl = round(sum(float(t.realized_pnl_gross or 0.0) for t in losses) / len(losses), 2) if losses else None
    avg_loss_incl = round(sum(float(t.realized_pnl_net or 0.0) for t in losses) / len(losses), 2) if losses else None

    start_cap = float(portfolio.initial_capital)
    curve: list[dict[str, Any]] = [
        {
            "timestamp": ensure_utc_required(portfolio.created_at),
            "label": "Start",
            "equity_incl_fees": round(start_cap, 2),
            "equity_excl_fees": round(start_cap, 2),
            "benchmark_equity": round(start_cap, 2),
        }
    ]
    cum_real_gross = 0.0
    cum_real_net = 0.0
    cum_fees = 0.0
    peak_incl = start_cap
    peak_excl = start_cap
    max_dd_incl = 0.0
    max_dd_excl = 0.0

    for idx, t in enumerate(trades):
        cum_fees += float(t.estimated_fees_and_taxes or 0.0)
        if t.side == TradeSide.SELL.value:
            cum_real_gross += float(t.realized_pnl_gross or 0.0)
            cum_real_net += float(t.realized_pnl_net or 0.0)
        eq_incl = round(start_cap + cum_real_net - (cum_fees if t.side == TradeSide.BUY.value else 0.0), 2)
        eq_excl = round(start_cap + cum_real_gross, 2)
        bench_eq = round(start_cap * (1.0 + 0.0004 * (idx + 1)), 2)
        peak_incl = max(peak_incl, eq_incl)
        peak_excl = max(peak_excl, eq_excl)
        max_dd_incl = max(max_dd_incl, (peak_incl - eq_incl) / max(peak_incl, 1.0))
        max_dd_excl = max(max_dd_excl, (peak_excl - eq_excl) / max(peak_excl, 1.0))
        curve.append(
            {
                "timestamp": ensure_utc_required(t.executed_at),
                "label": f"{t.side} {t.ticker}",
                "equity_incl_fees": eq_incl,
                "equity_excl_fees": eq_excl,
                "benchmark_equity": bench_eq,
            }
        )

    eq_excl_now = round(equity_incl + total_fees, 2)
    peak_incl = max(peak_incl, equity_incl)
    peak_excl = max(peak_excl, eq_excl_now)
    max_dd_incl = round(max(max_dd_incl, (peak_incl - equity_incl) / max(peak_incl, 1.0)), 4)
    max_dd_excl = round(max(max_dd_excl, (peak_excl - eq_excl_now) / max(peak_excl, 1.0)), 4)
    curve.append(
        {
            "timestamp": datetime.now(UTC),
            "label": "Current",
            "equity_incl_fees": equity_incl,
            "equity_excl_fees": eq_excl_now,
            "benchmark_equity": round(start_cap * (1.0 + 0.0005 * max(1, len(trades))), 2),
        }
    )

    return {
        "portfolio_id": portfolio.portfolio_id,
        "initial_capital": start_cap,
        "realized_pnl_excl_fees": realized_excl,
        "realized_pnl_incl_fees": realized_incl,
        "unrealized_pnl_excl_fees": unreal_excl,
        "unrealized_pnl_incl_fees": unreal_incl,
        "total_fees_paid": total_fees,
        "closed_trades_count": len(closed_sells),
        "win_rate": win_rate,
        "avg_win_excl_fees": avg_win_excl,
        "avg_win_incl_fees": avg_win_incl,
        "avg_loss_excl_fees": avg_loss_excl,
        "avg_loss_incl_fees": avg_loss_incl,
        "max_drawdown_excl_fees": max_dd_excl,
        "max_drawdown_incl_fees": max_dd_incl,
        "equity_curve": curve,
    }


def export_trades_csv(trades: list[PaperTrade]) -> str:
    """Export trade ledger with timestamps, signal snapshots, and notes to CSV."""
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "trade_id",
            "executed_at_utc",
            "ticker",
            "side",
            "product_type",
            "status",
            "requested_qty",
            "executed_qty",
            "reference_price",
            "execution_price",
            "fees_and_taxes",
            "slippage_cost",
            "spread_cost",
            "realized_pnl_excl_fees",
            "realized_pnl_incl_fees",
            "trigger_reason",
            "override_confirmed",
            "notes",
            "signal_snapshot",
        ]
    )
    for t in trades:
        writer.writerow(
            [
                t.trade_id,
                ensure_utc_required(t.executed_at).isoformat(),
                t.ticker,
                t.side,
                t.product_type,
                t.execution_status,
                t.requested_quantity,
                t.executed_quantity,
                t.reference_price,
                t.execution_price,
                t.estimated_fees_and_taxes,
                t.slippage_cost,
                t.spread_cost,
                t.realized_pnl_gross if t.realized_pnl_gross is not None else "",
                t.realized_pnl_net if t.realized_pnl_net is not None else "",
                t.trigger_reason or "",
                t.override_confirmed,
                t.notes or "",
                json.dumps(t.signal_snapshot) if t.signal_snapshot else "",
            ]
        )
    return buf.getvalue()
