"""Part 1-5 trading, signals deduplication, orders, corporate actions & reliability schema.

Revision ID: 8b3c12a9e041
Revises: 66000fe30e54
Create Date: 2026-12-10 20:07:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "8b3c12a9e041"
down_revision: str | Sequence[str] | None = "66000fe30e54"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("forecast_runs", sa.Column("gross_expected_return", sa.Float(), nullable=True))
    op.add_column("forecast_runs", sa.Column("net_expected_return", sa.Float(), nullable=True))
    op.add_column(
        "forecast_runs",
        sa.Column("confidence_level", sa.Float(), server_default="0.80", nullable=False),
    )
    op.add_column(
        "forecast_runs",
        sa.Column("confidence_z_score", sa.Float(), server_default="1.28155", nullable=False),
    )
    op.add_column(
        "forecast_runs",
        sa.Column("is_low_confidence", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.add_column(
        "forecast_runs",
        sa.Column("confidence_warnings", sa.JSON(), server_default="[]", nullable=False),
    )

    op.add_column(
        "signal_records",
        sa.Column("forecast_horizon", sa.String(length=16), server_default="30D", nullable=False),
    )
    op.add_column(
        "signal_records",
        sa.Column(
            "return_definition", sa.String(length=24), server_default="TOTAL_RETURN", nullable=False
        ),
    )
    op.add_column("signal_records", sa.Column("dedup_key", sa.String(length=160), nullable=True))
    op.add_column(
        "signal_records",
        sa.Column(
            "stop_loss_method", sa.String(length=32), server_default="VOLATILITY_STOP", nullable=False
        ),
    )
    op.add_column("signal_records", sa.Column("risk_reward_ratio", sa.Float(), nullable=True))
    op.add_column(
        "signal_records",
        sa.Column("blocker_reasons", sa.JSON(), server_default="[]", nullable=False),
    )
    op.add_column(
        "signal_records",
        sa.Column("is_low_confidence", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.add_column(
        "signal_records",
        sa.Column("verified_claim_count", sa.Integer(), server_default="0", nullable=False),
    )
    op.add_column(
        "signal_records",
        sa.Column("checked_forecast_count", sa.Integer(), server_default="0", nullable=False),
    )
    with op.batch_alter_table("signal_records") as batch_op:
        batch_op.create_unique_constraint("uq_signal_records_dedup_key", ["dedup_key"])

    op.add_column(
        "paper_portfolios",
        sa.Column("name", sa.String(length=100), server_default="Default Portfolio", nullable=False),
    )
    op.add_column(
        "paper_portfolios",
        sa.Column("product_type", sa.String(length=16), server_default="DELIVERY", nullable=False),
    )
    op.add_column(
        "paper_portfolios",
        sa.Column("realized_pnl_gross", sa.Float(), server_default="0.0", nullable=False),
    )
    op.add_column(
        "paper_portfolios",
        sa.Column("realized_pnl_net", sa.Float(), server_default="0.0", nullable=False),
    )
    op.add_column(
        "paper_portfolios",
        sa.Column("total_fees_paid", sa.Float(), server_default="0.0", nullable=False),
    )
    op.add_column(
        "paper_portfolios", sa.Column("daily_loss_anchor_equity", sa.Float(), nullable=True)
    )
    op.add_column(
        "paper_portfolios",
        sa.Column("daily_loss_anchor_date", sa.String(length=16), nullable=True),
    )
    op.add_column("paper_portfolios", sa.Column("max_position_pct", sa.Float(), nullable=True))
    op.add_column(
        "paper_portfolios", sa.Column("max_sector_exposure_pct", sa.Float(), nullable=True)
    )
    op.add_column("paper_portfolios", sa.Column("max_positions", sa.Integer(), nullable=True))
    op.add_column(
        "paper_portfolios", sa.Column("daily_loss_limit_pct", sa.Float(), nullable=True)
    )
    op.add_column("paper_portfolios", sa.Column("risk_per_trade_pct", sa.Float(), nullable=True))

    op.add_column(
        "paper_positions",
        sa.Column("cost_basis_with_fees", sa.Float(), server_default="0.0", nullable=False),
    )
    op.add_column("paper_positions", sa.Column("stop_loss_price", sa.Float(), nullable=True))
    op.add_column("paper_positions", sa.Column("take_profit_price", sa.Float(), nullable=True))
    op.add_column(
        "paper_positions",
        sa.Column("product_type", sa.String(length=16), server_default="DELIVERY", nullable=False),
    )
    op.add_column("paper_positions", sa.Column("signal_id", sa.String(length=48), nullable=True))
    op.add_column("paper_positions", sa.Column("forecast_id", sa.String(length=48), nullable=True))
    op.add_column(
        "paper_positions", sa.Column("opened_at", sa.DateTime(timezone=True), nullable=True)
    )

    op.add_column(
        "paper_trades",
        sa.Column("product_type", sa.String(length=16), server_default="DELIVERY", nullable=False),
    )
    op.add_column(
        "paper_trades", sa.Column("idempotency_key", sa.String(length=128), nullable=True)
    )
    op.add_column("paper_trades", sa.Column("realized_pnl_gross", sa.Float(), nullable=True))
    op.add_column("paper_trades", sa.Column("realized_pnl_net", sa.Float(), nullable=True))
    op.add_column("paper_trades", sa.Column("notes", sa.Text(), nullable=True))
    op.add_column("paper_trades", sa.Column("signal_snapshot", sa.JSON(), nullable=True))
    op.add_column("paper_trades", sa.Column("trigger_reason", sa.String(length=64), nullable=True))
    op.add_column(
        "paper_trades",
        sa.Column("override_confirmed", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.create_index("ix_paper_trades_idempotency_key", "paper_trades", ["idempotency_key"])

    op.create_table(
        "paper_orders",
        sa.Column("order_id", sa.String(length=48), nullable=False),
        sa.Column("portfolio_id", sa.String(length=48), nullable=False),
        sa.Column("instrument_id", sa.String(length=40), nullable=False),
        sa.Column("ticker", sa.String(length=32), nullable=False),
        sa.Column("side", sa.String(length=8), nullable=False),
        sa.Column("order_type", sa.String(length=24), nullable=False),
        sa.Column("product_type", sa.String(length=16), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("limit_price", sa.Float(), nullable=True),
        sa.Column("trigger_price", sa.Float(), nullable=True),
        sa.Column("stop_loss_price", sa.Float(), nullable=True),
        sa.Column("take_profit_price", sa.Float(), nullable=True),
        sa.Column("status", sa.String(length=24), nullable=False),
        sa.Column("queued_reason", sa.Text(), nullable=True),
        sa.Column("signal_id", sa.String(length=48), nullable=True),
        sa.Column("idempotency_key", sa.String(length=128), nullable=True),
        sa.Column("override_confirmed", sa.Boolean(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("executed_trade_id", sa.String(length=48), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["instrument_id"], ["instruments.instrument_id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["portfolio_id"], ["paper_portfolios.portfolio_id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("order_id"),
    )
    op.create_index("ix_paper_orders_portfolio_id", "paper_orders", ["portfolio_id"])
    op.create_index("ix_paper_orders_status", "paper_orders", ["status"])

    op.create_table(
        "corporate_actions",
        sa.Column("action_id", sa.String(length=48), nullable=False),
        sa.Column("instrument_id", sa.String(length=40), nullable=False),
        sa.Column("ticker", sa.String(length=32), nullable=False),
        sa.Column("action_type", sa.String(length=24), nullable=False),
        sa.Column("ratio_or_amount", sa.Float(), nullable=False),
        sa.Column("ex_date", sa.DateTime(timezone=True), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("applied_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["instrument_id"], ["instruments.instrument_id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("action_id"),
    )
    op.create_index("ix_corporate_actions_instrument_id", "corporate_actions", ["instrument_id"])

    with op.batch_alter_table("forecast_outcomes") as batch_op:
        batch_op.alter_column("forecast_id", existing_type=sa.String(length=48), nullable=True)
        batch_op.add_column(sa.Column("paper_trade_id", sa.String(length=48), nullable=True))
        batch_op.add_column(sa.Column("instrument_id", sa.String(length=48), nullable=True))
        batch_op.add_column(sa.Column("ticker", sa.String(length=32), nullable=True))
        batch_op.add_column(
            sa.Column("source_type", sa.String(length=24), server_default="MANUAL", nullable=False)
        )
        batch_op.add_column(sa.Column("starting_price", sa.Float(), nullable=True))
        batch_op.add_column(sa.Column("predicted_return", sa.Float(), nullable=True))
        batch_op.create_unique_constraint("uq_forecast_outcomes_paper_trade_id", ["paper_trade_id"])

    op.add_column(
        "model_reliability_snapshots",
        sa.Column("is_warming_up", sa.Boolean(), server_default=sa.true(), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("model_reliability_snapshots", "is_warming_up")
    op.drop_table("corporate_actions")
    op.drop_table("paper_orders")
