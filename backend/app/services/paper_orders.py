"""Order book management, NSE calendar queuing/blocking, and stop/target trigger execution."""

import hashlib
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.models import (
    IdempotencyRecord,
    Instrument,
    PaperOrder,
    PaperPortfolio,
    PaperPosition,
    PaperTrade,
)
from app.schemas.enums import (
    MarketSessionStatus,
    OrderStatus,
    OrderType,
    ProductType,
    TradeExecutionStatus,
    TradeSide,
)
from app.services.audit import record_audit_event
from app.services.market_data import (
    capture_market_snapshot,
    determine_market_session_status,
    next_nse_open_utc,
)
from app.services.paper_trading import (
    _latest_snapshots_map,
    _record_rejected_trade,
    execute_paper_trade,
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


def _create_pending_order(
    db: Session,
    *,
    portfolio: PaperPortfolio,
    instrument: Instrument,
    side: TradeSide,
    order_type: OrderType,
    product_type: ProductType,
    quantity: int,
    limit_price: float | None,
    trigger_price: float | None,
    stop_loss_price: float | None,
    take_profit_price: float | None,
    queued_reason: str,
    signal_id: str | None,
    idempotency_key: str | None,
    override_confirmed: bool,
    notes: str | None,
    status_tag: str,
) -> PaperOrder:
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
        queued_reason=queued_reason,
        signal_id=signal_id,
        idempotency_key=idempotency_key,
        override_confirmed=override_confirmed,
        notes=notes,
    )
    db.add(order)
    db.flush()
    _save_order_idempotency(db, portfolio.user_id, idempotency_key, status_tag, None, order.order_id)
    return order


def _resting_order_reason(
    side: TradeSide,
    order_type: OrderType,
    ref_price: float,
    limit_price: float | None,
    trigger_price: float | None,
) -> str | None:
    """Return queue reason if order should rest on the book rather than filling immediately."""
    if order_type == OrderType.LIMIT and limit_price is not None:
        if (side == TradeSide.BUY and limit_price < ref_price) or (
            side == TradeSide.SELL and limit_price > ref_price
        ):
            return f"LIMIT {side.value} waiting for ₹{limit_price:.2f} (current ₹{ref_price:.2f})."
        return None
    if order_type == OrderType.STOP_LOSS:
        if trigger_price is None:
            raise ValueError("STOP_LOSS order requires trigger_price.")
        if (side == TradeSide.SELL and ref_price > trigger_price) or (
            side == TradeSide.BUY and ref_price < trigger_price
        ):
            return f"STOP_LOSS {side.value} armed at trigger ₹{trigger_price:.2f}."
        return None
    if order_type == OrderType.TAKE_PROFIT:
        if trigger_price is None:
            raise ValueError("TAKE_PROFIT order requires trigger_price.")
        if (side == TradeSide.SELL and ref_price < trigger_price) or (
            side == TradeSide.BUY and ref_price > trigger_price
        ):
            return f"TAKE_PROFIT {side.value} armed at target ₹{trigger_price:.2f}."
    return None


def _is_order_triggered(ord_row: PaperOrder, mark: float) -> bool:
    """Check whether a resting order's trigger/limit condition is satisfied at mark price."""
    if ord_row.order_type == OrderType.MARKET.value:
        return True
    if ord_row.order_type == OrderType.LIMIT.value and ord_row.limit_price is not None:
        return (ord_row.side == TradeSide.BUY.value and mark <= ord_row.limit_price) or (
            ord_row.side == TradeSide.SELL.value and mark >= ord_row.limit_price
        )
    if ord_row.order_type == OrderType.STOP_LOSS.value and ord_row.trigger_price is not None:
        return (ord_row.side == TradeSide.SELL.value and mark <= ord_row.trigger_price) or (
            ord_row.side == TradeSide.BUY.value and mark >= ord_row.trigger_price
        )
    if ord_row.order_type == OrderType.TAKE_PROFIT.value and ord_row.trigger_price is not None:
        return (ord_row.side == TradeSide.SELL.value and mark >= ord_row.trigger_price) or (
            ord_row.side == TradeSide.BUY.value and mark <= ord_row.trigger_price
        )
    return False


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
    """Handle MARKET/LIMIT/STOP_LOSS/TAKE_PROFIT orders, NSE calendar hours, brackets & idempotency."""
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
            t_id, o_id = body.get("trade_id"), body.get("order_id")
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
        reason = f"NSE market is {session_status.value}; queued for next open ({next_open.strftime('%Y-%m-%d %H:%M UTC')})."
        order = _create_pending_order(
            db,
            portfolio=portfolio,
            instrument=instrument,
            side=side,
            order_type=order_type,
            product_type=product_type,
            quantity=quantity,
            limit_price=limit_price,
            trigger_price=trigger_price,
            stop_loss_price=stop_loss_price,
            take_profit_price=take_profit_price,
            queued_reason=reason,
            signal_id=signal_id,
            idempotency_key=idempotency_key,
            override_confirmed=override_confirmed,
            notes=notes,
            status_tag="QUEUED",
        )
        return ("QUEUED", None, order, reason)

    rest_reason = _resting_order_reason(side, order_type, ref_price, limit_price, trigger_price)
    if rest_reason is not None:
        order = _create_pending_order(
            db,
            portfolio=portfolio,
            instrument=instrument,
            side=side,
            order_type=order_type,
            product_type=product_type,
            quantity=quantity,
            limit_price=limit_price,
            trigger_price=trigger_price,
            stop_loss_price=stop_loss_price,
            take_profit_price=take_profit_price,
            queued_reason=rest_reason,
            signal_id=signal_id,
            idempotency_key=idempotency_key,
            override_confirmed=override_confirmed,
            notes=notes,
            status_tag="PENDING",
        )
        return ("PENDING", None, order, rest_reason)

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
    _save_order_idempotency(db, portfolio.user_id, idempotency_key, order.status, trade.trade_id, order.order_id)
    return (order.status, trade, order, trade.rejection_reason or f"{order_type.value} order executed.")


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


def evaluate_stop_target_triggers(db: Session, *, portfolio: PaperPortfolio) -> list[PaperTrade]:
    """Auto-execute bracket stop-loss/take-profit exits and trigger-ready pending orders."""
    cfg = get_settings()
    triggered_trades: list[PaperTrade] = []

    positions = list(
        db.scalars(
            select(PaperPosition).where(
                PaperPosition.portfolio_id == portfolio.portfolio_id, PaperPosition.quantity > 0
            )
        ).all()
    )
    pending_orders = list(
        db.scalars(
            select(PaperOrder).where(
                PaperOrder.portfolio_id == portfolio.portfolio_id,
                PaperOrder.status == OrderStatus.PENDING.value,
            )
        ).all()
    )
    all_inst_ids = sorted({p.instrument_id for p in positions} | {o.instrument_id for o in pending_orders})
    snaps_by_inst = _latest_snapshots_map(db, all_inst_ids)
    insts_by_id = (
        {i.instrument_id: i for i in db.scalars(select(Instrument).where(Instrument.instrument_id.in_(all_inst_ids))).all()}
        if all_inst_ids
        else {}
    )

    for pos in positions:
        inst = insts_by_id.get(pos.instrument_id)
        latest_snap = snaps_by_inst.get(pos.instrument_id)
        if not inst or not latest_snap:
            continue
        mark = float(latest_snap.raw_price)
        reason: str | None = None
        if pos.stop_loss_price is not None and mark <= pos.stop_loss_price:
            reason = "STOP_LOSS"
        elif pos.take_profit_price is not None and mark >= pos.take_profit_price:
            reason = "TAKE_PROFIT"
        if reason:
            triggered_trades.append(
                execute_paper_trade(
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
            )

    for ord_row in pending_orders:
        inst = insts_by_id.get(ord_row.instrument_id)
        latest_snap = snaps_by_inst.get(ord_row.instrument_id)
        if not inst or not latest_snap:
            continue
        sess = determine_market_session_status(instrument_status=inst.status, is_halted=latest_snap.is_halted)
        if cfg.enforce_market_hours and sess != MarketSessionStatus.OPEN:
            continue
        if _is_order_triggered(ord_row, float(latest_snap.raw_price)):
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
