import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, RefreshCw, ShieldAlert } from "lucide-react";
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
  UserPublic,
} from "../types/api";
import {
  BEGINNER_GLOSSARY,
  buildSignalVoiceBrief,
  PLAIN_STATE_HINTS,
  type AppLanguage,
} from "../utils/beginnerGuide";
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
import { VoiceBriefingButton } from "./VoiceBriefingButton";
import { PaperTradingPanel } from "./signals/PaperTradingPanel";
import { SignalRulesAccordion } from "./signals/SignalRulesAccordion";

interface SectionSignalsProps {
  instruments: InstrumentOut[];
  selectedInstrumentId: string;
  onSelectInstrument: (instrumentId: string) => void;
  onInspectEvidence: (instrumentId: string) => void;
  user: UserPublic | null;
  onOpenAuth: () => void;
  reliability: ModelReliabilityResponse | null;
  language?: AppLanguage;
}

/**
 * Section B — Backend-driven BUY/SELL signals, INR price projections,
 * position sizing, and manual paper trading.
 */
export function SectionSignals({
  instruments,
  selectedInstrumentId,
  onSelectInstrument,
  onInspectEvidence,
  user,
  onOpenAuth,
  reliability,
  language = "en",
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

  const [rerunHorizon, setRerunHorizon] = useState<"7D" | "30D" | "90D">("30D");
  const [rerunDef, setRerunDef] = useState<ReturnDefinition>("TOTAL_RETURN");
  const [rerunning, setRerunning] = useState(false);
  const [rerunError, setRerunError] = useState<string | null>(null);

  const [portfolios, setPortfolios] = useState<PaperPortfolioOut[]>([]);
  const [selectedPortfolioId, setSelectedPortfolioId] = useState<string>("");
  const [trades, setTrades] = useState<PaperTradeOut[]>([]);
  const signalsReqIdRef = useRef(0);

  const fetchSignals = useCallback(async () => {
    const reqId = ++signalsReqIdRef.current;
    setLoadingSignals(true);
    setSignalsError(null);
    try {
      const list = await api.listSignals({
        run_scope: scopeFilter === "ALL" ? undefined : scopeFilter,
        instrument_id: instrumentFilter === "ALL" ? undefined : instrumentFilter,
      });
      if (reqId !== signalsReqIdRef.current) return;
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
      if (reqId !== signalsReqIdRef.current) return;
      setSignalsError(
        err instanceof ApiError ? err.message : "Unable to fetch signals from backend.",
      );
    } finally {
      if (reqId === signalsReqIdRef.current) setLoadingSignals(false);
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

  // Fetch forecast and latest snapshot only when selected signal changes
  useEffect(() => {
    if (!selectedSignal) {
      setForecast(null);
      setMarketData(null);
      return;
    }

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
  }, [selectedSignal?.signal_id, selectedSignal?.forecast_id, selectedSignal?.instrument_id]);

  // Fetch user portfolios once on auth change (decoupled from signal row clicks)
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
      const targetPid =
        selectedPortfolioId && list.some((p) => p.portfolio_id === selectedPortfolioId)
          ? selectedPortfolioId
          : list[0]?.portfolio_id ?? "";
      setSelectedPortfolioId(targetPid);
      if (targetPid) {
        const t = await api.listPortfolioTrades(targetPid);
        setTrades(t);
      }
    } catch {
      // Keep UI usable
    }
  }, [user, selectedPortfolioId]);

  useEffect(() => {
    void loadPortfolios();
  }, [user]);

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

  const activePortfolio =
    portfolios.find((p) => p.portfolio_id === selectedPortfolioId) ?? portfolios[0] ?? null;

  const finalPoint =
    forecast && forecast.projected_series.length > 0
      ? forecast.projected_series[forecast.projected_series.length - 1] ?? null
      : null;

  const totalCostPct = forecast?.transaction_cost_assumptions?.total_round_trip_cost_pct ?? null;
  const signalExpired = selectedSignal ? isTimestampExpired(selectedSignal.forecast_expiry) : false;

  return (
    <section className="stack-md" aria-labelledby="signals-heading">
      {reliability?.signals_suspended ? (
        <div className="banner banner-warning" role="alert">
          <ShieldAlert size={18} className="text-warning" aria-hidden="true" />
          <div>
            <strong>Signals Paused (Reliability Guard)</strong>
            <div className="small">
              {sanitizeDisplayText(
                reliability.suspension_reason ?? "Signals are held in WAIT.",
              )}
            </div>
          </div>
        </div>
      ) : null}

      <div className="panel stack-sm">
        <div className="split-row">
          <div>
            <h2 id="signals-heading" className="section-title">
              Buy / Sell Signals
            </h2>
            <p className="small muted" style={{ margin: "2px 0 0" }}>
              Clear entry, target, stop-loss, and paper-trade sizing. Never auto-buys.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void fetchSignals()}>
            <RefreshCw size={13} aria-hidden="true" />
            Refresh
          </button>
        </div>

        <div className="inline-form">
          <div className="field" style={{ minWidth: 160 }}>
            <label htmlFor="sig-scope-filter">Scope</label>
            <select
              id="sig-scope-filter"
              className="select"
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value as "ALL" | RunScope)}
            >
              <option value="ALL">All Scopes</option>
              <option value="BASELINE">BASELINE (Verified)</option>
              <option value="SCENARIO">SCENARIO (What-If)</option>
            </select>
          </div>

          <div className="field" style={{ minWidth: 210 }}>
            <label htmlFor="sig-inst-filter">Stock</label>
            <select
              id="sig-inst-filter"
              className="select"
              value={instrumentFilter}
              onChange={(e) => {
                setInstrumentFilter(e.target.value);
                if (e.target.value !== "ALL") onSelectInstrument(e.target.value);
              }}
            >
              <option value="ALL">All Stocks</option>
              {instruments.map((inst) => (
                <option key={inst.instrument_id} value={inst.instrument_id}>
                  {inst.ticker} — {inst.company_name}
                </option>
              ))}
            </select>
          </div>

          <div className="field" style={{ minWidth: 110 }}>
            <label htmlFor="rerun-horizon">Horizon</label>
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

          <div className="field" style={{ minWidth: 145 }}>
            <label htmlFor="rerun-def">Return Type</label>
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
              ? "Analyzing..."
              : `Analyze ${selectedSignal?.ticker ?? selectedInstrument?.ticker ?? "Stock"}`}
          </button>
        </div>

        {rerunError ? <ErrorBanner title="Analysis Failed" message={rerunError} /> : null}
      </div>

      {signalsError ? (
        <ErrorBanner title="Signals Unavailable" message={signalsError} onRetry={fetchSignals} />
      ) : null}

      {loadingSignals ? (
        <LoadingPanel label="Loading signals..." />
      ) : signals.length === 0 ? (
        <EmptyStatePanel
          title="No signals yet"
          description="Click Analyze above or run Find Best Opportunity to generate signals."
        />
      ) : (
        <div className="stack-md">
          <div className="panel stack-sm">
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Stock</th>
                    <th>Scope</th>
                    <th>Signal</th>
                    <th>Entry Band</th>
                    <th>Target</th>
                    <th>Stop / Risk</th>
                    <th>Net Return</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {signals.map((sig) => {
                    const isSelected = sig.signal_id === selectedSignal?.signal_id;
                    return (
                      <tr
                        key={sig.signal_id}
                        style={
                          isSelected ? { background: "rgba(56, 189, 248, 0.08)" } : undefined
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
                        <td className="mono text-positive">{formatInr(sig.profit_target)}</td>
                        <td className="mono text-negative">{formatInr(sig.risk_threshold)}</td>
                        <td
                          className={`mono ${sig.estimated_net_return >= 0 ? "text-positive" : "text-negative"}`}
                        >
                          {formatSignedPct(sig.estimated_net_return)}
                        </td>
                        <td>
                          <button
                            type="button"
                            className={`btn btn-sm ${isSelected ? "btn-primary" : ""}`}
                            onClick={() => setSelectedSignalId(sig.signal_id)}
                          >
                            {isSelected ? "Selected" : "View"}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {selectedSignal ? (
            <div className="stack-md">
              {selectedSignal.run_scope === "SCENARIO" ? (
                <div className="banner banner-scenario small" role="status">
                  <AlertTriangle size={16} className="text-scenario" aria-hidden="true" />
                  <span>
                    <strong>What-If Scenario Signal:</strong> Based on user assumptions/shocks, not
                    verified baseline market data.
                  </span>
                </div>
              ) : null}

              {signalExpired || selectedSignal.state === "EXPIRED" ? (
                <div className="banner banner-warning small" role="status">
                  <AlertTriangle size={16} className="text-warning" aria-hidden="true" />
                  <span>
                    <strong>Expired Signal:</strong> Valid until{" "}
                    {formatTimestampIst(selectedSignal.forecast_expiry)}. Click Analyze to refresh.
                  </span>
                </div>
              ) : null}

              {selectedSignal.recheck_reason ? (
                <div className="banner banner-warning small" role="status">
                  <AlertTriangle size={16} className="text-warning" aria-hidden="true" />
                  <span>{sanitizeDisplayText(selectedSignal.recheck_reason)}</span>
                </div>
              ) : null}

              {detailError ? (
                <ErrorBanner title="Market Data / Forecast Error" message={detailError} />
              ) : null}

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
                    <div className="small muted" style={{ marginTop: 4 }}>
                      {PLAIN_STATE_HINTS[language][selectedSignal.state]}{" "}
                      <span className="mono">
                        ({selectedSignal.instrument_id} ·{" "}
                        {marketData?.exchange ?? selectedInstrument?.exchange ?? "NSE"} · ISIN{" "}
                        {marketData?.isin ?? selectedInstrument?.isin ?? "—"})
                      </span>
                    </div>
                  </div>
                  <div className="row-wrap">
                    <VoiceBriefingButton
                      text={buildSignalVoiceBrief(
                        selectedSignal,
                        selectedInstrument?.company_name,
                        forecast,
                        language,
                      )}
                      language={language}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onInspectEvidence(selectedSignal.instrument_id)}
                    >
                      See Evidence <ArrowRight size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {marketData?.is_cached_fallback ? (
                  <div className="banner banner-warning small" role="status">
                    <AlertTriangle size={15} className="text-warning" aria-hidden="true" />
                    <span>
                      <strong>Cached Snapshot Fallback:</strong> Shown price is from{" "}
                      {marketData.provider} ({formatFreshness(marketData.data_freshness_seconds)}),
                      not live exchange streaming.
                    </span>
                  </div>
                ) : null}

                {(marketData?.is_halted || marketData?.circuit_limit_hit) ? (
                  <div className="banner banner-danger small" role="alert">
                    <ShieldAlert size={15} className="text-negative" aria-hidden="true" />
                    <span>Trading halt or circuit limit active on {selectedSignal.ticker}.</span>
                  </div>
                ) : null}

                <div className="hero-strip">
                  <div className="kpi-card">
                    <div className="kpi-label">Latest Price</div>
                    <div className="kpi-value mono">
                      {marketData
                        ? formatInr(marketData.raw_price)
                        : forecast
                          ? formatInr(forecast.starting_price)
                          : "—"}
                    </div>
                    <div className="kpi-sub">
                      {marketData ? marketData.market_session_status : "Snapshot"} ·{" "}
                      {formatTimestampIst(marketData?.event_time ?? forecast?.price_timestamp)}
                    </div>
                  </div>

                  <div className="kpi-card">
                    <div className="kpi-label">Buy Zone</div>
                    <div className="kpi-value mono" style={{ fontSize: 15 }}>
                      {formatInr(selectedSignal.eligible_entry_min)} –{" "}
                      {formatInr(selectedSignal.eligible_entry_max)}
                    </div>
                    <div className="kpi-sub">
                      Expires {formatTimestampIst(selectedSignal.forecast_expiry)}
                    </div>
                  </div>

                  <div className="kpi-card">
                    <div className="kpi-label">Profit Target</div>
                    <div className="kpi-value mono text-positive">
                      {formatInr(selectedSignal.profit_target)}
                    </div>
                    <div className="kpi-sub">
                      Net Est. {formatSignedPct(selectedSignal.estimated_net_return)}
                    </div>
                  </div>

                  <div className="kpi-card">
                    <div className="kpi-label">Risk Stop</div>
                    <div className="kpi-value mono text-negative">
                      {formatInr(selectedSignal.risk_threshold)}
                    </div>
                    <div className="kpi-sub">
                      Downside {forecast ? formatSignedPct(forecast.downside_estimate) : "—"}
                    </div>
                  </div>

                  <div className="kpi-card">
                    <div className="kpi-label">Max Paper Qty</div>
                    <div className="kpi-value mono">
                      {formatInteger(selectedSignal.estimated_quantity)} shares
                    </div>
                    <div className="kpi-sub">
                      Costs {totalCostPct !== null ? formatPct(totalCostPct, 2) : "—"}
                    </div>
                  </div>
                </div>
              </div>

              {detailLoading ? (
                <LoadingPanel label="Loading forecast chart..." />
              ) : (
                <PriceForecastChart forecast={forecast} marketData={marketData} />
              )}

              <div className="grid-2">
                <div className="panel stack-md">
                  <h4 className="card-title">Forecast &amp; Position Breakdown</h4>
                  <div className="metrics-grid">
                    <div className="metric-tile">
                      <div className="metric-label">Central Target</div>
                      <div className="metric-value mono">
                        {finalPoint
                          ? formatInr(finalPoint.central_price)
                          : forecast
                            ? formatSignedPct(forecast.central_estimate)
                            : "—"}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Forecast Band</div>
                      <div className="metric-value small mono">
                        {finalPoint
                          ? `${formatInr(finalPoint.lower_price)} – ${formatInr(finalPoint.upper_price)}`
                          : "—"}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Gross / Net Return</div>
                      <div className="metric-value small mono">
                        {formatSignedPct(selectedSignal.estimated_gross_return)} /{" "}
                        {formatSignedPct(selectedSignal.estimated_net_return)}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Virtual Capital</div>
                      <div className="metric-value small mono">
                        {activePortfolio ? formatInr(activePortfolio.initial_capital) : "Sign in"}
                      </div>
                    </div>
                  </div>

                  <SignalRulesAccordion
                    signal={selectedSignal}
                    forecast={forecast}
                    onTransitioned={(updated) => {
                      setSignals((prev) =>
                        prev.map((s) => (s.signal_id === updated.signal_id ? updated : s)),
                      );
                    }}
                  />

                  <details className="accordion">
                    <summary>
                      <span>{BEGINNER_GLOSSARY[language].heading}</span>
                      <span className="small muted">{BEGINNER_GLOSSARY[language].expandLabel}</span>
                    </summary>
                    <div className="accordion-body stack-sm small">
                      {BEGINNER_GLOSSARY[language].items.map((item) => (
                        <div key={item.term}>
                          <strong>{item.term}:</strong>{" "}
                          <span className="muted">{item.meaning}</span>
                        </div>
                      ))}
                    </div>
                  </details>
                </div>

                <PaperTradingPanel
                  user={user}
                  selectedSignal={selectedSignal}
                  portfolios={portfolios}
                  selectedPortfolioId={selectedPortfolioId}
                  trades={trades}
                  onSelectPortfolio={(pid) => void handleSelectPortfolio(pid)}
                  onTradeSubmitted={loadPortfolios}
                  onOpenAuth={onOpenAuth}
                />
              </div>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
