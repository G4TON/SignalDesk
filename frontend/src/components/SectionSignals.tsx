import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  ArrowRight,
  RefreshCw,
  ShieldAlert,
  Wallet,
} from "lucide-react";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import type {
  ForecastOut,
  InstrumentOut,
  MarketDataRecordOut,
  ModelReliabilityResponse,
  PaperPortfolioOut,
  PaperTradeOut,
  ReturnDefinition,
  RunScope,
  SignalOut,
  SignalState,
  TradeSide,
  UserPublic,
} from "../types/api";
import {
  formatFreshness,
  formatInr,
  formatInteger,
  formatPct,
  formatSignedPct,
  formatTimestampIst,
  isTimestampExpired,
} from "../utils/format";
import { sanitizeDisplayText } from "../utils/security";
import { EmptyStatePanel, ErrorBanner, LoadingPanel } from "./EmptyErrorState";
import { PriceForecastChart } from "./PriceForecastChart";
import { RunScopeBadge, SignalStateBadge } from "./StatusBadges";

interface SectionSignalsProps {
  instruments: InstrumentOut[];
  selectedInstrumentId: string;
  onSelectInstrument: (instrumentId: string) => void;
  onInspectEvidence: (instrumentId: string) => void;
  user: UserPublic | null;
  onOpenAuth: () => void;
  reliability: ModelReliabilityResponse | null;
}

const ALLOWED_TRANSITIONS: Record<SignalState, SignalState[]> = {
  NO_SIGNAL: ["WATCH", "BUY_CONDITION_MET", "WAIT"],
  WATCH: ["BUY_CONDITION_MET", "WAIT", "RECHECK_REQUIRED", "EXPIRED", "NO_SIGNAL"],
  BUY_CONDITION_MET: [
    "HOLD",
    "WAIT",
    "RECHECK_REQUIRED",
    "EXPIRED",
    "EXIT_CONDITION_MET",
  ],
  HOLD: ["EXIT_CONDITION_MET", "RECHECK_REQUIRED", "EXPIRED", "CLOSED"],
  EXIT_CONDITION_MET: ["CLOSED", "RECHECK_REQUIRED", "EXPIRED"],
  WAIT: ["WATCH", "BUY_CONDITION_MET", "RECHECK_REQUIRED", "EXPIRED", "NO_SIGNAL"],
  RECHECK_REQUIRED: [
    "WATCH",
    "BUY_CONDITION_MET",
    "HOLD",
    "WAIT",
    "EXPIRED",
    "NO_SIGNAL",
  ],
  EXPIRED: ["RECHECK_REQUIRED", "CLOSED"],
  CLOSED: [],
};

export function SectionSignals({
  instruments,
  selectedInstrumentId,
  onSelectInstrument,
  onInspectEvidence,
  user,
  onOpenAuth,
  reliability,
}: SectionSignalsProps) {
  const [scopeFilter, setScopeFilter] = useState<"ALL" | RunScope>("ALL");
  const [instrumentFilter, setInstrumentFilter] = useState<string>("ALL");

  const [signals, setSignals] = useState<SignalOut[]>([]);
  const [selectedSignalId, setSelectedSignalId] = useState<string | null>(null);
  const [loadingSignals, setLoadingSignals] = useState(true);
  const [signalsError, setSignalsError] = useState<string | null>(null);

  const [forecast, setForecast] = useState<ForecastOut | null>(null);
  const [marketData, setMarketData] = useState<MarketDataRecordOut | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Rerun form
  const [rerunHorizon, setRerunHorizon] = useState<"7D" | "30D" | "90D">("30D");
  const [rerunDef, setRerunDef] = useState<ReturnDefinition>("TOTAL_RETURN");
  const [rerunning, setRerunning] = useState(false);
  const [rerunError, setRerunError] = useState<string | null>(null);

  // State transition form
  const [targetState, setTargetState] = useState<SignalState>("WATCH");
  const [transitionReason, setTransitionReason] = useState("");
  const [transitioning, setTransitioning] = useState(false);
  const [transitionError, setTransitionError] = useState<string | null>(null);

  // Paper trading state
  const [portfolios, setPortfolios] = useState<PaperPortfolioOut[]>([]);
  const [selectedPortfolioId, setSelectedPortfolioId] = useState<string>("");
  const [trades, setTrades] = useState<PaperTradeOut[]>([]);
  const [tradeSide, setTradeSide] = useState<TradeSide>("BUY");
  const [tradeQty, setTradeQty] = useState<string>("10");
  const [orderType, setOrderType] = useState<"MARKET" | "LIMIT">("MARKET");
  const [limitPrice, setLimitPrice] = useState<string>("");
  const [submittingTrade, setSubmittingTrade] = useState(false);
  const [tradeMessage, setTradeMessage] = useState<{
    kind: "info" | "error";
    text: string;
  } | null>(null);

  const fetchSignals = useCallback(async () => {
    setLoadingSignals(true);
    setSignalsError(null);
    try {
      const list = await api.listSignals({
        run_scope: scopeFilter === "ALL" ? undefined : scopeFilter,
        instrument_id: instrumentFilter === "ALL" ? undefined : instrumentFilter,
      });
      setSignals(list);
      setSelectedSignalId((prev) => {
        if (prev && list.some((s) => s.signal_id === prev)) return prev;
        if (selectedInstrumentId) {
          const match = list.find((s) => s.instrument_id === selectedInstrumentId);
          if (match) return match.signal_id;
        }
        return list[0]?.signal_id ?? null;
      });
    } catch (err) {
      setSignalsError(
        err instanceof ApiError ? err.message : "Unable to fetch signals from backend.",
      );
    } finally {
      setLoadingSignals(false);
    }
  }, [scopeFilter, instrumentFilter, selectedInstrumentId]);

  useEffect(() => {
    void fetchSignals();
  }, [fetchSignals]);

  const selectedSignal = useMemo(
    () => signals.find((s) => s.signal_id === selectedSignalId) ?? null,
    [signals, selectedSignalId],
  );

  const selectedInstrument = useMemo(() => {
    const id = selectedSignal?.instrument_id ?? selectedInstrumentId;
    return instruments.find((i) => i.instrument_id === id) ?? null;
  }, [instruments, selectedSignal, selectedInstrumentId]);

  useEffect(() => {
    if (!selectedSignal) {
      setForecast(null);
      setMarketData(null);
      return;
    }
    const nextTargets = ALLOWED_TRANSITIONS[selectedSignal.state];
    if (nextTargets[0]) {
      setTargetState(nextTargets[0]);
    }
    setTradeQty(String(Math.max(1, selectedSignal.estimated_quantity)));

    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);

    Promise.all([
      api.getForecast(selectedSignal.forecast_id),
      api.getMarketData(selectedSignal.instrument_id),
    ])
      .then(([fct, md]) => {
        if (cancelled) return;
        setForecast(fct);
        setMarketData(md);
      })
      .catch((err) => {
        if (cancelled) return;
        setDetailError(
          err instanceof ApiError
            ? err.message
            : "Failed to load forecast and market snapshot details.",
        );
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedSignal]);

  const loadPortfolios = useCallback(async () => {
    if (!user) {
      setPortfolios([]);
      setSelectedPortfolioId("");
      setTrades([]);
      return;
    }
    try {
      const list = await api.listPortfolios();
      setPortfolios(list);
      const preferred =
        list.find(
          (p) =>
            selectedSignal &&
            p.run_scope === selectedSignal.run_scope &&
            (selectedSignal.run_scope === "BASELINE" ||
              p.scenario_id === selectedSignal.scenario_id),
        ) ?? list[0];
      if (preferred) {
        setSelectedPortfolioId(preferred.portfolio_id);
        const t = await api.listPortfolioTrades(preferred.portfolio_id);
        setTrades(t);
      }
    } catch {
      // Keep UI usable even if portfolio fetch fails transiently
    }
  }, [user, selectedSignal]);

  useEffect(() => {
    void loadPortfolios();
  }, [loadPortfolios]);

  async function handleSelectPortfolio(pid: string) {
    setSelectedPortfolioId(pid);
    try {
      const t = await api.listPortfolioTrades(pid);
      setTrades(t);
    } catch {
      setTrades([]);
    }
  }

  async function handleRerunAnalysis() {
    const instId = selectedSignal?.instrument_id ?? selectedInstrumentId;
    if (!instId) return;
    setRerunning(true);
    setRerunError(null);
    try {
      await api.rerunForecast(instId, {
        forecast_horizon: rerunHorizon,
        return_definition: rerunDef,
      });
      await fetchSignals();
    } catch (err) {
      setRerunError(err instanceof ApiError ? err.message : "Failed to rerun analysis.");
    } finally {
      setRerunning(false);
    }
  }

  async function handleSignalTransition(e: FormEvent) {
    e.preventDefault();
    if (!selectedSignal) return;
    setTransitioning(true);
    setTransitionError(null);
    try {
      const updated = await api.transitionSignal(selectedSignal.signal_id, {
        target_state: targetState,
        reason: transitionReason.trim(),
      });
      setSignals((prev) =>
        prev.map((s) => (s.signal_id === updated.signal_id ? updated : s)),
      );
      setTransitionReason("");
    } catch (err) {
      setTransitionError(
        err instanceof ApiError ? err.message : "Signal state transition rejected.",
      );
    } finally {
      setTransitioning(false);
    }
  }

  async function handleSubmitPaperTrade(e: FormEvent) {
    e.preventDefault();
    if (!selectedPortfolioId || !selectedSignal) return;
    setSubmittingTrade(true);
    setTradeMessage(null);
    try {
      const qty = Number.parseInt(tradeQty, 10);
      const parsedLimit =
        orderType === "LIMIT" && limitPrice.trim() ? Number.parseFloat(limitPrice) : null;
      const trade = await api.submitPaperTrade({
        portfolio_id: selectedPortfolioId,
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
            ? `Order REJECTED by Risk Engine: ${trade.rejection_reason ?? "Policy limit exceeded."}`
            : `Paper Trade ${trade.execution_status}: ${trade.side} ${trade.executed_quantity}/${trade.requested_quantity} ${trade.ticker} @ ${formatInr(trade.execution_price)} (Fees/Taxes: ${formatInr(trade.estimated_fees_and_taxes)})`,
      });
      await loadPortfolios();
    } catch (err) {
      setTradeMessage({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Paper trade submission failed.",
      });
    } finally {
      setSubmittingTrade(false);
    }
  }

  const activePortfolio =
    portfolios.find((p) => p.portfolio_id === selectedPortfolioId) ?? portfolios[0] ?? null;

  const finalForecastPoint =
    forecast && forecast.projected_series.length > 0
      ? forecast.projected_series[forecast.projected_series.length - 1] ?? null
      : null;

  const totalCostPct =
    forecast?.transaction_cost_assumptions?.total_round_trip_cost_pct ?? null;

  const signalExpired = selectedSignal ? isTimestampExpired(selectedSignal.forecast_expiry) : false;

  return (
    <section className="stack-md" aria-labelledby="signals-heading">
      {reliability?.signals_suspended ? (
        <div className="banner banner-warning" role="alert">
          <ShieldAlert size={18} className="text-warning" aria-hidden="true" />
          <div>
            <strong>Signals Suspended by Model Reliability Monitor</strong>
            <div className="small">
              {sanitizeDisplayText(
                reliability.suspension_reason ??
                  "New and existing signals are held in WAIT until calibration and drift thresholds recover.",
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* Controls & Quick Generate */}
      <div className="panel stack-md">
        <div className="split-row">
          <div>
            <h2 id="signals-heading" className="section-title">
              Buy / Sell Signals &amp; Simulated Position Workspace
            </h2>
            <p className="muted" style={{ margin: "4px 0 0" }}>
              All signal states, entry/exit thresholds, permitted quantities, and transaction-cost
              adjustments are computed strictly by the backend. Displaying a BUY signal never
              auto-opens a simulated position.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void fetchSignals()}>
            <RefreshCw size={13} aria-hidden="true" />
            Refresh &amp; Revalidate
          </button>
        </div>

        <div className="inline-form">
          <div className="field" style={{ minWidth: 180 }}>
            <label htmlFor="sig-scope-filter">Run Scope</label>
            <select
              id="sig-scope-filter"
              className="select"
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value as "ALL" | RunScope)}
            >
              <option value="ALL">All Visible Scopes</option>
              <option value="BASELINE">BASELINE (Verified Only)</option>
              <option value="SCENARIO">SCENARIO (Hypothetical Only)</option>
            </select>
          </div>

          <div className="field" style={{ minWidth: 220 }}>
            <label htmlFor="sig-inst-filter">Instrument Filter</label>
            <select
              id="sig-inst-filter"
              className="select"
              value={instrumentFilter}
              onChange={(e) => {
                setInstrumentFilter(e.target.value);
                if (e.target.value !== "ALL") {
                  onSelectInstrument(e.target.value);
                }
              }}
            >
              <option value="ALL">All Instruments</option>
              {instruments.map((inst) => (
                <option key={inst.instrument_id} value={inst.instrument_id}>
                  {inst.ticker} — {inst.company_name}
                </option>
              ))}
            </select>
          </div>

          <div className="field" style={{ minWidth: 130 }}>
            <label htmlFor="rerun-horizon">Analyze Horizon</label>
            <select
              id="rerun-horizon"
              className="select"
              value={rerunHorizon}
              onChange={(e) => setRerunHorizon(e.target.value as "7D" | "30D" | "90D")}
            >
              <option value="7D">7D</option>
              <option value="30D">30D</option>
              <option value="90D">90D</option>
            </select>
          </div>

          <div className="field" style={{ minWidth: 160 }}>
            <label htmlFor="rerun-def">Return Definition</label>
            <select
              id="rerun-def"
              className="select"
              value={rerunDef}
              onChange={(e) => setRerunDef(e.target.value as ReturnDefinition)}
            >
              <option value="TOTAL_RETURN">TOTAL_RETURN</option>
              <option value="PRICE_RETURN">PRICE_RETURN</option>
            </select>
          </div>

          <button
            type="button"
            className="btn btn-primary"
            disabled={rerunning || !(selectedSignal?.instrument_id ?? selectedInstrumentId)}
            onClick={() => void handleRerunAnalysis()}
          >
            {rerunning
              ? "Running Analysis..."
              : `Run Baseline Analysis (${selectedSignal?.ticker ?? selectedInstrument?.ticker ?? "Stock"})`}
          </button>
        </div>

        {rerunError ? <ErrorBanner title="Analysis Rerun Failed" message={rerunError} /> : null}
      </div>

      {signalsError ? (
        <ErrorBanner title="Signals Unavailable" message={signalsError} onRetry={fetchSignals} />
      ) : null}

      {loadingSignals ? (
        <LoadingPanel label="Loading and revalidating signals..." />
      ) : signals.length === 0 ? (
        <EmptyStatePanel
          title="No signals generated yet"
          description="Run the one-click scanner in Find Best Opportunity or click Run Baseline Analysis above to generate a deterministic forecast and signal."
        />
      ) : (
        <div className="stack-md">
          {/* Signal Selector List */}
          <div className="panel stack-sm">
            <h3 className="card-title">Active &amp; Historical Signals ({signals.length})</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Ticker</th>
                    <th>Scope</th>
                    <th>Signal State</th>
                    <th>Entry Range (INR)</th>
                    <th>Profit Target</th>
                    <th>Net Est. Return</th>
                    <th>Expiry</th>
                    <th>Select</th>
                  </tr>
                </thead>
                <tbody>
                  {signals.map((sig) => {
                    const isSelected = sig.signal_id === selectedSignal?.signal_id;
                    return (
                      <tr
                        key={sig.signal_id}
                        style={
                          isSelected
                            ? { background: "rgba(56, 189, 248, 0.08)" }
                            : undefined
                        }
                      >
                        <td className="mono">
                          <strong>{sig.ticker}</strong>
                        </td>
                        <td>
                          <RunScopeBadge scope={sig.run_scope} />
                        </td>
                        <td>
                          <SignalStateBadge state={sig.state} />
                        </td>
                        <td className="mono small">
                          {formatInr(sig.eligible_entry_min)} – {formatInr(sig.eligible_entry_max)}
                        </td>
                        <td className="mono">{formatInr(sig.profit_target)}</td>
                        <td
                          className={`mono ${sig.estimated_net_return >= 0 ? "text-positive" : "text-negative"}`}
                        >
                          {formatSignedPct(sig.estimated_net_return)}
                        </td>
                        <td className="mono small muted">
                          {formatTimestampIst(sig.forecast_expiry)}
                        </td>
                        <td>
                          <button
                            type="button"
                            className={`btn btn-sm ${isSelected ? "btn-primary" : ""}`}
                            onClick={() => setSelectedSignalId(sig.signal_id)}
                          >
                            {isSelected ? "Viewing" : "Inspect"}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Selected Signal Detail */}
          {selectedSignal ? (
            <div className="stack-md">
              {selectedSignal.run_scope === "SCENARIO" ? (
                <div className="banner banner-scenario" role="status">
                  <AlertTriangle size={18} className="text-scenario" aria-hidden="true" />
                  <div>
                    <strong>Hypothetical Scenario Signal</strong>
                    <div className="small">
                      This signal belongs to an isolated user Scenario and includes hypothetical
                      assumptions or market shocks. It is NOT a verified baseline market fact.
                    </div>
                  </div>
                </div>
              ) : null}

              {signalExpired || selectedSignal.state === "EXPIRED" ? (
                <div className="banner banner-warning" role="status">
                  <AlertTriangle size={18} className="text-warning" aria-hidden="true" />
                  <div>
                    <strong>Signal Expired</strong>
                    <div className="small">
                      The validity window for this forecast expired at{" "}
                      {formatTimestampIst(selectedSignal.forecast_expiry)}. Re-run analysis before
                      relying on this signal.
                    </div>
                  </div>
                </div>
              ) : null}

              {selectedSignal.recheck_reason ? (
                <div className="banner banner-warning" role="status">
                  <AlertTriangle size={18} className="text-warning" aria-hidden="true" />
                  <div>
                    <strong>Signal Notice / Recheck Reason:</strong>{" "}
                    {sanitizeDisplayText(selectedSignal.recheck_reason)}
                  </div>
                </div>
              ) : null}

              {detailError ? (
                <ErrorBanner title="Forecast / Market Data Error" message={detailError} />
              ) : null}

              {/* 1. Stock Identification */}
              <div className="panel stack-md">
                <div className="split-row">
                  <div>
                    <div className="row-wrap">
                      <h3 className="section-title">
                        {selectedInstrument
                          ? `${sanitizeDisplayText(selectedInstrument.company_name)} (${selectedSignal.ticker})`
                          : selectedSignal.ticker}
                      </h3>
                      <SignalStateBadge state={selectedSignal.state} />
                      <RunScopeBadge scope={selectedSignal.run_scope} />
                    </div>
                    <div className="small muted mono" style={{ marginTop: 4 }}>
                      ID: {selectedSignal.instrument_id} · Exchange:{" "}
                      {marketData?.exchange ?? selectedInstrument?.exchange ?? "NSE"} · ISIN:{" "}
                      {marketData?.isin ?? selectedInstrument?.isin ?? "—"}
                    </div>
                  </div>

                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onInspectEvidence(selectedSignal.instrument_id)}
                  >
                    Open Research &amp; Evidence <ArrowRight size={13} aria-hidden="true" />
                  </button>
                </div>

                {marketData?.is_cached_fallback ? (
                  <div className="banner banner-warning small" role="status">
                    <AlertTriangle size={16} className="text-warning" aria-hidden="true" />
                    <span>
                      <strong>Cached Snapshot Fallback:</strong> Live exchange feed was unavailable;
                      price shown is from labelled snapshot provider ({marketData.provider}), not
                      live streaming market data.
                    </span>
                  </div>
                ) : null}

                {(marketData?.is_halted || marketData?.circuit_limit_hit) ? (
                  <div className="banner banner-danger small" role="alert">
                    <ShieldAlert size={16} className="text-negative" aria-hidden="true" />
                    <span>
                      Trading Halt or Circuit Limit active on {selectedSignal.ticker}. Entry is
                      restricted.
                    </span>
                  </div>
                ) : null}

                <div className="metrics-grid">
                  <div className="metric-tile">
                    <div className="metric-label">Latest Reference Price</div>
                    <div className="metric-value mono">
                      {marketData
                        ? formatInr(marketData.raw_price)
                        : forecast
                          ? formatInr(forecast.starting_price)
                          : "—"}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Price Timestamp</div>
                    <div className="metric-value small mono">
                      {formatTimestampIst(marketData?.event_time ?? forecast?.price_timestamp)}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Data Freshness</div>
                    <div className="metric-value small mono">
                      {marketData ? formatFreshness(marketData.data_freshness_seconds) : "—"}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Market Session</div>
                    <div className="metric-value mono">
                      {marketData?.market_session_status ?? "—"}
                    </div>
                  </div>
                </div>
              </div>

              {/* 2. Entry, Exit, Simulated Position, Forecast Summary */}
              <div className="grid-2">
                <div className="panel stack-sm">
                  <h4 className="card-title">Entry Information</h4>
                  <div className="small">{sanitizeDisplayText(selectedSignal.entry_conditions)}</div>
                  <div className="metrics-grid">
                    <div className="metric-tile">
                      <div className="metric-label">Eligible Entry Range</div>
                      <div className="metric-value mono">
                        {formatInr(selectedSignal.eligible_entry_min)} –{" "}
                        {formatInr(selectedSignal.eligible_entry_max)}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Supporting Evidence</div>
                      <div className="metric-value mono">
                        {forecast ? `${forecast.evidence_ids.length} claim(s)` : "—"}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Signal Updated</div>
                      <div className="metric-value small mono">
                        {formatTimestampIst(selectedSignal.updated_at)}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Signal Expiry</div>
                      <div className="metric-value small mono">
                        {formatTimestampIst(selectedSignal.forecast_expiry)}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="panel stack-sm">
                  <h4 className="card-title">Exit &amp; Risk Information</h4>
                  <div className="small">
                    <strong>Exit Conditions:</strong> Exit at Profit Target{" "}
                    <span className="mono">{formatInr(selectedSignal.profit_target)}</span> or if
                    Risk Threshold{" "}
                    <span className="mono">{formatInr(selectedSignal.risk_threshold)}</span> is
                    breached.
                  </div>
                  <div className="small muted">
                    <strong>Thesis Invalidation:</strong>{" "}
                    {sanitizeDisplayText(selectedSignal.thesis_invalidation)}
                  </div>
                  <div className="metrics-grid">
                    <div className="metric-tile">
                      <div className="metric-label">Profit Target</div>
                      <div className="metric-value mono text-positive">
                        {formatInr(selectedSignal.profit_target)}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Risk Threshold</div>
                      <div className="metric-value mono text-negative">
                        {formatInr(selectedSignal.risk_threshold)}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Forecast Expiry</div>
                      <div className="metric-value small mono">
                        {formatTimestampIst(selectedSignal.forecast_expiry)}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="panel stack-sm">
                  <h4 className="card-title">Simulated Position Sizing &amp; Costs</h4>
                  <div className="metrics-grid">
                    <div className="metric-tile">
                      <div className="metric-label">Virtual Capital Allocation</div>
                      <div className="metric-value mono">
                        {activePortfolio
                          ? formatInr(activePortfolio.initial_capital)
                          : "Sign in to view portfolio"}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Permitted Quantity</div>
                      <div className="metric-value mono">
                        {formatInteger(selectedSignal.estimated_quantity)} shares
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Est. Gross Return</div>
                      <div className="metric-value mono">
                        {formatSignedPct(selectedSignal.estimated_gross_return)}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Est. Net Return</div>
                      <div
                        className={`metric-value mono ${selectedSignal.estimated_net_return >= 0 ? "text-positive" : "text-negative"}`}
                      >
                        {formatSignedPct(selectedSignal.estimated_net_return)}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Est. Round-Trip Costs</div>
                      <div className="metric-value mono">
                        {totalCostPct !== null ? formatPct(totalCostPct, 2) : "—"}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Risk Exposure (Downside)</div>
                      <div className="metric-value mono text-negative">
                        {forecast ? formatSignedPct(forecast.downside_estimate) : "—"}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="panel stack-sm">
                  <h4 className="card-title">Forecast Summary</h4>
                  {detailLoading ? (
                    <LoadingPanel label="Loading forecast projections..." />
                  ) : forecast ? (
                    <>
                      <div className="metrics-grid">
                        <div className="metric-tile">
                          <div className="metric-label">Central Projected Price</div>
                          <div className="metric-value mono">
                            {finalForecastPoint
                              ? `${formatInr(finalForecastPoint.central_price)} (${formatSignedPct(forecast.central_estimate)})`
                              : formatSignedPct(forecast.central_estimate)}
                          </div>
                        </div>
                        <div className="metric-tile">
                          <div className="metric-label">Lower Forecast Range</div>
                          <div className="metric-value mono">
                            {finalForecastPoint
                              ? `${formatInr(finalForecastPoint.lower_price)} (${formatSignedPct(forecast.lower_estimate)})`
                              : formatSignedPct(forecast.lower_estimate)}
                          </div>
                        </div>
                        <div className="metric-tile">
                          <div className="metric-label">Upper Forecast Range</div>
                          <div className="metric-value mono">
                            {finalForecastPoint
                              ? `${formatInr(finalForecastPoint.upper_price)} (${formatSignedPct(forecast.upper_estimate)})`
                              : formatSignedPct(forecast.upper_estimate)}
                          </div>
                        </div>
                        <div className="metric-tile">
                          <div className="metric-label">Potential Downside</div>
                          <div className="metric-value mono text-negative">
                            {finalForecastPoint
                              ? `${formatInr(finalForecastPoint.downside_price)} (${formatSignedPct(forecast.downside_estimate)})`
                              : formatSignedPct(forecast.downside_estimate)}
                          </div>
                        </div>
                        <div className="metric-tile">
                          <div className="metric-label">Horizon &amp; Return Type</div>
                          <div className="metric-value small mono">
                            {forecast.forecast_horizon} · {forecast.return_definition}
                          </div>
                        </div>
                        <div className="metric-tile">
                          <div className="metric-label">Uncertainty / Prob+</div>
                          <div className="metric-value small mono">
                            σ {formatPct(forecast.forecast_uncertainty, 2)} ·{" "}
                            {formatPct(forecast.probability_positive, 0)} positive
                          </div>
                        </div>
                      </div>
                      <div className="small muted">
                        {sanitizeDisplayText(forecast.simple_explanation)}
                      </div>
                    </>
                  ) : (
                    <div className="small muted">Forecast details unavailable.</div>
                  )}
                </div>
              </div>

              {/* 3. Price Chart */}
              <PriceForecastChart forecast={forecast} marketData={marketData} />

              {/* 4. Signal State Transition & Explicit Paper Trading Simulation */}
              <div className="grid-2">
                <div className="panel stack-md">
                  <h4 className="card-title">Signal Lifecycle Transition</h4>
                  <p className="small muted" style={{ margin: 0 }}>
                    Enforced by backend state machine. Invalid transitions are rejected with an
                    audit record.
                  </p>
                  {transitionError ? (
                    <ErrorBanner title="Transition Rejected" message={transitionError} />
                  ) : null}
                  {ALLOWED_TRANSITIONS[selectedSignal.state].length === 0 ? (
                    <div className="small muted">
                      Signal is in terminal state ({selectedSignal.state}); no further transitions
                      allowed.
                    </div>
                  ) : (
                    <form className="stack-sm" onSubmit={handleSignalTransition}>
                      <div className="field">
                        <label htmlFor="sig-target-state">Target State</label>
                        <select
                          id="sig-target-state"
                          className="select"
                          value={targetState}
                          onChange={(e) => setTargetState(e.target.value as SignalState)}
                        >
                          {ALLOWED_TRANSITIONS[selectedSignal.state].map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor="sig-transition-reason">Transition Reason (min 3 chars)</label>
                        <input
                          id="sig-transition-reason"
                          className="input"
                          type="text"
                          required
                          minLength={3}
                          maxLength={500}
                          value={transitionReason}
                          onChange={(e) => setTransitionReason(e.target.value)}
                          placeholder="e.g., Price entered eligible band or thesis recheck needed"
                        />
                      </div>
                      <div>
                        <button
                          type="submit"
                          className="btn btn-sm"
                          disabled={transitioning || transitionReason.trim().length < 3}
                        >
                          {transitioning ? "Updating..." : "Apply State Transition"}
                        </button>
                      </div>
                    </form>
                  )}
                </div>

                <div className="panel stack-md">
                  <div className="split-row">
                    <div className="row-wrap">
                      <Wallet size={16} aria-hidden="true" />
                      <h4 className="card-title">Simulated Paper Trading (Manual Only)</h4>
                    </div>
                    <span className="badge badge-neutral">Educational Simulation</span>
                  </div>

                  {!user ? (
                    <div className="stack-sm">
                      <p className="small muted" style={{ margin: 0 }}>
                        Sign in to view your isolated paper-trading portfolios (Baseline vs.
                        Scenario) and submit manual simulated trades with Indian delivery charges,
                        slippage, and ADV liquidity limits.
                      </p>
                      <div>
                        <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAuth}>
                          Sign In for Paper Trading
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="stack-md">
                      {activePortfolio ? (
                        <>
                          <div className="field">
                            <label htmlFor="paper-portfolio-select">Active Paper Portfolio</label>
                            <select
                              id="paper-portfolio-select"
                              className="select"
                              value={activePortfolio.portfolio_id}
                              onChange={(e) => void handleSelectPortfolio(e.target.value)}
                            >
                              {portfolios.map((p) => (
                                <option key={p.portfolio_id} value={p.portfolio_id}>
                                  {p.run_scope} Portfolio · Equity {formatInr(p.total_equity)}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="metrics-grid">
                            <div className="metric-tile">
                              <div className="metric-label">Available Cash</div>
                              <div className="metric-value mono">
                                {formatInr(activePortfolio.available_cash)}
                              </div>
                            </div>
                            <div className="metric-tile">
                              <div className="metric-label">Total Equity</div>
                              <div className="metric-value mono">
                                {formatInr(activePortfolio.total_equity)}
                              </div>
                            </div>
                            <div className="metric-tile">
                              <div className="metric-label">Drawdown</div>
                              <div className="metric-value mono">
                                {formatPct(activePortfolio.drawdown_pct, 2)}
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

                          <form className="inline-form" onSubmit={handleSubmitPaperTrade}>
                            <div className="field" style={{ minWidth: 90 }}>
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
                            <div className="field" style={{ minWidth: 100 }}>
                              <label htmlFor="trade-qty">Quantity</label>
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
                            <div className="field" style={{ minWidth: 110 }}>
                              <label htmlFor="trade-order-type">Order Type</label>
                              <select
                                id="trade-order-type"
                                className="select"
                                value={orderType}
                                onChange={(e) =>
                                  setOrderType(e.target.value as "MARKET" | "LIMIT")
                                }
                              >
                                <option value="MARKET">MARKET</option>
                                <option value="LIMIT">LIMIT</option>
                              </select>
                            </div>
                            {orderType === "LIMIT" ? (
                              <div className="field" style={{ minWidth: 120 }}>
                                <label htmlFor="trade-limit">Limit Price (₹)</label>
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
                              disabled={submittingTrade}
                            >
                              {submittingTrade
                                ? "Simulating..."
                                : `Simulate ${tradeSide} ${selectedSignal.ticker}`}
                            </button>
                          </form>

                          <div className="small muted">
                            {activePortfolio.paper_trading_disclaimer}
                          </div>

                          {activePortfolio.positions.length > 0 ? (
                            <details className="accordion">
                              <summary>
                                <span>
                                  Open Paper Positions ({activePortfolio.positions.length})
                                </span>
                                <span className="small muted">View holdings</span>
                              </summary>
                              <div className="accordion-body">
                                <div className="table-wrap">
                                  <table>
                                    <thead>
                                      <tr>
                                        <th>Ticker</th>
                                        <th>Qty</th>
                                        <th>Avg Price</th>
                                        <th>Market Value</th>
                                        <th>Unrealized P&amp;L</th>
                                      </tr>
                                    </thead>
                                    <tbody className="mono">
                                      {activePortfolio.positions.map((pos) => (
                                        <tr key={pos.instrument_id}>
                                          <td>{pos.ticker}</td>
                                          <td>{pos.quantity}</td>
                                          <td>{formatInr(pos.average_price)}</td>
                                          <td>{formatInr(pos.market_value)}</td>
                                          <td
                                            className={
                                              pos.unrealized_pnl >= 0
                                                ? "text-positive"
                                                : "text-negative"
                                            }
                                          >
                                            {formatInr(pos.unrealized_pnl)}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            </details>
                          ) : null}

                          {trades.length > 0 ? (
                            <details className="accordion">
                              <summary>
                                <span>Simulated Trade Ledger ({trades.length})</span>
                                <span className="small muted">View fills &amp; taxes</span>
                              </summary>
                              <div className="accordion-body">
                                <div className="table-wrap">
                                  <table>
                                    <thead>
                                      <tr>
                                        <th>Ticker</th>
                                        <th>Side</th>
                                        <th>Status</th>
                                        <th>Filled</th>
                                        <th>Exec Price</th>
                                        <th>Fees &amp; Taxes</th>
                                        <th>Note</th>
                                      </tr>
                                    </thead>
                                    <tbody className="small mono">
                                      {trades.slice(0, 10).map((t) => (
                                        <tr key={t.trade_id}>
                                          <td>{t.ticker}</td>
                                          <td>{t.side}</td>
                                          <td>{t.execution_status}</td>
                                          <td>
                                            {t.executed_quantity}/{t.requested_quantity}
                                          </td>
                                          <td>{formatInr(t.execution_price)}</td>
                                          <td>{formatInr(t.estimated_fees_and_taxes)}</td>
                                          <td style={{ fontFamily: "var(--font-sans)" }}>
                                            {sanitizeDisplayText(t.rejection_reason ?? "Simulated")}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            </details>
                          ) : null}
                        </>
                      ) : (
                        <LoadingPanel label="Loading paper portfolios..." />
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
