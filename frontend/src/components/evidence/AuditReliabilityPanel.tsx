import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { CheckCircle2, RefreshCw, ShieldCheck } from "lucide-react";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
import { useLanguage } from "../../context/LanguageContext";
import type {
  AuditHistoryResponse,
  ForecastOut,
  ModelReliabilityResponse,
  UserPublic,
} from "../../types/api";
import { formatPct, formatTimestampIst } from "../../utils/format";
import { ErrorBanner, LoadingPanel } from "../EmptyErrorState";

interface AuditReliabilityPanelProps {
  user: UserPublic | null;
  baselineForecast: ForecastOut | null;
  reliability: ModelReliabilityResponse | null;
  onRefreshReliability: () => void;
}

/**
 * Lazily loads model reliability metrics, out-of-sample evaluation,
 * user confirmation history, and the tamper-evident SHA-256 audit ledger.
 */
export function AuditReliabilityPanel({
  user,
  baselineForecast,
  reliability,
  onRefreshReliability,
}: AuditReliabilityPanelProps) {
  const { t } = useLanguage();
  const [auditHistory, setAuditHistory] = useState<AuditHistoryResponse | null>(null);
  const [auditLoading, setAuditLoading] = useState(true);
  const [auditError, setAuditError] = useState<string | null>(null);

  const [evalPrice, setEvalPrice] = useState("");
  const [evalBench, setEvalBench] = useState("0.01");
  const [evalRealizedAt, setEvalRealizedAt] = useState("");
  const [evalFeedback, setEvalFeedback] = useState<string | null>(null);

  const loadAudit = useCallback(async () => {
    setAuditLoading(true);
    setAuditError(null);
    try {
      const res = await api.getAuditHistory(60);
      setAuditHistory(res);
    } catch (err) {
      setAuditError(err instanceof ApiError ? err.message : t.audit.auditLoadErr);
    } finally {
      setAuditLoading(false);
    }
  }, [t.audit.auditLoadErr]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  async function handleEvaluateOutcome(e: FormEvent) {
    e.preventDefault();
    if (!baselineForecast) return;
    setEvalFeedback(null);
    try {
      const res = await api.evaluateOutcome({
        forecast_id: baselineForecast.forecast_id,
        realized_price: Number.parseFloat(evalPrice),
        benchmark_return: Number.parseFloat(evalBench),
        realized_at: evalRealizedAt || new Date().toISOString(),
      });
      setEvalFeedback(
        `${t.audit.evaluated}: ${res.evaluated_forecasts} · ${t.audit.driftScore}: ${res.drift_score.toFixed(3)} · Signals suspended: ${res.signals_suspended ? "YES" : "NO"}`,
      );
      onRefreshReliability();
      await loadAudit();
    } catch (err) {
      setEvalFeedback(err instanceof ApiError ? err.message : "Evaluation rejected.");
    }
  }

  const confirmationAuditEntries = useMemo(
    () =>
      (auditHistory?.entries ?? []).filter((e) =>
        [
          "USER_KNOWLEDGE_DECISION",
          "CONFIRMATION_STAGE1_PREPARED",
          "CONFIRMATION_STAGE2_COMPLETED",
        ].includes(e.action),
      ),
    [auditHistory],
  );

  return (
    <div className="stack-md">
      <div className="panel stack-md" data-tour="audit-scorecard">
        <div className="split-row">
          <div className="row-wrap">
            <h3 className="card-title">{t.audit.heading}</h3>
            {reliability ? (
              <span
                className={`badge ${reliability.is_calibrated ? "badge-positive" : "badge-warning"}`}
              >
                {reliability.is_calibrated ? (
                  <>
                    <CheckCircle2 size={12} aria-hidden="true" /> {t.audit.calibrated}
                  </>
                ) : (
                  t.audit.uncalibrated
                )}
              </span>
            ) : null}
          </div>
        </div>

        {reliability ? (
          <div className="stack-sm">
            <div className="metrics-grid">
              <div className="metric-tile">
                <div className="metric-label">{t.audit.evaluated}</div>
                <div className="metric-value mono">
                  {reliability.evaluated_forecasts}
                  {reliability.is_warming_up && reliability.warming_min_samples
                    ? ` / ${reliability.warming_min_samples}`
                    : ""}
                </div>
              </div>
              <div className="metric-tile">
                <div className="metric-label">{t.audit.dirAcc}</div>
                <div className="metric-value mono">
                  {formatPct(reliability.directional_accuracy, 1)}
                </div>
              </div>
              <div className="metric-tile">
                <div className="metric-label">{t.audit.covRate}</div>
                <div className="metric-value mono">
                  {formatPct(reliability.interval_coverage_rate, 1)}
                </div>
              </div>
              <div className="metric-tile">
                <div className="metric-label">{t.audit.driftScore}</div>
                <div className="metric-value mono">{reliability.drift_score.toFixed(3)}</div>
              </div>
            </div>
            <div className="small muted">
              {t.audit.warmingThresholdFmt}: {reliability.warming_min_samples ?? "—"} ·{" "}
              {t.audit.driftWindowLabel}: {reliability.drift_window ?? "—"} ·{" "}
              {t.audit.autoPaperNote}
            </div>
          </div>
        ) : null}

        {user && baselineForecast ? (
          <form className="inline-form" onSubmit={handleEvaluateOutcome}>
            <div className="field">
              <label htmlFor="eval-price">{t.audit.realizedPrice}</label>
              <input
                id="eval-price"
                className="input mono"
                type="number"
                step="0.05"
                min="0.05"
                required
                value={evalPrice}
                onChange={(e) => setEvalPrice(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="eval-bench">{t.audit.benchReturn}</label>
              <input
                id="eval-bench"
                className="input mono"
                type="number"
                step="0.001"
                required
                value={evalBench}
                onChange={(e) => setEvalBench(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="eval-time">{t.audit.realizedAt}</label>
              <input
                id="eval-time"
                className="input mono"
                placeholder="ISO UTC"
                value={evalRealizedAt}
                onChange={(e) => setEvalRealizedAt(e.target.value)}
              />
            </div>
            <button type="submit" className="btn btn-sm">
              {t.audit.recordOutcomeBtn}
            </button>
          </form>
        ) : null}
        {evalFeedback ? <div className="small muted">{evalFeedback}</div> : null}
      </div>

      <div className="panel stack-md" data-tour="audit-log">
        <div className="split-row">
          <div className="row-wrap">
            <h3 className="card-title">{t.audit.trailHeading}</h3>
            {auditHistory ? (
              auditHistory.chain_valid ? (
                <span className="badge badge-positive">
                  <ShieldCheck size={12} aria-hidden="true" />
                  {t.audit.chainValid}
                </span>
              ) : (
                <span className="badge badge-negative">{t.audit.chainTampered}</span>
              )
            ) : null}
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void loadAudit()}>
            <RefreshCw size={12} aria-hidden="true" />
            {t.common.refresh}
          </button>
        </div>

        {auditError ? (
          <ErrorBanner title={t.audit.auditLoadErr} message={auditError} onRetry={loadAudit} />
        ) : auditLoading && !auditHistory ? (
          <LoadingPanel label={t.audit.loadingAudit} />
        ) : (
          <>
            <div className="stack-sm">
              <strong className="small">
                {t.audit.userConfsHeading} ({confirmationAuditEntries.length})
              </strong>
              {confirmationAuditEntries.length === 0 ? (
                <div className="small muted">{t.audit.noConfsYet}</div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>{t.audit.colSeq}</th>
                        <th>{t.audit.colAction}</th>
                        <th>{t.audit.colClaim}</th>
                        <th>{t.audit.colTime}</th>
                      </tr>
                    </thead>
                    <tbody className="small mono">
                      {confirmationAuditEntries.map((entry) => (
                        <tr key={entry.audit_id}>
                          <td>#{entry.sequence_no}</td>
                          <td>{entry.action}</td>
                          <td>{entry.resource_id}</td>
                          <td>{formatTimestampIst(entry.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {auditHistory && auditHistory.entries.length > 0 ? (
              <details className="accordion">
                <summary>
                  <span>
                    {t.audit.fullLedger} ({auditHistory.total_entries})
                  </span>
                  <span className="small muted">{t.common.expand}</span>
                </summary>
                <div className="accordion-body">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>{t.audit.colSeq}</th>
                          <th>{t.audit.colAction}</th>
                          <th>{t.audit.colResource}</th>
                          <th>{t.audit.colScope}</th>
                          <th>{t.audit.colHash}</th>
                          <th>{t.audit.colTime}</th>
                        </tr>
                      </thead>
                      <tbody className="small mono">
                        {auditHistory.entries.slice(0, 25).map((entry) => (
                          <tr key={entry.audit_id}>
                            <td>#{entry.sequence_no}</td>
                            <td>{entry.action}</td>
                            <td>
                              {entry.resource_type}:{entry.resource_id.slice(0, 10)}
                            </td>
                            <td>{entry.run_scope}</td>
                            <td title={entry.entry_hash}>{entry.entry_hash.slice(0, 14)}…</td>
                            <td>{formatTimestampIst(entry.created_at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </details>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
