import { Bot } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import type { ForecastOut } from "../../types/api";
import { buildDebateVoiceBrief, type AppLanguage } from "../../utils/beginnerGuide";
import { formatSignedPct } from "../../utils/format";
import { sanitizeDisplayText } from "../../utils/security";
import { EmptyStatePanel } from "../EmptyErrorState";
import { RunScopeBadge } from "../StatusBadges";
import { VoiceBriefingButton } from "../VoiceBriefingButton";

interface DebatePanelProps {
  instrumentId: string;
  baselineForecast: ForecastOut | null;
  loading: boolean;
  onRefreshDebate: () => void;
  language?: AppLanguage;
}

/**
 * Displays the 4-agent Bull, Bear, Risk, and Judge research debate grounded in evidence IDs.
 */
export function DebatePanel({
  instrumentId,
  baselineForecast,
  loading,
  onRefreshDebate,
  language: langProp,
}: DebatePanelProps) {
  const { language: ctxLang, t } = useLanguage();
  const language = langProp ?? ctxLang;

  return (
    <div className="panel stack-md">
      <div className="split-row">
        <div className="row-wrap">
          <Bot size={18} aria-hidden="true" />
          <h3 className="card-title">
            {t.debate.heading} ({instrumentId})
          </h3>
        </div>
        <div className="row-wrap">
          {baselineForecast ? (
            <VoiceBriefingButton
              text={buildDebateVoiceBrief(instrumentId, baselineForecast, language)}
              language={language}
            />
          ) : null}
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={loading || !instrumentId}
            onClick={onRefreshDebate}
          >
            {loading ? t.debate.running : t.debate.runRefresh}
          </button>
        </div>
      </div>

      {!baselineForecast ? (
        <EmptyStatePanel title={t.debate.emptyTitle} description={t.debate.emptyDesc} />
      ) : (
        <div className="stack-md">
          <div className="panel-elevated stack-sm small">
            <div className="row-wrap">
              <RunScopeBadge scope={baselineForecast.run_scope} />
              <span className="badge badge-neutral mono">
                {baselineForecast.forecast_horizon} · {t.debate.estNetLabel}{" "}
                {formatSignedPct(baselineForecast.expected_return)}
              </span>
            </div>
            <div>{sanitizeDisplayText(baselineForecast.simple_explanation)}</div>
          </div>

          <div className="grid-2">
            {baselineForecast.agent_debate.map((msg) => (
              <div key={msg.message_id} className="panel-elevated stack-sm">
                <div className="split-row">
                  <span
                    className={`badge ${
                      msg.authorized_role === "BULL"
                        ? "badge-positive"
                        : msg.authorized_role === "BEAR"
                          ? "badge-negative"
                          : msg.authorized_role === "RISK"
                            ? "badge-warning"
                            : "badge-info"
                    }`}
                  >
                    {t.debate.roles[msg.authorized_role]}
                  </span>
                  <span className="small muted mono">
                    {msg.evidence_ids.length} {t.debate.sourcesUnit}
                  </span>
                </div>
                <div className="small">{sanitizeDisplayText(msg.summary)}</div>
                <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
                  {msg.key_points.map((pt, idx) => (
                    <li key={idx}>{sanitizeDisplayText(pt)}</li>
                  ))}
                </ul>
                {msg.risk_flags.length > 0 ? (
                  <div className="row-wrap">
                    {msg.risk_flags.map((rf, idx) => (
                      <span key={idx} className="badge badge-warning">
                        {sanitizeDisplayText(rf)}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
