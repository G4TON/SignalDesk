import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Loader2,
  Radar,
  ShieldAlert,
  TrendingUp,
} from "lucide-react";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import type {
  ForecastOut,
  InstrumentOut,
  ScanCandidateOut,
  ScanCoverageOut,
  ScanResultOut,
} from "../types/api";
import {
  formatInteger,
  formatPct,
  formatSignedPct,
  formatTimestampIst,
} from "../utils/format";
import { sanitizeDisplayText } from "../utils/security";
import { EmptyStatePanel, ErrorBanner, LoadingPanel } from "./EmptyErrorState";

interface SectionScannerProps {
  instruments: InstrumentOut[];
  onInspectSignals: (instrumentId: string) => void;
  onInspectEvidence: (instrumentId: string) => void;
}

export function SectionScanner({
  instruments,
  onInspectSignals,
  onInspectEvidence,
}: SectionScannerProps) {
  const [horizon, setHorizon] = useState<"7D" | "30D" | "90D">("30D");
  const [universeFilter, setUniverseFilter] = useState("ALL");
  const [scanning, setScanning] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [error, setError] = useState<{ message: string; code?: string; requestId?: string | null } | null>(null);

  const [scans, setScans] = useState<ScanResultOut[]>([]);
  const [activeScan, setActiveScan] = useState<ScanResultOut | null>(null);
  const [coverageDetail, setCoverageDetail] = useState<ScanCoverageOut | null>(null);
  const [winnerForecast, setWinnerForecast] = useState<ForecastOut | null>(null);
  const [altForecast, setAltForecast] = useState<ForecastOut | null>(null);

  const sectors = useMemo(() => {
    const uniq = Array.from(new Set(instruments.map((i) => i.sector))).sort();
    return ["ALL", ...uniq];
  }, [instruments]);

  const loadScanDetails = useCallback(async (scan: ScanResultOut) => {
    setActiveScan(scan);
    try {
      const cov = await api.getScanCoverage(scan.scan_id);
      setCoverageDetail(cov);
    } catch {
      setCoverageDetail(scan.coverage);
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
    setWinnerForecast(wFct);
    setAltForecast(wFct && scan.risk_adjusted_alternative?.forecast_id === winnerFctId ? wFct : aFct);
  }, []);

  const fetchRecentScans = useCallback(async () => {
    setLoadingHistory(true);
    setError(null);
    try {
      const list = await api.listScans();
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
      if (err instanceof ApiError) {
        setError({ message: err.message, code: err.code, requestId: err.requestId });
      } else {
        setError({ message: "Failed to load scan history." });
      }
    } finally {
      setLoadingHistory(false);
    }
  }, [loadScanDetails]);

  useEffect(() => {
    void fetchRecentScans();
  }, [fetchRecentScans]);

  // Poll incomplete scans if backend returns PENDING or RUNNING
  useEffect(() => {
    if (!activeScan) return;
    if (activeScan.status !== "PENDING" && activeScan.status !== "RUNNING") return;

    const timer = window.setInterval(() => {
      void api
        .getScan(activeScan.scan_id)
        .then((updated) => {
          setActiveScan(updated);
          if (updated.status !== "PENDING" && updated.status !== "RUNNING") {
            void loadScanDetails(updated);
            void api.listScans().then(setScans).catch(() => {});
          }
        })
        .catch(() => {});
    }, 2000);
    return () => window.clearInterval(timer);
  }, [activeScan, loadScanDetails]);

  async function handleRunScan() {
    setScanning(true);
    setError(null);
    const idempotencyKey = `scan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      const result = await api.startScan(
        { forecast_horizon: horizon, universe_filter: universeFilter },
        idempotencyKey,
      );
      await loadScanDetails(result);
      const list = await api.listScans().catch(() => [result]);
      setScans(list);
    } catch (err) {
      if (err instanceof ApiError) {
        setError({ message: err.message, code: err.code, requestId: err.requestId });
      } else {
        setError({ message: "Stock scan could not be started." });
      }
    } finally {
      setScanning(false);
    }
  }

  const coverage = coverageDetail ?? activeScan?.coverage ?? null;
  const isCompleted = activeScan?.status === "COMPLETED";
  const isIncomplete =
    activeScan?.status === "PENDING" ||
    activeScan?.status === "RUNNING" ||
    activeScan?.status === "FAILED" ||
    activeScan?.status === "TIMED_OUT";

  function renderCandidateCard(
    title: string,
    candidate: ScanCandidateOut,
    forecast: ForecastOut | null,
    isWinner: boolean,
  ) {
    const riskAgent = forecast?.agent_debate.find((m) => m.authorized_role === "RISK");
    return (
      <article className="panel-elevated stack-md">
        <div className="split-row">
          <div>
            <span className={`badge ${isWinner ? "badge-positive" : "badge-info"}`}>
              <TrendingUp size={12} aria-hidden="true" />
              {title}
            </span>
            <h3 className="section-title" style={{ marginTop: 8 }}>
              {sanitizeDisplayText(candidate.company_name)} ({candidate.ticker})
            </h3>
            <div className="small muted">
              {candidate.instrument_id} · {sanitizeDisplayText(candidate.sector)} · Horizon{" "}
              {activeScan?.forecast_horizon}
            </div>
          </div>
          <div className="row-wrap">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => onInspectSignals(candidate.instrument_id)}
            >
              View Signal <ArrowRight size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onInspectEvidence(candidate.instrument_id)}
            >
              Inspect Evidence
            </button>
          </div>
        </div>

        <div className="metrics-grid">
          <div className="metric-tile">
            <div className="metric-label">Est. Net Return (Shrunk)</div>
            <div
              className={`metric-value mono ${(candidate.expected_net_return ?? 0) >= 0 ? "text-positive" : "text-negative"}`}
            >
              {formatSignedPct(candidate.expected_net_return)}
            </div>
          </div>
          <div className="metric-tile">
            <div className="metric-label">Potential Downside</div>
            <div className="metric-value mono text-negative">
              {formatSignedPct(candidate.downside_estimate)}
            </div>
          </div>
          <div className="metric-tile">
            <div className="metric-label">Forecast Uncertainty (σ)</div>
            <div className="metric-value mono">
              {forecast ? formatPct(forecast.forecast_uncertainty, 2) : "—"}
            </div>
          </div>
          <div className="metric-tile">
            <div className="metric-label">Risk-Adjusted Score</div>
            <div className="metric-value mono">
              {candidate.risk_adjusted_score !== null
                ? candidate.risk_adjusted_score.toFixed(2)
                : "—"}
            </div>
          </div>
          <div className="metric-tile">
            <div className="metric-label">Evidence Quality</div>
            <div className="metric-value mono">
              {forecast ? `${forecast.evidence_ids.length} verified source(s)` : "—"}
            </div>
          </div>
          <div className="metric-tile">
            <div className="metric-label">Prob. Positive</div>
            <div className="metric-value mono">
              {forecast ? formatPct(forecast.probability_positive, 0) : "—"}
            </div>
          </div>
        </div>

        {forecast ? (
          <div className="stack-sm small">
            <div>
              <strong>Plain-Language Summary:</strong>{" "}
              <span className="muted">{sanitizeDisplayText(forecast.simple_explanation)}</span>
            </div>
            <div>
              <strong>Calibration Notice:</strong>{" "}
              <span className="muted">{sanitizeDisplayText(forecast.calibration_notice)}</span>
            </div>
          </div>
        ) : null}

        {riskAgent && riskAgent.risk_flags.length > 0 ? (
          <div className="banner banner-warning small">
            <ShieldAlert size={16} className="text-warning" aria-hidden="true" style={{ flexShrink: 0 }} />
            <div className="stack-sm">
              <strong>Important Risks Identified ({riskAgent.agent_identity}):</strong>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {riskAgent.risk_flags.map((flag, idx) => (
                  <li key={idx}>{sanitizeDisplayText(flag)}</li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}
      </article>
    );
  }

  return (
    <section className="stack-md" aria-labelledby="scanner-heading">
      {/* Action Header */}
      <div className="panel stack-md">
        <div className="split-row">
          <div>
            <h2 id="scanner-heading" className="section-title">
              One-Click Automated Stock Scanner
            </h2>
            <p className="muted" style={{ margin: "4px 0 0" }}>
              Scans the eligible NSE/BSE universe using strictly verified Baseline disclosures,
              liquidity gates, and deterministic net-of-cost return estimates. Never implies
              guaranteed profit.
            </p>
          </div>
        </div>

        <div className="inline-form">
          <div className="field" style={{ minWidth: 140 }}>
            <label htmlFor="scan-horizon">Forecast Horizon</label>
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

          <div className="field" style={{ minWidth: 220 }}>
            <label htmlFor="scan-sector">Eligible Universe Filter</label>
            <select
              id="scan-sector"
              className="select"
              value={universeFilter}
              onChange={(e) => setUniverseFilter(e.target.value)}
              disabled={scanning}
            >
              {sectors.map((sec) => (
                <option key={sec} value={sec}>
                  {sec === "ALL" ? "ALL Eligible Sectors" : sec}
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
                Scanning Market Universe...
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
            <Loader2 size={16} aria-hidden="true" />
            <span>
              Executing live backend baseline scan ({horizon}, filter: {universeFilter}): verifying
              liquidity, halts/circuits, verified claims, and deterministic forecasts...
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
        <LoadingPanel label="Loading latest baseline scan results..." />
      ) : !activeScan ? (
        <EmptyStatePanel
          title="No baseline scans executed yet"
          description="Click FIND BEST OPPORTUNITY above to run the backend scanner across eligible Indian equities."
        />
      ) : (
        <div className="stack-md">
          {/* Scan Progress & Completion Status */}
          <div className="panel stack-md">
            <div className="split-row">
              <div className="row-wrap">
                <h3 className="card-title">Scan Status &amp; Universe Coverage</h3>
                {isCompleted ? (
                  <span className="badge badge-positive">
                    <CheckCircle2 size={12} aria-hidden="true" />
                    COMPLETED
                  </span>
                ) : (
                  <span className="badge badge-warning">
                    <Clock size={12} aria-hidden="true" />
                    INCOMPLETE ({activeScan.status})
                  </span>
                )}
                {activeScan.outcome_status ? (
                  <span
                    className={`badge ${
                      activeScan.outcome_status === "OPPORTUNITY_FOUND"
                        ? "badge-positive"
                        : activeScan.outcome_status === "NO_RELIABLE_OPPORTUNITY"
                          ? "badge-warning"
                          : "badge-negative"
                    }`}
                  >
                    {activeScan.outcome_status}
                  </span>
                ) : null}
              </div>

              {scans.length > 1 ? (
                <div className="row-wrap small">
                  <label htmlFor="scan-history-select" className="muted">
                    Recent Scans:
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

            {isIncomplete ? (
              <div className="banner banner-warning" role="status">
                <AlertTriangle size={18} className="text-warning" aria-hidden="true" />
                <div>
                  <strong>Incomplete Scan ({activeScan.status})</strong>
                  <div className="small">
                    This scan has not completed cleanly. Partial or failed scans are never
                    presented as verified investment opportunities.
                  </div>
                </div>
              </div>
            ) : null}

            {coverage ? (
              <>
                <div className="metrics-grid">
                  <div className="metric-tile">
                    <div className="metric-label">Eligible Universe</div>
                    <div className="metric-value mono">{formatInteger(coverage.total_eligible)}</div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Stocks Considered</div>
                    <div className="metric-value mono">{formatInteger(coverage.scanned_count)}</div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Successfully Analyzed</div>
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
                  <div className="metric-tile">
                    <div className="metric-label">Started</div>
                    <div className="metric-value small mono">
                      {formatTimestampIst(activeScan.started_at)}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Completed</div>
                    <div className="metric-value small mono">
                      {activeScan.completed_at
                        ? formatTimestampIst(activeScan.completed_at)
                        : "In progress / incomplete"}
                    </div>
                  </div>
                </div>

                <div className="grid-2 small">
                  <div className="panel-elevated stack-sm">
                    <strong>Reasons for Ranking</strong>
                    <div className="muted">{sanitizeDisplayText(coverage.ranking_criteria)}</div>
                  </div>
                  <div className="panel-elevated stack-sm">
                    <strong>Coverage &amp; Risk Summary</strong>
                    <div className="muted">{sanitizeDisplayText(coverage.risk_summary)}</div>
                  </div>
                </div>

                {Object.keys(coverage.exclusion_reasons).length > 0 ? (
                  <div className="row-wrap small">
                    <strong>Exclusion Breakdown:</strong>
                    {Object.entries(coverage.exclusion_reasons).map(([reason, count]) => (
                      <span key={reason} className="badge badge-warning mono">
                        {reason}: {count}
                      </span>
                    ))}
                  </div>
                ) : null}
              </>
            ) : null}
          </div>

          {/* Outcome: NO_RELIABLE_OPPORTUNITY vs OPPORTUNITY_FOUND */}
          {isCompleted && activeScan.outcome_status === "NO_RELIABLE_OPPORTUNITY" ? (
            <div className="banner banner-warning" role="status">
              <AlertTriangle size={20} className="text-warning" aria-hidden="true" style={{ flexShrink: 0 }} />
              <div className="stack-sm">
                <strong>NO_RELIABLE_OPPORTUNITY</strong>
                <p style={{ margin: 0 }}>
                  No stock in the scanned universe met the verified evidence, liquidity, and
                  minimum net-return thresholds for {activeScan.forecast_horizon}. SignalDesk AI
                  never invents a winning stock when criteria are not met.
                </p>
              </div>
            </div>
          ) : null}

          {isCompleted && activeScan.outcome_status === "OPPORTUNITY_FOUND" && activeScan.winner ? (
            <div className="grid-2">
              {renderCandidateCard(
                "Highest Model-Estimated Return",
                activeScan.winner,
                winnerForecast,
                true,
              )}
              {activeScan.risk_adjusted_alternative ? (
                renderCandidateCard(
                  activeScan.risk_adjusted_alternative.instrument_id ===
                    activeScan.winner.instrument_id
                    ? "Best Risk-Adjusted Alternative (Same Top Candidate)"
                    : "Best Risk-Adjusted Alternative",
                  activeScan.risk_adjusted_alternative,
                  altForecast,
                  false,
                )
              ) : (
                <EmptyStatePanel
                  title="No Distinct Risk-Adjusted Alternative"
                  description="Only one qualifying candidate cleared all baseline gates in this scan."
                />
              )}
            </div>
          ) : null}

          {/* Expandable Candidate & Data Freshness Table */}
          <details className="accordion">
            <summary>
              <span>
                Candidate Coverage &amp; Market Data Freshness ({activeScan.candidates.length}{" "}
                instruments)
              </span>
              <span className="small muted">Expand technical table</span>
            </summary>
            <div className="accordion-body">
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Ticker</th>
                      <th>Company</th>
                      <th>Sector</th>
                      <th>Status</th>
                      <th>Est. Net Return</th>
                      <th>Downside</th>
                      <th>Risk-Adj Score</th>
                      <th>Data Timestamp</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeScan.candidates.map((cand) => {
                      const ts = coverage?.data_timestamps?.[cand.ticker];
                      return (
                        <tr key={cand.instrument_id}>
                          <td className="mono">
                            <strong>{cand.ticker}</strong>
                          </td>
                          <td>{sanitizeDisplayText(cand.company_name)}</td>
                          <td className="small muted">{sanitizeDisplayText(cand.sector)}</td>
                          <td>
                            {cand.excluded ? (
                              <span className="badge badge-warning">
                                EXCLUDED: {cand.exclusion_reason ?? "UNKNOWN"}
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
      )}
    </section>
  );
}
