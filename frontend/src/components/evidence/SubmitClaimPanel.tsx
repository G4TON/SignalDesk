import { useState, type FormEvent } from "react";
import { ShieldAlert } from "lucide-react";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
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
      setFeedback({
        kind: "info",
        text: `Added ${res.claims.length} claim(s) (Quarantined: ${res.quarantined_count}). ${rerunAfter ? "Re-running baseline analysis..." : ""}`,
      });
      setContent("");
      setUrl("");
      setPublisher("");
      await onSubmitted(rerunAfter);
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Claim submission failed.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <details className="accordion" open>
      <summary>
        <span>Add Live Feed Item / Test Claim &amp; Re-Run Analysis</span>
        <span className="small muted">SSRF &amp; Prompt-Injection Protected</span>
      </summary>
      <div className="accordion-body stack-md">
        <div className="banner banner-warning small">
          <ShieldAlert size={15} className="text-warning" aria-hidden="true" />
          <span>Do not submit confidential or unpublished insider information.</span>
        </div>

        {!user ? (
          <div>
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAuth}>
              Sign in to submit claims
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
                <label htmlFor="sub-publisher">Publisher (Optional)</label>
                <input
                  id="sub-publisher"
                  className="input"
                  value={publisher}
                  onChange={(e) => setPublisher(e.target.value)}
                  placeholder="e.g., Reuters, NSE"
                />
              </div>
              <div className="field">
                <label htmlFor="sub-url">Source URL (Optional)</label>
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
              <label htmlFor="sub-content">Claim or News Text</label>
              <textarea
                id="sub-content"
                className="textarea"
                required
                minLength={5}
                maxLength={50000}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="Paste a filing excerpt, market shock news, rumor, or test document..."
              />
            </div>
            <div className="row-wrap small">
              <label className="row-wrap" style={{ cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={noConf}
                  onChange={(e) => setNoConf(e.target.checked)}
                />
                <span>No confidential or insider information included.</span>
              </label>
              <label className="row-wrap" style={{ cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={rerunAfter}
                  onChange={(e) => setRerunAfter(e.target.checked)}
                />
                <span>Re-run baseline analysis after submit</span>
              </label>
            </div>
            <div>
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={submitting || content.trim().length < 5}
              >
                {submitting ? "Checking..." : "Submit Claim"}
              </button>
            </div>
          </form>
        )}
      </div>
    </details>
  );
}
