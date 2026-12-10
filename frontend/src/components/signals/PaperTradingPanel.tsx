import { useEffect, useState, type FormEvent } from "react";
import { Wallet } from "lucide-react";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
import type {
  PaperPortfolioOut,
  PaperTradeOut,
  SignalOut,
  TradeSide,
  UserPublic,
} from "../../types/api";
import { formatInr, formatPct } from "../../utils/format";
import { LoadingPanel } from "../EmptyErrorState";

interface PaperTradingPanelProps {
  user: UserPublic | null;
  selectedSignal: SignalOut;
  portfolios: PaperPortfolioOut[];
  selectedPortfolioId: string;
  trades: PaperTradeOut[];
  onSelectPortfolio: (portfolioId: string) => void;
  onTradeSubmitted: () => Promise<void>;
  onOpenAuth: () => void;
}

/**
 * Manual educational paper-trading panel. Never auto-creates positions from signals.
 */
export function PaperTradingPanel({
  user,
  selectedSignal,
  portfolios,
  selectedPortfolioId,
  trades,
  onSelectPortfolio,
  onTradeSubmitted,
  onOpenAuth,
}: PaperTradingPanelProps) {
  const [tradeSide, setTradeSide] = useState<TradeSide>("BUY");
  const [tradeQty, setTradeQty] = useState<string>("10");
  const [orderType, setOrderType] = useState<"MARKET" | "LIMIT">("MARKET");
  const [limitPrice, setLimitPrice] = useState<string>("");
  const [submittingTrade, setSubmittingTrade] = useState(false);
  const [tradeMessage, setTradeMessage] = useState<{
    kind: "info" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    setTradeQty(String(Math.max(1, selectedSignal.estimated_quantity)));
  }, [selectedSignal.signal_id, selectedSignal.estimated_quantity]);

  const activePortfolio =
    portfolios.find((p) => p.portfolio_id === selectedPortfolioId) ?? portfolios[0] ?? null;

  const scopeMismatch = Boolean(
    activePortfolio && activePortfolio.run_scope !== selectedSignal.run_scope,
  );
  const blockedSignalState =
    selectedSignal.state === "EXPIRED" ||
    selectedSignal.state === "CLOSED" ||
    selectedSignal.state === "WAIT";

  async function handleSubmitPaperTrade(e: FormEvent) {
    e.preventDefault();
    if (!activePortfolio) return;
    setTradeMessage(null);
    const trimmedQty = tradeQty.trim();
    if (!/^\d+$/.test(trimmedQty)) {
      setTradeMessage({ kind: "error", text: "Enter a whole positive share quantity." });
      return;
    }
    const qty = Number(trimmedQty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 1_000_000) {
      setTradeMessage({
        kind: "error",
        text: "Quantity must be an integer between 1 and 1,000,000.",
      });
      return;
    }
    let parsedLimit: number | null = null;
    if (orderType === "LIMIT") {
      const trimmedLimit = limitPrice.trim();
      const limitNum = Number(trimmedLimit);
      if (!trimmedLimit || !Number.isFinite(limitNum) || limitNum <= 0) {
        setTradeMessage({ kind: "error", text: "Enter a valid positive limit price in INR." });
        return;
      }
      parsedLimit = limitNum;
    }
    setSubmittingTrade(true);
    try {
      const trade = await api.submitPaperTrade({
        portfolio_id: activePortfolio.portfolio_id,
        instrument_id: selectedSignal.instrument_id,
        side: tradeSide,
        quantity: qty,
        order_type: orderType,
        limit_price: parsedLimit,
        signal_id: selectedSignal.signal_id,
      });
      setTradeMessage({
        kind: trade.execution_status === "REJECTED" ? "error" : "info",
        text:
          trade.execution_status === "REJECTED"
            ? `Rejected: ${trade.rejection_reason ?? "Risk limit exceeded."}`
            : `${trade.execution_status}: ${trade.side} ${trade.executed_quantity}/${trade.requested_quantity} ${trade.ticker} @ ${formatInr(trade.execution_price)} (Fees: ${formatInr(trade.estimated_fees_and_taxes)})`,
      });
      await onTradeSubmitted();
    } catch (err) {
      setTradeMessage({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Paper trade failed.",
      });
    } finally {
      setSubmittingTrade(false);
    }
  }

  return (
    <div className="panel stack-md">
      <div className="split-row">
        <div className="row-wrap">
          <Wallet size={16} aria-hidden="true" />
          <h4 className="card-title">Paper Trading Simulator</h4>
        </div>
        <span className="badge badge-neutral">Virtual INR Only</span>
      </div>

      {!user ? (
        <div className="stack-sm">
          <p className="small muted" style={{ margin: 0 }}>
            Sign in to simulate virtual trades with Indian delivery fees, slippage, and liquidity
            caps.
          </p>
          <div>
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAuth}>
              Sign In for Paper Trading
            </button>
          </div>
        </div>
      ) : activePortfolio ? (
        <div className="stack-md">
          <div className="metrics-grid">
            <div className="metric-tile">
              <div className="metric-label">Cash</div>
              <div className="metric-value mono">{formatInr(activePortfolio.available_cash)}</div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">Equity</div>
              <div className="metric-value mono">{formatInr(activePortfolio.total_equity)}</div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">Drawdown</div>
              <div className="metric-value mono">
                {formatPct(activePortfolio.drawdown_pct, 2)}
              </div>
            </div>
          </div>

          {portfolios.length > 1 ? (
            <div className="field">
              <label htmlFor="paper-portfolio-select">Portfolio</label>
              <select
                id="paper-portfolio-select"
                className="select"
                value={activePortfolio.portfolio_id}
                onChange={(e) => onSelectPortfolio(e.target.value)}
              >
                {portfolios.map((p) => (
                  <option key={p.portfolio_id} value={p.portfolio_id}>
                    {p.run_scope} · {formatInr(p.total_equity)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {tradeMessage ? (
            <div
              className={`banner small ${tradeMessage.kind === "error" ? "banner-danger" : "banner-info"}`}
              role="status"
            >
              {tradeMessage.text}
            </div>
          ) : null}

          {scopeMismatch ? (
            <div className="banner banner-warning small" role="status">
              Select the matching {selectedSignal.run_scope} portfolio to simulate against this
              signal.
            </div>
          ) : null}

          {blockedSignalState ? (
            <div className="banner banner-warning small" role="status">
              Signal is in {selectedSignal.state} state — paper orders linked to this signal are
              blocked until refreshed.
            </div>
          ) : null}

          <form className="inline-form" noValidate onSubmit={handleSubmitPaperTrade}>
            <div className="field" style={{ minWidth: 85 }}>
              <label htmlFor="trade-side">Side</label>
              <select
                id="trade-side"
                className="select"
                value={tradeSide}
                onChange={(e) => setTradeSide(e.target.value as TradeSide)}
              >
                <option value="BUY">BUY</option>
                <option value="SELL">SELL</option>
              </select>
            </div>
            <div className="field" style={{ minWidth: 90 }}>
              <label htmlFor="trade-qty">Qty</label>
              <input
                id="trade-qty"
                className="input mono"
                type="number"
                min={1}
                max={1000000}
                required
                value={tradeQty}
                onChange={(e) => setTradeQty(e.target.value)}
              />
            </div>
            <div className="field" style={{ minWidth: 105 }}>
              <label htmlFor="trade-order-type">Order</label>
              <select
                id="trade-order-type"
                className="select"
                value={orderType}
                onChange={(e) => setOrderType(e.target.value as "MARKET" | "LIMIT")}
              >
                <option value="MARKET">MARKET</option>
                <option value="LIMIT">LIMIT</option>
              </select>
            </div>
            {orderType === "LIMIT" ? (
              <div className="field" style={{ minWidth: 110 }}>
                <label htmlFor="trade-limit">Limit (₹)</label>
                <input
                  id="trade-limit"
                  className="input mono"
                  type="number"
                  step="0.05"
                  min="0.05"
                  required
                  value={limitPrice}
                  onChange={(e) => setLimitPrice(e.target.value)}
                />
              </div>
            ) : null}
            <button
              type="submit"
              className="btn btn-primary"
              disabled={submittingTrade || scopeMismatch || blockedSignalState}
            >
              {submittingTrade ? "Sending..." : `Simulate ${tradeSide}`}
            </button>
          </form>

          {(activePortfolio.positions.length > 0 || trades.length > 0) ? (
            <details className="accordion">
              <summary>
                <span>
                  Positions ({activePortfolio.positions.length}) &amp; Trade History (
                  {trades.length})
                </span>
                <span className="small muted">Expand</span>
              </summary>
              <div className="accordion-body stack-md">
                {activePortfolio.positions.length > 0 ? (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Stock</th>
                          <th>Qty</th>
                          <th>Avg</th>
                          <th>Value</th>
                          <th>P&amp;L</th>
                        </tr>
                      </thead>
                      <tbody className="mono small">
                        {activePortfolio.positions.map((pos) => (
                          <tr key={pos.instrument_id}>
                            <td>{pos.ticker}</td>
                            <td>{pos.quantity}</td>
                            <td>{formatInr(pos.average_price)}</td>
                            <td>{formatInr(pos.market_value)}</td>
                            <td
                              className={
                                pos.unrealized_pnl >= 0 ? "text-positive" : "text-negative"
                              }
                            >
                              {formatInr(pos.unrealized_pnl)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                {trades.length > 0 ? (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Stock</th>
                          <th>Side</th>
                          <th>Status</th>
                          <th>Qty</th>
                          <th>Price</th>
                          <th>Fees</th>
                        </tr>
                      </thead>
                      <tbody className="mono small">
                        {trades.slice(0, 8).map((t) => (
                          <tr key={t.trade_id}>
                            <td>{t.ticker}</td>
                            <td>{t.side}</td>
                            <td>{t.execution_status}</td>
                            <td>
                              {t.executed_quantity}/{t.requested_quantity}
                            </td>
                            <td>{formatInr(t.execution_price)}</td>
                            <td>{formatInr(t.estimated_fees_and_taxes)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            </details>
          ) : null}
        </div>
      ) : (
        <LoadingPanel label="Loading portfolio..." />
      )}
    </div>
  );
}
