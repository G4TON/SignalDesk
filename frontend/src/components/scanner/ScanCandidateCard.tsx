import { ArrowRight, ShieldAlert, TrendingUp } from "lucide-react";
import type { ForecastOut, ScanCandidateOut } from "../../types/api";
import { buildScannerVoiceBrief, type AppLanguage } from "../../utils/beginnerGuide";
import { formatPct, formatSignedPct } from "../../utils/format";
import { sanitizeDisplayText } from "../../utils/security";
import { VoiceBriefingButton } from "../VoiceBriefingButton";

interface ScanCandidateCardProps {
  title: string;
  forecastHorizon: string;
  candidate: ScanCandidateOut;
  forecast: ForecastOut | null;
  isWinner: boolean;
  language?: AppLanguage;
  onInspectSignals: (instrumentId: string) => void;
  onInspectEvidence: (instrumentId: string) => void;
}

/**
 * Displays a single qualifying scan candidate (winner or risk-adjusted alternative)
 * with return, downside, uncertainty, evidence count, risk flags, and voice summary.
 */
export function ScanCandidateCard({
  title,
  forecastHorizon,
  candidate,
  forecast,
  isWinner,
  language = "en",
  onInspectSignals,
  onInspectEvidence,
}: ScanCandidateCardProps) {
  const riskAgent = forecast?.agent_debate.find((m) => m.authorized_role === "RISK");

  return (
    <article
      className="panel stack-md"
      style={isWinner ? { borderColor: "var(--positive-border)" } : undefined}
    >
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
            {sanitizeDisplayText(candidate.sector)} · {forecastHorizon} Horizon
          </div>
        </div>
        <div className="row-wrap">
          <VoiceBriefingButton
            text={buildScannerVoiceBrief(candidate, forecast, forecastHorizon, language)}
            language={language}
          />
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
            Evidence
          </button>
        </div>
      </div>

      <div className="hero-strip">
        <div className="kpi-card">
          <div className="kpi-label">Est. Net Return</div>
          <div
            className={`kpi-value mono ${(candidate.expected_net_return ?? 0) >= 0 ? "text-positive" : "text-negative"}`}
          >
            {formatSignedPct(candidate.expected_net_return)}
          </div>
          <div className="kpi-sub">After taxes &amp; costs</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Potential Downside</div>
          <div className="kpi-value mono text-negative">
            {formatSignedPct(candidate.downside_estimate)}
          </div>
          <div className="kpi-sub">Tail risk bound</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Win Probability</div>
          <div className="kpi-value mono">
            {forecast ? formatPct(forecast.probability_positive, 0) : "—"}
          </div>
          <div className="kpi-sub">
            σ {forecast ? formatPct(forecast.forecast_uncertainty, 2) : "—"}
            {forecast ? ` vs ${forecast.benchmark}` : ""}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Verified Evidence</div>
          <div className="kpi-value mono">
            {forecast ? `${forecast.evidence_ids.length} verified source(s)` : "—"}
          </div>
          <div className="kpi-sub">
            Score{" "}
            {candidate.risk_adjusted_score !== null
              ? candidate.risk_adjusted_score.toFixed(2)
              : "—"}
          </div>
        </div>
      </div>

      {riskAgent && riskAgent.risk_flags.length > 0 ? (
        <div className="banner banner-warning small">
          <ShieldAlert
            size={15}
            className="text-warning"
            aria-hidden="true"
            style={{ flexShrink: 0, marginTop: 2 }}
          />
          <div className="row-wrap">
            <strong>Key Risks:</strong>
            {riskAgent.risk_flags.map((flag, idx) => (
              <span key={idx} className="badge badge-warning">
                {sanitizeDisplayText(flag)}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {forecast ? (
        <details className="accordion">
          <summary>
            <span>Why this stock ranked &amp; uncertainty note</span>
            <span className="small muted">Read summary</span>
          </summary>
          <div className="accordion-body stack-sm small muted">
            <div>{sanitizeDisplayText(forecast.simple_explanation)}</div>
            <div>{sanitizeDisplayText(forecast.calibration_notice)}</div>
          </div>
        </details>
      ) : null}
    </article>
  );
}
