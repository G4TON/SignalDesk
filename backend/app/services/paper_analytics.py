"""Portfolio performance analytics, corporate action adjustments, and formula-safe CSV export."""

import csv
import io
import json
from collections import defaultdict
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.time_utils import ensure_utc_required
from app.db.models import (
    CorporateAction,
    Instrument,
    MarketSnapshot,
    PaperPortfolio,
    PaperPosition,
    PaperTrade,
)
from app.schemas.enums import CorporateActionType, TradeExecutionStatus, TradeSide
from app.services.audit import record_audit_event
from app.services.paper_trading import compute_portfolio_valuation


def _safe_csv_cell(value: Any) -> Any:
    """Neutralize leading formula characters (=, +, -, @, tab, CR) to prevent spreadsheet CSV injection."""
    if not isinstance(value, str) or not value:
        return value
    if value[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{value}"
    return value


def _load_snapshot_series_map(db: Session, instrument_ids: list[str]) -> dict[str, list[MarketSnapshot]]:
    """Batch-load ordered snapshots for all traded instruments in a single query."""
    unique_ids = sorted(set(instrument_ids))
    if not unique_ids:
        return {}
    rows = db.scalars(
        select(MarketSnapshot)
        .where(MarketSnapshot.instrument_id.in_(unique_ids))
        .order_by(MarketSnapshot.fetched_at.asc())
    ).all()
    series_map: dict[str, list[MarketSnapshot]] = defaultdict(list)
    for row in rows:
        series_map[row.instrument_id].append(row)
    return series_map


def _estimate_benchmark_equity_from_map(
    series_map: dict[str, list[MarketSnapshot]],
    *,
    start_cap: float,
    as_of: datetime,
) -> float:
    """Estimate benchmark-adjusted equity from pre-loaded market snapshots without extra DB queries."""
    if not series_map:
        return round(start_cap, 2)
    as_of_utc = ensure_utc_required(as_of)
    ratios: list[float] = []
    for snaps in series_map.values():
        if len(snaps) < 2 or snaps[0].raw_price <= 0:
            continue
        nearest = snaps[0]
        for s in snaps:
            if ensure_utc_required(s.fetched_at) <= as_of_utc:
                nearest = s
        ratios.append(float(nearest.raw_price) / float(snaps[0].raw_price))
    if not ratios:
        return round(start_cap, 2)
    avg_move = (sum(ratios) / len(ratios)) - 1.0
    return round(start_cap * (1.0 + avg_move * 0.5), 2)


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
    """Apply DIVIDEND, SPLIT, or BONUS strictly to positions inside the caller's own portfolios."""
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
            select(PaperPosition)
            .join(PaperPortfolio, PaperPortfolio.portfolio_id == PaperPosition.portfolio_id)
            .where(
                PaperPortfolio.user_id == actor_user_id,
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
        else:
            factor = ratio_or_amount if action_type == CorporateActionType.SPLIT else 1.0 + ratio_or_amount
            pos.quantity = max(1, int(round(pos.quantity * factor)))
            pos.average_price = round(pos.average_price / factor, 4)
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
            "affected_positions": len(positions),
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

    def _avg(rows: list[PaperTrade], net: bool) -> float | None:
        if not rows:
            return None
        vals = [float((r.realized_pnl_net if net else r.realized_pnl_gross) or 0.0) for r in rows]
        return round(sum(vals) / len(vals), 2)

    start_cap = float(portfolio.initial_capital)
    series_map = _load_snapshot_series_map(db, [t.instrument_id for t in trades])
    curve: list[dict[str, Any]] = [
        {
            "timestamp": ensure_utc_required(portfolio.created_at),
            "label": "Start",
            "equity_incl_fees": round(start_cap, 2),
            "equity_excl_fees": round(start_cap, 2),
            "benchmark_equity": round(start_cap, 2),
        }
    ]
    cum_real_gross, cum_fees = 0.0, 0.0
    peak_incl, peak_excl = start_cap, start_cap
    max_dd_incl, max_dd_excl = 0.0, 0.0

    for t in trades:
        cum_fees += float(t.estimated_fees_and_taxes or 0.0)
        if t.side == TradeSide.SELL.value:
            cum_real_gross += float(t.realized_pnl_gross or 0.0)
        # Reconciles across open & closed trades: cash+book equity incl fees minus cumulative charges
        eq_incl = round(start_cap + cum_real_gross - cum_fees, 2)
        eq_excl = round(start_cap + cum_real_gross, 2)
        bench_eq = _estimate_benchmark_equity_from_map(
            series_map, start_cap=start_cap, as_of=ensure_utc_required(t.executed_at)
        )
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
    curve.append(
        {
            "timestamp": datetime.now(UTC),
            "label": "Current",
            "equity_incl_fees": equity_incl,
            "equity_excl_fees": eq_excl_now,
            "benchmark_equity": _estimate_benchmark_equity_from_map(
                series_map, start_cap=start_cap, as_of=datetime.now(UTC)
            ),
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
        "win_rate": round(len(wins) / len(closed_sells), 4) if closed_sells else None,
        "avg_win_excl_fees": _avg(wins, False),
        "avg_win_incl_fees": _avg(wins, True),
        "avg_loss_excl_fees": _avg(losses, False),
        "avg_loss_incl_fees": _avg(losses, True),
        "max_drawdown_excl_fees": round(
            max(max_dd_excl, (peak_excl - eq_excl_now) / max(peak_excl, 1.0)), 4
        ),
        "max_drawdown_incl_fees": round(
            max(max_dd_incl, (peak_incl - equity_incl) / max(peak_incl, 1.0)), 4
        ),
        "equity_curve": curve,
    }


def export_trades_csv(trades: list[PaperTrade]) -> str:
    """Export trade ledger with timestamps, signal snapshots, and formula-escaped notes to CSV."""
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
                _safe_csv_cell(t.ticker),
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
                _safe_csv_cell(t.trigger_reason or ""),
                t.override_confirmed,
                _safe_csv_cell(t.notes or ""),
                _safe_csv_cell(json.dumps(t.signal_snapshot)) if t.signal_snapshot else "",
            ]
        )
    return buf.getvalue()
