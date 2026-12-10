import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Download, RefreshCw, TrendingUp, Wallet } from "lucide-react";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
import { useLanguage } from "../../context/LanguageContext";
import { useVoice } from "../../context/VoiceContext";
import type {
  CorporateActionType,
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
import { formatInr, formatPct, formatSignedPct, formatTimestampIst } from "../../utils/format";
import { sanitizeDisplayText } from "../../utils/security";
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

function makeIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Full simulated paper-trading panel supporting order types, bracket stops/targets,
 * NSE market-hours handling, double-click idempotency, partial/full close,
 * excl/incl fee analytics, corporate actions, CSV export, and multi-portfolio controls.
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
  const [tradeMessage, setTradeMessage] = useState<{
    kind: "info" | "error";
    text: string;
  } | null>(null);

  const [orders, setOrders] = useState<PaperOrderOut[]>([]);
  const [analytics, setAnalytics] = useState<PortfolioAnalyticsOut | null>(null);
  const [partialQtyMap, setPartialQtyMap] = useState<Record<string, string>>({});

  // Multi-portfolio & reset controls
  const [showNewPortfolio, setShowNewPortfolio] = useState(false);
  const [newPfName, setNewPfName] = useState("");
  const [newPfCapital, setNewPfCapital] = useState("");
  const [newPfProduct, setNewPfProduct] = useState<ProductType>("DELIVERY");
  const [showResetCapital, setShowResetCapital] = useState(false);
  const [resetCapitalInput, setResetCapitalInput] = useState("");

  // Corporate action controls
  const [corpActionType, setCorpActionType] = useState<CorporateActionType>("SPLIT");
  const [corpRatio, setCorpRatio] = useState("2");
  const [corpNotes, setCorpNotes] = useState("");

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
      // Keep UI responsive even if auxiliary endpoints fail
    }
  }, [user, activePortfolio]);

  useEffect(() => {
    void loadOrdersAndAnalytics();
  }, [loadOrdersAndAnalytics, trades.length]);

  const scopeMismatch = Boolean(
    activePortfolio && activePortfolio.run_scope !== selectedSignal.run_scope,
  );
  const needsGuardrailOverride =
    tradeSide === "BUY" && selectedSignal.state !== "BUY_CONDITION_MET";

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

  async function refreshAllPortfolioData() {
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

    let parsedLimit: number | null = null;
    if (orderType === "LIMIT") {
      const limitNum = Number(limitPrice.trim());
      if (!limitPrice.trim() || !Number.isFinite(limitNum) || limitNum <= 0) {
        notifyTrade("error", t.paperTrading.errPositiveLimit);
        return;
      }
      parsedLimit = limitNum;
    }

    let parsedTrigger: number | null = null;
    if (orderType === "STOP_LOSS" || orderType === "TAKE_PROFIT") {
      const trigNum = Number(triggerPrice.trim());
      if (!triggerPrice.trim() || !Number.isFinite(trigNum) || trigNum <= 0) {
        notifyTrade("error", t.paperTrading.errPositiveLimit);
        return;
      }
      parsedTrigger = trigNum;
    }

    const parsedStop =
      stopLossPrice.trim() && Number(stopLossPrice.trim()) > 0
        ? Number(stopLossPrice.trim())
        : null;
    const parsedTarget =
      takeProfitPrice.trim() && Number(takeProfitPrice.trim()) > 0
        ? Number(takeProfitPrice.trim())
        : null;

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
          stop_loss_price: tradeSide === "BUY" ? parsedStop : null,
          take_profit_price: tradeSide === "BUY" ? parsedTarget : null,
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
          `${tr.execution_status}: ${tr.side} ${tr.executed_quantity}/${tr.requested_quantity} ${tr.ticker} @ ${formatInr(tr.execution_price)} (Ref ${formatInr(tr.reference_price)}, ${t.paperTrading.colFees}: ${formatInr(tr.estimated_fees_and_taxes)}, Slippage: ${formatInr(tr.slippage_cost + tr.spread_cost)})`,
        );
      } else {
        notifyTrade("info", `${resp.status}: ${resp.message}`);
      }
      await refreshAllPortfolioData();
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
      await refreshAllPortfolioData();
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
      await refreshAllPortfolioData();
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
      await refreshAllPortfolioData();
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

  async function handleCreatePortfolio(e: FormEvent) {
    e.preventDefault();
    const cap = Number(newPfCapital.trim());
    if (!newPfName.trim() || !Number.isFinite(cap) || cap < 1000) {
      notifyTrade("error", "Enter portfolio name and valid capital (>= 1000 INR).");
      return;
    }
    try {
      const created = await api.createPortfolio({
        name: newPfName.trim(),
        initial_capital: cap,
        product_type: newPfProduct,
      });
      setShowNewPortfolio(false);
      setNewPfName("");
      setNewPfCapital("");
      await onTradeSubmitted();
      onSelectPortfolio(created.portfolio_id);
      notifyTrade("info", `Created portfolio "${created.name}" with ${formatInr(created.initial_capital)}.`);
    } catch (err) {
      notifyTrade("error", err instanceof ApiError ? err.message : "Portfolio creation failed.");
    }
  }

  async function handleResetPortfolio(e: FormEvent) {
    e.preventDefault();
    if (!activePortfolio) return;
    const cap = resetCapitalInput.trim() ? Number(resetCapitalInput.trim()) : null;
    if (cap !== null && (!Number.isFinite(cap) || cap < 1000)) {
      notifyTrade("error", "Starting capital must be at least 1000 INR.");
      return;
    }
    try {
      const updated = await api.resetPortfolio(activePortfolio.portfolio_id, {
        starting_capital: cap,
      });
      setShowResetCapital(false);
      setResetCapitalInput("");
      await refreshAllPortfolioData();
      notifyTrade("info", `Portfolio reset to ${formatInr(updated.initial_capital)}.`);
    } catch (err) {
      notifyTrade("error", err instanceof ApiError ? err.message : "Reset failed.");
    }
  }

  async function handleApplyCorpAction(e: FormEvent) {
    e.preventDefault();
    const ratio = Number(corpRatio.trim());
    if (!Number.isFinite(ratio) || ratio <= 0) {
      notifyTrade("error", "Enter a positive split ratio or dividend per share.");
      return;
    }
    try {
      await api.applyCorporateAction({
        instrument_id: selectedSignal.instrument_id,
        action_type: corpActionType,
        ratio_or_amount: ratio,
        notes: corpNotes.trim() || null,
      });
      setCorpNotes("");
      notifyTrade("info", `Applied ${corpActionType} (${ratio}) for ${selectedSignal.ticker}.`);
      await refreshAllPortfolioData();
    } catch (err) {
      notifyTrade("error", err instanceof ApiError ? err.message : "Corporate action failed.");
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
          <div className="row-wrap">
            <span className="badge badge-neutral mono">
              {sanitizeDisplayText(activePortfolio.name)} · {activePortfolio.run_scope} ·{" "}
              {activePortfolio.product_type}
            </span>
          </div>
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
          {/* Portfolio Switcher + Create / Reset */}
          <div className="split-row">
            <div className="field" style={{ minWidth: 220 }}>
              <label htmlFor="paper-portfolio-select">{t.paperTrading.portfolio}</label>
              <select
                id="paper-portfolio-select"
                className="select"
                value={activePortfolio.portfolio_id}
                onChange={(e) => onSelectPortfolio(e.target.value)}
              >
                {portfolios.map((p) => (
                  <option key={p.portfolio_id} value={p.portfolio_id}>
                    {p.name} ({p.run_scope}/{p.product_type}) · {formatInr(p.total_equity)}
                  </option>
                ))}
              </select>
            </div>
            <div className="row-wrap">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleCheckTriggers()}
              >
                <RefreshCw size={12} aria-hidden="true" /> {t.paperTrading.checkTriggersBtn}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowNewPortfolio((v) => !v)}
              >
                {t.paperTrading.newPortfolioBtn}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setResetCapitalInput(String(activePortfolio.initial_capital));
                  setShowResetCapital((v) => !v);
                }}
              >
                {t.paperTrading.resetPortfolioBtn}
              </button>
            </div>
          </div>

          {showNewPortfolio ? (
            <form className="panel-elevated inline-form" onSubmit={handleCreatePortfolio}>
              <div className="field" style={{ minWidth: 160 }}>
                <label htmlFor="new-pf-name">Portfolio Name</label>
                <input
                  id="new-pf-name"
                  className="input"
                  required
                  value={newPfName}
                  onChange={(e) => setNewPfName(e.target.value)}
                  placeholder="e.g. Swing Book"
                />
              </div>
              <div className="field" style={{ minWidth: 130 }}>
                <label htmlFor="new-pf-cap">Capital (₹)</label>
                <input
                  id="new-pf-cap"
                  className="input mono"
                  type="number"
                  min={1000}
                  step="1000"
                  required
                  value={newPfCapital}
                  onChange={(e) => setNewPfCapital(e.target.value)}
                  placeholder={String(activePortfolio.initial_capital)}
                />
              </div>
              <div className="field" style={{ minWidth: 130 }}>
                <label htmlFor="new-pf-prod">{t.paperTrading.productType}</label>
                <select
                  id="new-pf-prod"
                  className="select"
                  value={newPfProduct}
                  onChange={(e) => setNewPfProduct(e.target.value as ProductType)}
                >
                  <option value="DELIVERY">{t.paperTrading.delivery}</option>
                  <option value="INTRADAY">{t.paperTrading.intraday}</option>
                </select>
              </div>
              <button type="submit" className="btn btn-primary btn-sm">
                Create
              </button>
            </form>
          ) : null}

          {showResetCapital ? (
            <form className="panel-elevated inline-form" onSubmit={handleResetPortfolio}>
              <div className="field" style={{ minWidth: 160 }}>
                <label htmlFor="reset-pf-cap">New Starting Capital (₹)</label>
                <input
                  id="reset-pf-cap"
                  className="input mono"
                  type="number"
                  min={1000}
                  step="1000"
                  value={resetCapitalInput}
                  onChange={(e) => setResetCapitalInput(e.target.value)}
                />
              </div>
              <button type="submit" className="btn btn-danger btn-sm">
                Confirm Reset
              </button>
            </form>
          ) : null}

          {/* Core Equity & P&L Metrics (Excl & Incl Fees) */}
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
              <div className="metric-value mono">{formatPct(activePortfolio.drawdown_pct, 2)}</div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">{t.paperTrading.colFees}</div>
              <div className="metric-value mono">{formatInr(activePortfolio.total_fees_paid)}</div>
            </div>
          </div>

          <div className="metrics-grid">
            <div className="metric-tile">
              <div className="metric-label">
                {t.paperTrading.realizedPnl} ({t.paperTrading.exclFees} / {t.paperTrading.inclFees})
              </div>
              <div className="metric-value small mono">
                {formatInr(activePortfolio.realized_pnl_excl_fees)} /{" "}
                {formatInr(activePortfolio.realized_pnl_incl_fees)}
              </div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">
                {t.paperTrading.unrealizedPnl} ({t.paperTrading.exclFees} / {t.paperTrading.inclFees})
              </div>
              <div className="metric-value small mono">
                {formatInr(activePortfolio.unrealized_pnl_excl_fees)} /{" "}
                {formatInr(activePortfolio.unrealized_pnl_incl_fees)}
              </div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">Risk Caps</div>
              <div className="metric-value small mono">
                Pos {formatPct(activePortfolio.max_position_pct, 0)} · Daily Loss{" "}
                {formatPct(activePortfolio.daily_loss_limit_pct, 1)} · Max{" "}
                {activePortfolio.max_positions}
              </div>
            </div>
          </div>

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
                {t.badges.signalStates[selectedSignal.state] ?? selectedSignal.state}. Buying outside
                an active BUY zone requires explicit guardrail confirmation.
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

          {/* Order Form: MARKET, LIMIT, STOP_LOSS, TAKE_PROFIT + Bracket SL/TP + Product Type */}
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
                  placeholder="Optional trade rationale..."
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

          {/* All Positions Panel (clearly labeled across all stocks) */}
          <div className="panel-elevated stack-sm">
            <div className="split-row">
              <strong>
                {t.paperTrading.positionsLabel} ({activePortfolio.positions.length})
              </strong>
              <span className="small muted">{t.paperTrading.allPositionsNote}</span>
            </div>

            {activePortfolio.positions.length === 0 ? (
              <div className="small muted">No open positions in this portfolio.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t.paperTrading.colStock}</th>
                      <th className="num-col">{t.paperTrading.colQty}</th>
                      <th className="num-col">{t.paperTrading.colAvg}</th>
                      <th className="num-col">{t.paperTrading.colPrice}</th>
                      <th className="num-col">P&amp;L ({t.paperTrading.exclFees})</th>
                      <th className="num-col">P&amp;L ({t.paperTrading.inclFees})</th>
                      <th className="num-col">Stop / Target</th>
                      <th>{t.paperTrading.colStatus}</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody className="mono small">
                    {activePortfolio.positions.map((pos) => (
                      <tr key={pos.instrument_id}>
                        <td>
                          {pos.ticker}{" "}
                          <span className="badge badge-neutral" style={{ fontSize: 10 }}>
                            {pos.product_type}
                          </span>
                        </td>
                        <td className="num-col">{pos.quantity}</td>
                        <td className="num-col">{formatInr(pos.average_price)}</td>
                        <td className="num-col">{formatInr(pos.current_price)}</td>
                        <td
                          className={`num-col ${
                            (pos.unrealized_pnl_excl_fees ?? pos.unrealized_pnl) >= 0
                              ? "text-positive"
                              : "text-negative"
                          }`}
                        >
                          {formatInr(pos.unrealized_pnl_excl_fees ?? pos.unrealized_pnl)} (
                          {formatSignedPct(pos.return_pct_excl_fees ?? 0)})
                        </td>
                        <td
                          className={`num-col ${
                            (pos.unrealized_pnl_incl_fees ?? pos.unrealized_pnl) >= 0
                              ? "text-positive"
                              : "text-negative"
                          }`}
                        >
                          {formatInr(pos.unrealized_pnl_incl_fees ?? pos.unrealized_pnl)} (
                          {formatSignedPct(pos.return_pct_incl_fees ?? 0)})
                        </td>
                        <td className="num-col">
                          {pos.stop_loss_price ? formatInr(pos.stop_loss_price) : "—"}
                          {pos.distance_to_stop_pct !== undefined && pos.distance_to_stop_pct !== null
                            ? ` (${formatSignedPct(pos.distance_to_stop_pct)})`
                            : ""}
                          {" / "}
                          {pos.take_profit_price ? formatInr(pos.take_profit_price) : "—"}
                          {pos.distance_to_target_pct !== undefined && pos.distance_to_target_pct !== null
                            ? ` (${formatSignedPct(pos.distance_to_target_pct)})`
                            : ""}
                        </td>
                        <td>
                          {pos.trigger_status && pos.trigger_status !== "NONE" ? (
                            <span
                              className={`badge ${
                                pos.trigger_status === "TARGET_HIT"
                                  ? "badge-positive"
                                  : "badge-danger"
                              }`}
                            >
                              {pos.trigger_status}
                            </span>
                          ) : (
                            <span className="muted">OPEN</span>
                          )}
                        </td>
                        <td>
                          <div className="row-wrap">
                            <input
                              aria-label={`Partial sell qty for ${pos.ticker}`}
                              className="input mono"
                              style={{ width: 62, padding: "2px 6px", fontSize: 12 }}
                              type="number"
                              min={1}
                              max={pos.quantity}
                              placeholder="Qty"
                              value={partialQtyMap[pos.instrument_id] ?? ""}
                              onChange={(e) =>
                                setPartialQtyMap((prev) => ({
                                  ...prev,
                                  [pos.instrument_id]: e.target.value,
                                }))
                              }
                            />
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={
                                submittingTrade ||
                                !partialQtyMap[pos.instrument_id] ||
                                Number(partialQtyMap[pos.instrument_id]) < 1 ||
                                Number(partialQtyMap[pos.instrument_id]) > pos.quantity
                              }
                              onClick={() =>
                                void handleClosePosition(
                                  pos.instrument_id,
                                  Number(partialQtyMap[pos.instrument_id]),
                                )
                              }
                            >
                              {t.paperTrading.partialSellBtn}
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              disabled={submittingTrade}
                              onClick={() => void handleClosePosition(pos.instrument_id)}
                            >
                              {t.paperTrading.closeBtn}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Pending / Queued Orders */}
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
                      <th>Reason / Status</th>
                      <th>Action</th>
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

          {/* Trade History with Ref vs Fill Price, Signal Snapshot, Notes & CSV Export */}
          {trades.length > 0 ? (
            <details className="accordion" open>
              <summary>
                <span>
                  {t.paperTrading.tradeHistoryLabel} ({trades.length})
                </span>
                <span className="row-wrap">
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
                </span>
              </summary>
              <div className="accordion-body">
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Time (IST)</th>
                        <th>{t.paperTrading.colStock}</th>
                        <th>{t.paperTrading.colSide}</th>
                        <th>{t.paperTrading.colStatus}</th>
                        <th className="num-col">{t.paperTrading.colQty}</th>
                        <th className="num-col">{t.paperTrading.refVsFill}</th>
                        <th className="num-col">{t.paperTrading.colFees} / Slip</th>
                        <th>Notes / Trigger / Snapshot</th>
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

          {/* Analytics & Equity Curve vs Benchmark + Corporate Actions */}
          {analytics ? (
            <details className="accordion">
              <summary>
                <span className="row-wrap">
                  <TrendingUp size={14} aria-hidden="true" /> {t.paperTrading.analyticsHeading}
                </span>
                <span className="small muted">{t.common.expand}</span>
              </summary>
              <div className="accordion-body stack-md">
                <div className="metrics-grid">
                  <div className="metric-tile">
                    <div className="metric-label">{t.paperTrading.winRate}</div>
                    <div className="metric-value mono">
                      {analytics.win_rate !== null
                        ? `${formatPct(analytics.win_rate, 1)} (${analytics.closed_trades_count})`
                        : "—"}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Avg Win (Excl / Incl)</div>
                    <div className="metric-value small mono">
                      {analytics.avg_win_excl_fees !== null
                        ? `${formatInr(analytics.avg_win_excl_fees)} / ${formatInr(analytics.avg_win_incl_fees ?? 0)}`
                        : "—"}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Avg Loss (Excl / Incl)</div>
                    <div className="metric-value small mono">
                      {analytics.avg_loss_excl_fees !== null
                        ? `${formatInr(analytics.avg_loss_excl_fees)} / ${formatInr(analytics.avg_loss_incl_fees ?? 0)}`
                        : "—"}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">{t.paperTrading.maxDdExclIncl}</div>
                    <div className="metric-value small mono">
                      {formatPct(analytics.max_drawdown_excl_fees, 2)} /{" "}
                      {formatPct(analytics.max_drawdown_incl_fees, 2)}
                    </div>
                  </div>
                </div>

                {analytics.equity_curve.length >= 2 ? (
                  <div className="panel stack-sm">
                    <div className="small muted">
                      Equity Curve vs Benchmark ({analytics.equity_curve.length} points)
                    </div>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Point</th>
                            <th className="num-col">Equity (Incl Fees)</th>
                            <th className="num-col">Equity (Excl Fees)</th>
                            <th className="num-col">Benchmark</th>
                          </tr>
                        </thead>
                        <tbody className="mono small">
                          {analytics.equity_curve.map((pt, idx) => (
                            <tr key={`${pt.label}-${idx}`}>
                              <td>{sanitizeDisplayText(pt.label)}</td>
                              <td className="num-col">{formatInr(pt.equity_incl_fees)}</td>
                              <td className="num-col">{formatInr(pt.equity_excl_fees)}</td>
                              <td className="num-col">{formatInr(pt.benchmark_equity)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                <form className="panel inline-form" onSubmit={handleApplyCorpAction}>
                  <strong className="small">{t.paperTrading.corpActionsHeading} ({selectedSignal.ticker})</strong>
                  <select
                    aria-label="Corporate Action Type"
                    className="select"
                    value={corpActionType}
                    onChange={(e) => setCorpActionType(e.target.value as CorporateActionType)}
                  >
                    <option value="SPLIT">SPLIT</option>
                    <option value="BONUS">BONUS</option>
                    <option value="DIVIDEND">DIVIDEND (₹/share)</option>
                  </select>
                  <input
                    aria-label="Corporate Action Ratio or Amount"
                    className="input mono"
                    style={{ width: 90 }}
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={corpRatio}
                    onChange={(e) => setCorpRatio(e.target.value)}
                  />
                  <input
                    aria-label="Corporate Action Notes"
                    className="input"
                    style={{ width: 160 }}
                    placeholder="Optional note"
                    value={corpNotes}
                    onChange={(e) => setCorpNotes(e.target.value)}
                  />
                  <button type="submit" className="btn btn-sm">
                    {t.paperTrading.applyCorpActionBtn}
                  </button>
                </form>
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
