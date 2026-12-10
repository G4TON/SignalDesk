import { useEffect, useState, type FormEvent } from "react";
import { Wallet } from "lucide-react";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
import { useLanguage } from "../../context/LanguageContext";
import { useVoice } from "../../context/VoiceContext";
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
 * Manual educational paper-trading panel enforcing server risk/tax/liquidity checks
 * and localized voice/screen-reader feedback.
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
  const { language, t } = useLanguage();
  const { autoVoiceEnabled, speak } = useVoice();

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

  function notifyTrade(kind: "info" | "error", text: string) {
    setTradeMessage({ kind, text });
    if (autoVoiceEnabled) {
      speak(text, {
        id: "paper-trade",
        language,
        priority: kind === "error" ? "assertive" : "polite",
      });
    }
  }

  async function handleSubmitPaperTrade(e: FormEvent) {
    e.preventDefault();
    if (!activePortfolio) return;
    setTradeMessage(null);
    const trimmedQty = tradeQty.trim();
    if (!/^\d+$/.test(trimmedQty)) {
      notifyTrade("error", t.paperTrading.errWholeQty);
      return;
    }
    const qty = Number(trimmedQty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 1_000_000) {
      notifyTrade("error", t.paperTrading.errQtyRange);
      return;
    }
    let parsedLimit: number | null = null;
    if (orderType === "LIMIT") {
      const trimmedLimit = limitPrice.trim();
      const limitNum = Number(trimmedLimit);
      if (!trimmedLimit || !Number.isFinite(limitNum) || limitNum <= 0) {
        notifyTrade("error", t.paperTrading.errPositiveLimit);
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
      if (trade.execution_status === "REJECTED") {
        notifyTrade(
          "error",
          `${t.paperTrading.rejectedPrefix} ${trade.rejection_reason ?? t.paperTrading.errFailed}`,
        );
      } else {
        notifyTrade(
          "info",
          `${trade.execution_status}: ${trade.side} ${trade.executed_quantity}/${trade.requested_quantity} ${trade.ticker} @ ${formatInr(trade.execution_price)} (${t.paperTrading.colFees}: ${formatInr(trade.estimated_fees_and_taxes)})`,
        );
      }
      await onTradeSubmitted();
    } catch (err) {
      notifyTrade("error", err instanceof ApiError ? err.message : t.paperTrading.errFailed);
    } finally {
      setSubmittingTrade(false);
    }
  }

  return (
    <div className="panel stack-md">
      <div className="split-row">
        <div className="row-wrap">
          <Wallet size={16} aria-hidden="true" />
          <h4 className="card-title">{t.paperTrading.title}</h4>
        </div>
        {activePortfolio ? (
          <span className="badge badge-neutral mono">{activePortfolio.run_scope}</span>
        ) : null}
      </div>

      {!user ? (
        <div className="stack-sm">
          <p className="small muted" style={{ margin: 0 }}>
            {t.paperTrading.signInHint}
          </p>
          <div>
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAuth}>
              {t.paperTrading.signInBtn}
            </button>
          </div>
        </div>
      ) : activePortfolio ? (
        <div className="stack-md">
          <div className="metrics-grid">
            <div className="metric-tile">
              <div className="metric-label">{t.paperTrading.cash}</div>
              <div className="metric-value mono">{formatInr(activePortfolio.available_cash)}</div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">{t.paperTrading.equity}</div>
              <div className="metric-value mono">{formatInr(activePortfolio.total_equity)}</div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">{t.paperTrading.drawdown}</div>
              <div className="metric-value mono">
                {formatPct(activePortfolio.drawdown_pct, 2)}
              </div>
            </div>
          </div>

          {portfolios.length > 1 ? (
            <div className="field">
              <label htmlFor="paper-portfolio-select">{t.paperTrading.portfolio}</label>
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
              {t.paperTrading.scopeMismatchPrefix} {selectedSignal.run_scope}{" "}
              {t.paperTrading.scopeMismatchSuffix}
            </div>
          ) : null}

          {blockedSignalState ? (
            <div className="banner banner-warning small" role="status">
              {t.paperTrading.blockedPrefix}{" "}
              {t.badges.signalStates[selectedSignal.state] ?? selectedSignal.state}{" "}
              {t.paperTrading.blockedSuffix}
            </div>
          ) : null}

          <form className="inline-form" noValidate onSubmit={handleSubmitPaperTrade}>
            <div className="field" style={{ minWidth: 85 }}>
              <label htmlFor="trade-side">{t.paperTrading.side}</label>
              <select
                id="trade-side"
                className="select"
                value={tradeSide}
                onChange={(e) => setTradeSide(e.target.value as TradeSide)}
              >
                <option value="BUY">{t.paperTrading.buy}</option>
                <option value="SELL">{t.paperTrading.sell}</option>
              </select>
            </div>
            <div className="field" style={{ minWidth: 90 }}>
              <label htmlFor="trade-qty">{t.paperTrading.qty}</label>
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
              <label htmlFor="trade-order-type">{t.paperTrading.order}</label>
              <select
                id="trade-order-type"
                className="select"
                value={orderType}
                onChange={(e) => setOrderType(e.target.value as "MARKET" | "LIMIT")}
              >
                <option value="MARKET">{t.options.orderTypes.MARKET}</option>
                <option value="LIMIT">{t.options.orderTypes.LIMIT}</option>
              </select>
            </div>
            {orderType === "LIMIT" ? (
              <div className="field" style={{ minWidth: 110 }}>
                <label htmlFor="trade-limit">{t.paperTrading.limitInr}</label>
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
              {submittingTrade
                ? t.paperTrading.sending
                : tradeSide === "BUY"
                  ? t.paperTrading.simulateBuy
                  : t.paperTrading.simulateSell}
            </button>
          </form>

          {activePortfolio.positions.length > 0 || trades.length > 0 ? (
            <details className="accordion">
              <summary>
                <span>
                  {t.paperTrading.positionsLabel} ({activePortfolio.positions.length}) &amp;{" "}
                  {t.paperTrading.tradeHistoryLabel} ({trades.length})
                </span>
                <span className="small muted">{t.common.expand}</span>
              </summary>
              <div className="accordion-body stack-md">
                {activePortfolio.positions.length > 0 ? (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>{t.paperTrading.colStock}</th>
                          <th className="num-col">{t.paperTrading.colQty}</th>
                          <th className="num-col">{t.paperTrading.colAvg}</th>
                          <th className="num-col">{t.paperTrading.colValue}</th>
                          <th className="num-col">{t.paperTrading.colPnl}</th>
                        </tr>
                      </thead>
                      <tbody className="mono small">
                        {activePortfolio.positions.map((pos) => (
                          <tr key={pos.instrument_id}>
                            <td>{pos.ticker}</td>
                            <td className="num-col">{pos.quantity}</td>
                            <td className="num-col">{formatInr(pos.average_price)}</td>
                            <td className="num-col">{formatInr(pos.market_value)}</td>
                            <td
                              className={`num-col ${
                                pos.unrealized_pnl >= 0 ? "text-positive" : "text-negative"
                              }`}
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
                          <th>{t.paperTrading.colStock}</th>
                          <th>{t.paperTrading.colSide}</th>
                          <th>{t.paperTrading.colStatus}</th>
                          <th className="num-col">{t.paperTrading.colQty}</th>
                          <th className="num-col">{t.paperTrading.colPrice}</th>
                          <th className="num-col">{t.paperTrading.colFees}</th>
                        </tr>
                      </thead>
                      <tbody className="mono small">
                        {trades.slice(0, 8).map((tr) => (
                          <tr key={tr.trade_id}>
                            <td>{tr.ticker}</td>
                            <td>{tr.side}</td>
                            <td>{tr.execution_status}</td>
                            <td className="num-col">
                              {tr.executed_quantity}/{tr.requested_quantity}
                            </td>
                            <td className="num-col">{formatInr(tr.execution_price)}</td>
                            <td className="num-col">{formatInr(tr.estimated_fees_and_taxes)}</td>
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
        <LoadingPanel label={t.paperTrading.loadingPortfolio} />
      )}
    </div>
  );
}
