import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Download, Wallet } from "lucide-react";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
import { useLanguage } from "../../context/LanguageContext";
import { useVoice } from "../../context/VoiceContext";
import type {
  OrderType,
  PaperOrderOut,
  PaperPortfolioOut,
  PaperTradeOut,
  PortfolioAnalyticsOut,
  ProductType,
  SignalOut,
  TradeSide,
  UserPublic,
} from "../../types/api";
import { formatInr, formatTimestampIst } from "../../utils/format";
import { sanitizeDisplayText } from "../../utils/security";
import { LoadingPanel } from "../EmptyErrorState";
import { PaperAnalyticsPanel } from "./PaperAnalyticsPanel";
import { PaperPortfolioHeader } from "./PaperPortfolioHeader";
import { PaperPositionsTable } from "./PaperPositionsTable";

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

function makeIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Simulated paper-trading workspace panel coordinating order tickets, bracket guards,
 * idempotency protection, open positions, pending orders, trade CSV export, and analytics.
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
  const [orderType, setOrderType] = useState<OrderType>("MARKET");
  const [productType, setProductType] = useState<ProductType>("DELIVERY");
  const [limitPrice, setLimitPrice] = useState<string>("");
  const [triggerPrice, setTriggerPrice] = useState<string>("");
  const [stopLossPrice, setStopLossPrice] = useState<string>("");
  const [takeProfitPrice, setTakeProfitPrice] = useState<string>("");
  const [tradeNotes, setTradeNotes] = useState<string>("");
  const [overrideConfirmed, setOverrideConfirmed] = useState(false);

  const [submittingTrade, setSubmittingTrade] = useState(false);
  const inFlightLockRef = useRef(false);
  const [tradeMessage, setTradeMessage] = useState<{ kind: "info" | "error"; text: string } | null>(
    null,
  );

  const [orders, setOrders] = useState<PaperOrderOut[]>([]);
  const [analytics, setAnalytics] = useState<PortfolioAnalyticsOut | null>(null);

  useEffect(() => {
    setTradeQty(String(Math.max(1, selectedSignal.estimated_quantity)));
  }, [selectedSignal.signal_id, selectedSignal.estimated_quantity]);

  const activePortfolio =
    portfolios.find((p) => p.portfolio_id === selectedPortfolioId) ?? portfolios[0] ?? null;

  useEffect(() => {
    if (activePortfolio) {
      setProductType(activePortfolio.product_type ?? "DELIVERY");
    }
  }, [activePortfolio?.portfolio_id, activePortfolio?.product_type]);

  const loadOrdersAndAnalytics = useCallback(async () => {
    if (!user || !activePortfolio) {
      setOrders([]);
      setAnalytics(null);
      return;
    }
    try {
      const [ordList, pfAnalytics] = await Promise.all([
        api.listOrders(activePortfolio.portfolio_id),
        api.getPortfolioAnalytics(activePortfolio.portfolio_id),
      ]);
      setOrders(ordList);
      setAnalytics(pfAnalytics);
    } catch {
      // Keep core order ticket functional even if auxiliary fetches fail
    }
  }, [user, activePortfolio]);

  useEffect(() => {
    void loadOrdersAndAnalytics();
  }, [loadOrdersAndAnalytics, trades.length]);

  const scopeMismatch = Boolean(
    activePortfolio && activePortfolio.run_scope !== selectedSignal.run_scope,
  );
  const needsGuardrailOverride = tradeSide === "BUY" && selectedSignal.state !== "BUY_CONDITION_MET";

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

  async function refreshAll() {
    await onTradeSubmitted();
    await loadOrdersAndAnalytics();
  }

  async function handleSubmitPaperTrade(e: FormEvent) {
    e.preventDefault();
    if (!activePortfolio || inFlightLockRef.current) return;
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

    const parsedLimit = orderType === "LIMIT" ? Number(limitPrice.trim()) : null;
    if (orderType === "LIMIT" && (!parsedLimit || !Number.isFinite(parsedLimit) || parsedLimit <= 0)) {
      notifyTrade("error", t.paperTrading.errPositiveLimit);
      return;
    }

    const isTriggerOrder = orderType === "STOP_LOSS" || orderType === "TAKE_PROFIT";
    const parsedTrigger = isTriggerOrder ? Number(triggerPrice.trim()) : null;
    if (isTriggerOrder && (!parsedTrigger || !Number.isFinite(parsedTrigger) || parsedTrigger <= 0)) {
      notifyTrade("error", t.paperTrading.errPositiveLimit);
      return;
    }

    if (tradeSide === "SELL") {
      const held = activePortfolio.positions.find(
        (p) => p.instrument_id === selectedSignal.instrument_id,
      );
      if (!held || qty > held.quantity) {
        notifyTrade(
          "error",
          `${t.paperTrading.rejectedPrefix} Cannot sell ${qty} shares (${held ? `${held.quantity} held` : "no position held"}).`,
        );
        return;
      }
    }

    const parseOptPrice = (raw: string) =>
      raw.trim() && Number(raw.trim()) > 0 ? Number(raw.trim()) : null;

    inFlightLockRef.current = true;
    setSubmittingTrade(true);
    const idemKey = makeIdempotencyKey();

    try {
      const resp = await api.submitPaperOrder(
        {
          portfolio_id: activePortfolio.portfolio_id,
          instrument_id: selectedSignal.instrument_id,
          side: tradeSide,
          quantity: qty,
          order_type: orderType,
          product_type: productType,
          limit_price: parsedLimit,
          trigger_price: parsedTrigger,
          stop_loss_price: tradeSide === "BUY" ? parseOptPrice(stopLossPrice) : null,
          take_profit_price: tradeSide === "BUY" ? parseOptPrice(takeProfitPrice) : null,
          signal_id: selectedSignal.signal_id,
          override_confirmed: overrideConfirmed,
          notes: tradeNotes.trim() || null,
          idempotency_key: idemKey,
        },
        idemKey,
      );

      if (resp.status === "REJECTED" || resp.trade?.execution_status === "REJECTED") {
        notifyTrade(
          "error",
          `${t.paperTrading.rejectedPrefix} ${resp.trade?.rejection_reason ?? resp.message}`,
        );
      } else if (resp.trade) {
        const tr = resp.trade;
        notifyTrade(
          "info",
          `${tr.execution_status}: ${tr.side} ${tr.executed_quantity}/${tr.requested_quantity} ${tr.ticker} @ ${formatInr(tr.execution_price)} (Ref ${formatInr(tr.reference_price)}, ${t.paperTrading.colFees}: ${formatInr(tr.estimated_fees_and_taxes)})`,
        );
      } else {
        notifyTrade("info", `${resp.status}: ${resp.message}`);
      }
      await refreshAll();
    } catch (err) {
      notifyTrade("error", err instanceof ApiError ? err.message : t.paperTrading.errFailed);
    } finally {
      inFlightLockRef.current = false;
      setSubmittingTrade(false);
    }
  }

  async function handleClosePosition(instrumentId: string, partialQty?: number) {
    if (!activePortfolio || inFlightLockRef.current) return;
    inFlightLockRef.current = true;
    setSubmittingTrade(true);
    const idemKey = makeIdempotencyKey();
    try {
      const tr = await api.closePosition(
        activePortfolio.portfolio_id,
        instrumentId,
        {
          quantity: partialQty ?? null,
          notes: partialQty ? `Partial sell ${partialQty}` : "Close position",
          idempotency_key: idemKey,
        },
        idemKey,
      );
      if (tr.execution_status === "REJECTED") {
        notifyTrade("error", `${t.paperTrading.rejectedPrefix} ${tr.rejection_reason ?? ""}`);
      } else {
        notifyTrade(
          "info",
          `${tr.execution_status}: Sold ${tr.executed_quantity} ${tr.ticker} @ ${formatInr(tr.execution_price)}`,
        );
      }
      await refreshAll();
    } catch (err) {
      notifyTrade("error", err instanceof ApiError ? err.message : t.paperTrading.errFailed);
    } finally {
      inFlightLockRef.current = false;
      setSubmittingTrade(false);
    }
  }

  async function handleCancelOrder(orderId: string) {
    if (!activePortfolio) return;
    try {
      await api.cancelOrder(activePortfolio.portfolio_id, orderId);
      notifyTrade("info", `Order ${orderId} cancelled.`);
      await refreshAll();
    } catch (err) {
      notifyTrade("error", err instanceof ApiError ? err.message : "Cancel failed.");
    }
  }

  async function handleCheckTriggers() {
    if (!activePortfolio) return;
    try {
      const triggered = await api.evaluateTriggers(activePortfolio.portfolio_id);
      notifyTrade(
        "info",
        triggered.length > 0
          ? `${triggered.length} bracket/pending trigger(s) executed.`
          : "No stops, targets, or pending limit orders crossed right now.",
      );
      await refreshAll();
    } catch (err) {
      notifyTrade("error", err instanceof ApiError ? err.message : "Trigger check failed.");
    }
  }

  async function handleExportCsv() {
    if (!activePortfolio) return;
    try {
      const csvText = await api.exportTradesCsv(activePortfolio.portfolio_id);
      const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `paper_trades_${activePortfolio.portfolio_id}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      notifyTrade("error", err instanceof ApiError ? err.message : "CSV export failed.");
    }
  }

  const pendingOrders = orders.filter((o) => o.status === "PENDING");

  return (
    <div className="panel stack-md">
      <div className="split-row">
        <div className="row-wrap">
          <Wallet size={16} aria-hidden="true" />
          <h4 className="card-title">{t.paperTrading.title}</h4>
        </div>
        {activePortfolio ? (
          <span className="badge badge-neutral mono">
            {sanitizeDisplayText(activePortfolio.name ?? "Portfolio")} · {activePortfolio.run_scope}{" "}
            · {activePortfolio.product_type ?? "DELIVERY"}
          </span>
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
          <PaperPortfolioHeader
            activePortfolio={activePortfolio}
            portfolios={portfolios}
            onSelectPortfolio={onSelectPortfolio}
            onCheckTriggers={handleCheckTriggers}
            onCreatePortfolio={async ({ name, initial_capital, product_type }) => {
              if (!name || !Number.isFinite(initial_capital) || initial_capital < 1000) {
                notifyTrade("error", "Enter portfolio name and valid capital (>= 1000 INR).");
                return false;
              }
              try {
                const created = await api.createPortfolio({ name, initial_capital, product_type });
                await onTradeSubmitted();
                onSelectPortfolio(created.portfolio_id);
                notifyTrade("info", `Created "${created.name}" (${formatInr(created.initial_capital)}).`);
                return true;
              } catch (err) {
                notifyTrade("error", err instanceof ApiError ? err.message : t.paperTrading.errFailed);
                return false;
              }
            }}
            onResetPortfolio={async (starting_capital) => {
              try {
                const updated = await api.resetPortfolio(activePortfolio.portfolio_id, {
                  starting_capital,
                });
                await refreshAll();
                notifyTrade("info", `Portfolio reset to ${formatInr(updated.initial_capital)}.`);
                return true;
              } catch (err) {
                notifyTrade("error", err instanceof ApiError ? err.message : t.paperTrading.errFailed);
                return false;
              }
            }}
          />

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

          {needsGuardrailOverride ? (
            <div className="banner banner-warning small stack-sm" role="status">
              <div>
                {t.paperTrading.blockedPrefix}{" "}
                {t.badges.signalStates[selectedSignal.state] ?? selectedSignal.state}.{" "}
                {t.paperTrading.guardrailNotice}
              </div>
              <label className="row-wrap" style={{ cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={overrideConfirmed}
                  onChange={(e) => setOverrideConfirmed(e.target.checked)}
                />
                <span>{t.paperTrading.overrideLabel}</span>
              </label>
            </div>
          ) : null}

          <form className="stack-sm" noValidate onSubmit={handleSubmitPaperTrade}>
            <div className="inline-form">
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
              <div className="field" style={{ minWidth: 125 }}>
                <label htmlFor="trade-order-type">{t.paperTrading.order}</label>
                <select
                  id="trade-order-type"
                  className="select"
                  value={orderType}
                  onChange={(e) => setOrderType(e.target.value as OrderType)}
                >
                  <option value="MARKET">{t.options.orderTypes.MARKET}</option>
                  <option value="LIMIT">{t.options.orderTypes.LIMIT}</option>
                  <option value="STOP_LOSS">STOP-LOSS</option>
                  <option value="TAKE_PROFIT">TAKE-PROFIT</option>
                </select>
              </div>
              <div className="field" style={{ minWidth: 125 }}>
                <label htmlFor="trade-product-type">{t.paperTrading.productType}</label>
                <select
                  id="trade-product-type"
                  className="select"
                  value={productType}
                  onChange={(e) => setProductType(e.target.value as ProductType)}
                >
                  <option value="DELIVERY">{t.paperTrading.delivery}</option>
                  <option value="INTRADAY">{t.paperTrading.intraday}</option>
                </select>
              </div>

              {orderType === "LIMIT" ? (
                <div className="field" style={{ minWidth: 105 }}>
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

              {orderType === "STOP_LOSS" || orderType === "TAKE_PROFIT" ? (
                <div className="field" style={{ minWidth: 105 }}>
                  <label htmlFor="trade-trigger">{t.paperTrading.triggerPrice}</label>
                  <input
                    id="trade-trigger"
                    className="input mono"
                    type="number"
                    step="0.05"
                    min="0.05"
                    required
                    value={triggerPrice}
                    onChange={(e) => setTriggerPrice(e.target.value)}
                  />
                </div>
              ) : null}

              {tradeSide === "BUY" ? (
                <>
                  <div className="field" style={{ minWidth: 100 }}>
                    <label htmlFor="trade-sl">{t.paperTrading.stopLoss}</label>
                    <input
                      id="trade-sl"
                      className="input mono"
                      type="number"
                      step="0.05"
                      min="0.05"
                      placeholder={String(selectedSignal.risk_threshold)}
                      value={stopLossPrice}
                      onChange={(e) => setStopLossPrice(e.target.value)}
                    />
                  </div>
                  <div className="field" style={{ minWidth: 100 }}>
                    <label htmlFor="trade-tp">{t.paperTrading.takeProfit}</label>
                    <input
                      id="trade-tp"
                      className="input mono"
                      type="number"
                      step="0.05"
                      min="0.05"
                      placeholder={String(selectedSignal.profit_target)}
                      value={takeProfitPrice}
                      onChange={(e) => setTakeProfitPrice(e.target.value)}
                    />
                  </div>
                </>
              ) : null}
            </div>

            <div className="inline-form">
              <div className="field" style={{ minWidth: 220, flex: 1 }}>
                <label htmlFor="trade-notes">{t.paperTrading.notes}</label>
                <input
                  id="trade-notes"
                  className="input"
                  value={tradeNotes}
                  onChange={(e) => setTradeNotes(e.target.value)}
                  placeholder={t.paperTrading.notesPlaceholder}
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={
                  submittingTrade ||
                  scopeMismatch ||
                  (needsGuardrailOverride && !overrideConfirmed)
                }
              >
                {submittingTrade
                  ? t.paperTrading.sending
                  : tradeSide === "BUY"
                    ? t.paperTrading.simulateBuy
                    : t.paperTrading.simulateSell}
              </button>
            </div>
          </form>

          <PaperPositionsTable
            positions={activePortfolio.positions}
            submittingTrade={submittingTrade}
            onClosePosition={handleClosePosition}
          />

          {pendingOrders.length > 0 ? (
            <div className="panel-elevated stack-sm">
              <strong>
                {t.paperTrading.pendingOrdersLabel} ({pendingOrders.length})
              </strong>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t.paperTrading.colStock}</th>
                      <th>{t.paperTrading.colSide}</th>
                      <th>{t.paperTrading.order}</th>
                      <th className="num-col">{t.paperTrading.colQty}</th>
                      <th className="num-col">Limit / Trigger</th>
                      <th>{t.paperTrading.colStatus}</th>
                      <th>{t.paperTrading.actionsCol}</th>
                    </tr>
                  </thead>
                  <tbody className="mono small">
                    {pendingOrders.map((ord) => (
                      <tr key={ord.order_id}>
                        <td>{ord.ticker}</td>
                        <td>{ord.side}</td>
                        <td>{ord.order_type}</td>
                        <td className="num-col">{ord.quantity}</td>
                        <td className="num-col">
                          {ord.limit_price
                            ? formatInr(ord.limit_price)
                            : ord.trigger_price
                              ? formatInr(ord.trigger_price)
                              : "MKT"}
                        </td>
                        <td className="small">
                          {sanitizeDisplayText(ord.queued_reason ?? ord.status)}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void handleCancelOrder(ord.order_id)}
                          >
                            {t.paperTrading.cancelOrderBtn}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {trades.length > 0 ? (
            <details className="accordion" open>
              <summary>
                <span>
                  {t.paperTrading.tradeHistoryLabel} ({trades.length})
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={(e) => {
                    e.preventDefault();
                    void handleExportCsv();
                  }}
                >
                  <Download size={12} aria-hidden="true" /> {t.paperTrading.exportCsvBtn}
                </button>
              </summary>
              <div className="accordion-body">
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>{t.paperTrading.timeCol}</th>
                        <th>{t.paperTrading.colStock}</th>
                        <th>{t.paperTrading.colSide}</th>
                        <th>{t.paperTrading.colStatus}</th>
                        <th className="num-col">{t.paperTrading.colQty}</th>
                        <th className="num-col">{t.paperTrading.refVsFill}</th>
                        <th className="num-col">{t.paperTrading.colFees} / Slip</th>
                        <th>{t.paperTrading.notesCol}</th>
                      </tr>
                    </thead>
                    <tbody className="mono small">
                      {trades.slice(0, 15).map((tr) => (
                        <tr key={tr.trade_id}>
                          <td>{formatTimestampIst(tr.executed_at, language)}</td>
                          <td>{tr.ticker}</td>
                          <td>{tr.side}</td>
                          <td>{tr.execution_status}</td>
                          <td className="num-col">
                            {tr.executed_quantity}/{tr.requested_quantity}
                          </td>
                          <td className="num-col">
                            {formatInr(tr.reference_price)} → {formatInr(tr.execution_price)}
                          </td>
                          <td className="num-col">
                            {formatInr(tr.estimated_fees_and_taxes)} /{" "}
                            {formatInr(tr.slippage_cost + tr.spread_cost)}
                          </td>
                          <td className="small">
                            {tr.trigger_reason ? `[${tr.trigger_reason}] ` : ""}
                            {tr.notes ? sanitizeDisplayText(tr.notes) : ""}
                            {tr.signal_snapshot
                              ? ` · Snap: ${String(tr.signal_snapshot.state ?? "")} (${String(tr.signal_snapshot.eligible_entry_min ?? "")}–${String(tr.signal_snapshot.eligible_entry_max ?? "")})`
                              : ""}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </details>
          ) : null}

          {analytics ? (
            <PaperAnalyticsPanel
              analytics={analytics}
              ticker={selectedSignal.ticker}
              onApplyCorporateAction={async ({ action_type, ratio_or_amount, notes }) => {
                if (!Number.isFinite(ratio_or_amount) || ratio_or_amount <= 0) {
                  notifyTrade("error", "Enter a positive split ratio or dividend per share.");
                  return false;
                }
                try {
                  await api.applyCorporateAction({
                    instrument_id: selectedSignal.instrument_id,
                    action_type,
                    ratio_or_amount,
                    notes,
                  });
                  notifyTrade(
                    "info",
                    `Applied ${action_type} (${ratio_or_amount}) for ${selectedSignal.ticker}.`,
                  );
                  await refreshAll();
                  return true;
                } catch (err) {
                  notifyTrade("error", err instanceof ApiError ? err.message : t.paperTrading.errFailed);
                  return false;
                }
              }}
            />
          ) : null}
        </div>
      ) : (
        <LoadingPanel label={t.paperTrading.loadingPortfolio} />
      )}
    </div>
  );
}
