import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Loader2, Radar } from "lucide-react";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import type {
  ForecastOut,
  InstrumentOut,
  ScanCoverageOut,
  ScanResultOut,
} from "../types/api";
import type { AppLanguage } from "../utils/beginnerGuide";
import {
  formatInteger,
  formatSignedPct,
  formatTimestampIst,
} from "../utils/format";
import { sanitizeDisplayText } from "../utils/security";
import { EmptyStatePanel, ErrorBanner, LoadingPanel } from "./EmptyErrorState";
import { ScanCandidateCard } from "./scanner/ScanCandidateCard";

interface SectionScannerProps {
  instruments: InstrumentOut[];
  onInspectSignals: (instrumentId: string) => void;
  onInspectEvidence: (instrumentId: string) => void;
  language?: AppLanguage;
}

/**
 * Section A — One-click baseline stock scanner with coverage transparency,
 * exclusion reasons, and honest NO_RELIABLE_OPPORTUNITY handling.
 */
export function SectionScanner({
  instruments,
  onInspectSignals,
  onInspectEvidence,
  language = "en",
}: SectionScannerProps) {
  const [horizon, setHorizon] = useState<"7D" | "30D" | "90D">("30D");
  const [universeFilter, setUniverseFilter] = useState("ALL");
  const [scanning, setScanning] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [error, setError] = useState<{
    message: string;
    code?: string;
    requestId?: string | null;
  } | null>(null);

  const [scans, setScans] = useState<ScanResultOut[]>([]);
  const [activeScan, setActiveScan] = useState<ScanResultOut | null>(null);
  const [coverageDetail, setCoverageDetail] = useState<ScanCoverageOut | null>(null);
  const [winnerForecast, setWinnerForecast] = useState<ForecastOut | null>(null);
  const [altForecast, setAltForecast] = useState<ForecastOut | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const sectors = useMemo(() => {
    const uniq = Array.from(new Set(instruments.map((i) => i.sector))).sort();
    return ["ALL", ...uniq];
  }, [instruments]);

  const loadScanDetails = useCallback(async (scan: ScanResultOut) => {
    if (!mountedRef.current) return;
    setActiveScan(scan);
    // Avoid redundant coverage fetch when ScanResultOut already embeds coverage
    if (scan.coverage) {
      setCoverageDetail(scan.coverage);
    } else {
      const cov = await api.getScanCoverage(scan.scan_id).catch(() => null);
      if (mountedRef.current) setCoverageDetail(cov);
    }

    const winnerFctId = scan.winner?.forecast_id ?? null;
    const altFctId =
      scan.risk_adjusted_alternative?.forecast_id &&
      scan.risk_adjusted_alternative.forecast_id !== winnerFctId
        ? scan.risk_adjusted_alternative.forecast_id
        : null;

    const [wFct, aFct] = await Promise.all([
      winnerFctId ? api.getForecast(winnerFctId).catch(() => null) : Promise.resolve(null),
      altFctId ? api.getForecast(altFctId).catch(() => null) : Promise.resolve(null),
    ]);
    if (!mountedRef.current) return;
    setWinnerForecast(wFct);
    setAltForecast(
      wFct && scan.risk_adjusted_alternative?.forecast_id === winnerFctId ? wFct : aFct,
    );
  }, []);

  const fetchRecentScans = useCallback(async () => {
    setLoadingHistory(true);
    setError(null);
    try {
      const list = await api.listScans();
      if (!mountedRef.current) return;
      setScans(list);
      if (list[0]) {
        await loadScanDetails(list[0]);
      } else {
        setActiveScan(null);
        setCoverageDetail(null);
        setWinnerForecast(null);
        setAltForecast(null);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError) {
        setError({ message: err.message, code: err.code, requestId: err.requestId });
      } else {
        setError({ message: "Failed to load scan history." });
      }
    } finally {
      if (mountedRef.current) setLoadingHistory(false);
    }
  }, [loadScanDetails]);

  useEffect(() => {
    void fetchRecentScans();
  }, [fetchRecentScans]);

  useEffect(() => {
    if (!activeScan) return;
    if (activeScan.status !== "PENDING" && activeScan.status !== "RUNNING") return;

    const timer = window.setInterval(() => {
      void api
        .getScan(activeScan.scan_id)
        .then((updated) => {
          if (!mountedRef.current) return;
          setActiveScan(updated);
          if (updated.status !== "PENDING" && updated.status !== "RUNNING") {
            void loadScanDetails(updated);
            void api.listScans().then((l) => {
              if (mountedRef.current) setScans(l);
            }).catch(() => {});
          }
        })
        .catch(() => {});
    }, 2000);
    return () => window.clearInterval(timer);
  }, [activeScan, loadScanDetails]);

  async function handleRunScan() {
    setScanning(true);
    setError(null);
    const idempotencyKey =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `scan-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      const result = await api.startScan(
        { forecast_horizon: horizon, universe_filter: universeFilter },
        idempotencyKey,
      );
      if (!mountedRef.current) return;
      await loadScanDetails(result);
      const list = await api.listScans().catch(() => [result]);
      if (mountedRef.current) setScans(list);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError) {
        setError({ message: err.message, code: err.code, requestId: err.requestId });
      } else {
        setError({ message: "Stock scan could not be started." });
      }
    } finally {
      if (mountedRef.current) setScanning(false);
    }
  }

  const coverage = coverageDetail ?? activeScan?.coverage ?? null;
  const isCompleted = activeScan?.status === "COMPLETED";
  const isIncomplete =
    activeScan?.status === "PENDING" ||
    activeScan?.status === "RUNNING" ||
    activeScan?.status === "FAILED" ||
    activeScan?.status === "TIMED_OUT";

  return (
    <section className="stack-md" aria-labelledby="scanner-heading">
      <div className="panel stack-md">
        <div className="split-row">
          <div>
            <h2 id="scanner-heading" className="section-title">
              Find Best Opportunity
            </h2>
            <p className="small muted" style={{ margin: "4px 0 0" }}>
              One-click scan across verified NSE/BSE stocks. Estimates only, never guaranteed.
            </p>
          </div>
          {scans.length > 1 && activeScan ? (
            <div className="row-wrap small">
              <label htmlFor="scan-history-select" className="muted">
                History:
              </label>
              <select
                id="scan-history-select"
                className="select"
                style={{ width: "auto" }}
                value={activeScan.scan_id}
                onChange={(e) => {
                  const found = scans.find((s) => s.scan_id === e.target.value);
                  if (found) void loadScanDetails(found);
                }}
              >
                {scans.map((s) => (
                  <option key={s.scan_id} value={s.scan_id}>
                    {formatTimestampIst(s.started_at)} · {s.forecast_horizon} ·{" "}
                    {s.outcome_status ?? s.status}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>

        <div className="inline-form">
          <div className="field" style={{ minWidth: 130 }}>
            <label htmlFor="scan-horizon">Horizon</label>
            <select
              id="scan-horizon"
              className="select"
              value={horizon}
              onChange={(e) => setHorizon(e.target.value as "7D" | "30D" | "90D")}
              disabled={scanning}
            >
              <option value="7D">7 Days (7D)</option>
              <option value="30D">30 Days (30D)</option>
              <option value="90D">90 Days (90D)</option>
            </select>
          </div>

          <div className="field" style={{ minWidth: 210 }}>
            <label htmlFor="scan-sector">Sector</label>
            <select
              id="scan-sector"
              className="select"
              value={universeFilter}
              onChange={(e) => setUniverseFilter(e.target.value)}
              disabled={scanning}
            >
              {sectors.map((sec) => (
                <option key={sec} value={sec}>
                  {sec === "ALL" ? "All Sectors" : sec}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            className="btn btn-primary btn-lg"
            onClick={() => void handleRunScan()}
            disabled={scanning}
          >
            {scanning ? (
              <>
                <Loader2 size={17} aria-hidden="true" />
                Scanning...
              </>
            ) : (
              <>
                <Radar size={17} aria-hidden="true" />
                FIND BEST OPPORTUNITY
              </>
            )}
          </button>
        </div>

        {scanning ? (
          <div className="banner banner-info small" role="status" aria-live="polite">
            <Loader2 size={15} aria-hidden="true" />
            <span>
              Checking liquidity, market halts, verified news, and forecasts across eligible
              stocks...
            </span>
          </div>
        ) : null}
      </div>

      {error ? (
        <ErrorBanner
          title="Scan Request Failed"
          message={error.message}
          code={error.code}
          requestId={error.requestId}
          onRetry={fetchRecentScans}
        />
      ) : null}

      {loadingHistory && !activeScan ? (
        <LoadingPanel label="Loading latest scan..." />
      ) : !activeScan ? (
        <EmptyStatePanel
          title="Ready to scan"
          description="Click FIND BEST OPPORTUNITY to rank eligible NSE stocks."
        />
      ) : (
        <div className="stack-md">
          {isIncomplete ? (
            <div className="banner banner-warning" role="status">
              <AlertTriangle size={18} className="text-warning" aria-hidden="true" />
              <div>
                <strong>Incomplete Scan ({activeScan.status})</strong>
                <div className="small">
                  Scan did not complete cleanly. Partial results are not shown as opportunities.
                </div>
              </div>
            </div>
          ) : null}

          {isCompleted && activeScan.outcome_status === "NO_RELIABLE_OPPORTUNITY" ? (
            <div className="banner banner-warning" role="status">
              <AlertTriangle
                size={20}
                className="text-warning"
                aria-hidden="true"
                style={{ flexShrink: 0 }}
              />
              <div>
                <strong>NO_RELIABLE_OPPORTUNITY</strong>
                <div className="small">
                  No stock in the scanned universe met the verified evidence, liquidity, and minimum
                  net-return thresholds for {activeScan.forecast_horizon}.
                </div>
              </div>
            </div>
          ) : null}

          {isCompleted && activeScan.outcome_status === "OPPORTUNITY_FOUND" && activeScan.winner ? (
            <div className="grid-2">
              <ScanCandidateCard
                title="Highest Estimated Return"
                forecastHorizon={activeScan.forecast_horizon}
                candidate={activeScan.winner}
                forecast={winnerForecast}
                isWinner={true}
                language={language}
                onInspectSignals={onInspectSignals}
                onInspectEvidence={onInspectEvidence}
              />
              {activeScan.risk_adjusted_alternative ? (
                <ScanCandidateCard
                  title={
                    activeScan.risk_adjusted_alternative.instrument_id ===
                    activeScan.winner.instrument_id
                      ? "Best Risk-Adjusted (Same Pick)"
                      : "Best Risk-Adjusted Alternative"
                  }
                  forecastHorizon={activeScan.forecast_horizon}
                  candidate={activeScan.risk_adjusted_alternative}
                  forecast={altForecast}
                  isWinner={false}
                  language={language}
                  onInspectSignals={onInspectSignals}
                  onInspectEvidence={onInspectEvidence}
                />
              ) : (
                <EmptyStatePanel
                  title="Single Qualifying Pick"
                  description="Only one stock passed all baseline risk and evidence filters."
                />
              )}
            </div>
          ) : null}

          {coverage ? (
            <div className="panel stack-sm">
              <div className="split-row">
                <div className="row-wrap">
                  <strong className="small">Scan Coverage</strong>
                  {isCompleted ? (
                    <span className="badge badge-positive">
                      <CheckCircle2 size={12} aria-hidden="true" />
                      COMPLETED
                    </span>
                  ) : (
                    <span className="badge badge-warning">
                      <Clock size={12} aria-hidden="true" />
                      {activeScan.status}
                    </span>
                  )}
                  {activeScan.outcome_status ? (
                    <span className="badge badge-neutral">{activeScan.outcome_status}</span>
                  ) : null}
                </div>
                <span className="small mono muted">
                  Updated {formatTimestampIst(activeScan.completed_at ?? activeScan.started_at)}
                </span>
              </div>

              <div className="hero-strip">
                <div className="metric-tile">
                  <div className="metric-label">Eligible</div>
                  <div className="metric-value mono">{formatInteger(coverage.total_eligible)}</div>
                </div>
                <div className="metric-tile">
                  <div className="metric-label">Considered</div>
                  <div className="metric-value mono">{formatInteger(coverage.scanned_count)}</div>
                </div>
                <div className="metric-tile">
                  <div className="metric-label">Analyzed</div>
                  <div className="metric-value mono text-positive">
                    {formatInteger(coverage.analyzed_count)}
                  </div>
                </div>
                <div className="metric-tile">
                  <div className="metric-label">Excluded</div>
                  <div className="metric-value mono text-warning">
                    {formatInteger(coverage.excluded_count)}
                  </div>
                </div>
              </div>

              {Object.keys(coverage.exclusion_reasons).length > 0 ? (
                <div className="row-wrap small">
                  <span className="muted">Excluded for:</span>
                  {Object.entries(coverage.exclusion_reasons).map(([reason, count]) => (
                    <span key={reason} className="badge badge-warning mono">
                      {reason}: {count}
                    </span>
                  ))}
                </div>
              ) : null}

              <details className="accordion">
                <summary>
                  <span>
                    All Scanned Stocks &amp; Ranking Rules ({activeScan.candidates.length})
                  </span>
                  <span className="small muted">Expand details</span>
                </summary>
                <div className="accordion-body stack-md">
                  <div className="grid-2 small muted">
                    <div>
                      <strong>Ranking Criteria:</strong>{" "}
                      {sanitizeDisplayText(coverage.ranking_criteria)}
                    </div>
                    <div>
                      <strong>Risk Summary:</strong> {sanitizeDisplayText(coverage.risk_summary)}
                    </div>
                  </div>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Ticker</th>
                          <th>Company</th>
                          <th>Status</th>
                          <th>Est. Net</th>
                          <th>Downside</th>
                          <th>Risk-Adj</th>
                          <th>Data Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeScan.candidates.map((cand) => {
                          const ts = coverage.data_timestamps?.[cand.ticker];
                          return (
                            <tr key={cand.instrument_id}>
                              <td className="mono">
                                <strong>{cand.ticker}</strong>
                              </td>
                              <td>{sanitizeDisplayText(cand.company_name)}</td>
                              <td>
                                {cand.excluded ? (
                                  <span className="badge badge-warning">
                                    {cand.exclusion_reason ?? "EXCLUDED"}
                                  </span>
                                ) : (
                                  <span className="badge badge-positive">ANALYZED</span>
                                )}
                              </td>
                              <td className="mono">
                                {cand.expected_net_return !== null
                                  ? formatSignedPct(cand.expected_net_return)
                                  : "—"}
                              </td>
                              <td className="mono text-negative">
                                {cand.downside_estimate !== null
                                  ? formatSignedPct(cand.downside_estimate)
                                  : "—"}
                              </td>
                              <td className="mono">
                                {cand.risk_adjusted_score !== null
                                  ? cand.risk_adjusted_score.toFixed(2)
                                  : "—"}
                              </td>
                              <td className="small mono muted">
                                {ts ? formatTimestampIst(ts) : "—"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </details>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
