import { useState, type FormEvent } from "react";
import { ShieldAlert } from "lucide-react";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
import { useLanguage } from "../../context/LanguageContext";
import { useVoice } from "../../context/VoiceContext";
import type { UserPublic } from "../../types/api";

interface SubmitClaimPanelProps {
  instrumentId: string;
  user: UserPublic | null;
  onOpenAuth: () => void;
  onSubmitted: (rerunAfter: boolean) => Promise<void>;
}

/**
 * Live feed submission form allowing users or judges to add a news item,
 * rumor, or poisoned document and optionally re-run baseline analysis immediately.
 */
export function SubmitClaimPanel({
  instrumentId,
  user,
  onOpenAuth,
  onSubmitted,
}: SubmitClaimPanelProps) {
  const { language, t } = useLanguage();
  const { autoVoiceEnabled, speak } = useVoice();

  const [content, setContent] = useState("");
  const [url, setUrl] = useState("");
  const [publisher, setPublisher] = useState("");
  const [noConf, setNoConf] = useState(false);
  const [rerunAfter, setRerunAfter] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "info" | "error"; text: string } | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!instrumentId) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await api.submitClaims({
        instrument_id: instrumentId,
        content: content.trim(),
        source_url: url.trim() || null,
        publisher_name: publisher.trim() || null,
        acknowledge_no_confidential_info: noConf,
      });
      const msg =
        language === "hi"
          ? `${res.claims.length} दावा जोड़ा गया (अलग किए गए/क्वारंटीन: ${res.quarantined_count})।`
          : `Added ${res.claims.length} claim(s) (Quarantined: ${res.quarantined_count}). ${rerunAfter ? "Re-running baseline analysis..." : ""}`;
      setFeedback({ kind: "info", text: msg });
      if (autoVoiceEnabled) speak(msg, { id: "claim-submitted", language });
      setContent("");
      setUrl("");
      setPublisher("");
      await onSubmitted(rerunAfter);
    } catch (err) {
      const errMsg = err instanceof ApiError ? err.message : "Claim submission failed.";
      setFeedback({ kind: "error", text: errMsg });
      if (autoVoiceEnabled) speak(errMsg, { id: "claim-err", language, priority: "assertive" });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <details className="accordion" open>
      <summary>
        <span>{t.submitClaim.heading}</span>
        <span className="small muted">{t.submitClaim.badge}</span>
      </summary>
      <div className="accordion-body stack-md">
        <div className="banner banner-warning small">
          <ShieldAlert size={15} className="text-warning" aria-hidden="true" />
          <span>{t.submitClaim.warning}</span>
        </div>

        {!user ? (
          <div>
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAuth}>
              {t.submitClaim.signInBtn}
            </button>
          </div>
        ) : (
          <form className="stack-sm" onSubmit={handleSubmit}>
            {feedback ? (
              <div
                className={`banner small ${feedback.kind === "error" ? "banner-danger" : "banner-info"}`}
                role="status"
              >
                {feedback.text}
              </div>
            ) : null}
            <div className="grid-2">
              <div className="field">
                <label htmlFor="sub-publisher">{t.submitClaim.publisherLabel}</label>
                <input
                  id="sub-publisher"
                  className="input"
                  value={publisher}
                  onChange={(e) => setPublisher(e.target.value)}
                  placeholder={t.submitClaim.publisherPlaceholder}
                />
              </div>
              <div className="field">
                <label htmlFor="sub-url">{t.submitClaim.urlLabel}</label>
                <input
                  id="sub-url"
                  className="input"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://www.nseindia.com/..."
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="sub-content">{t.submitClaim.contentLabel}</label>
              <textarea
                id="sub-content"
                className="textarea"
                required
                minLength={5}
                maxLength={50000}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={t.submitClaim.contentPlaceholder}
              />
            </div>
            <div className="row-wrap small">
              <label className="row-wrap" style={{ cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={noConf}
                  onChange={(e) => setNoConf(e.target.checked)}
                />
                <span>{t.submitClaim.noConfCheck}</span>
              </label>
              <label className="row-wrap" style={{ cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={rerunAfter}
                  onChange={(e) => setRerunAfter(e.target.checked)}
                />
                <span>{t.submitClaim.rerunCheck}</span>
              </label>
            </div>
            <div>
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={submitting || content.trim().length < 5}
              >
                {submitting ? t.submitClaim.checkingBtn : t.submitClaim.submitBtn}
              </button>
            </div>
          </form>
        )}
      </div>
    </details>
  );
}
