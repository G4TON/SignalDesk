import { useEffect, useRef, useState } from "react";
import { AlertOctagon, ExternalLink, ShieldAlert, X } from "lucide-react";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import { useLanguage } from "../context/LanguageContext";
import { useVoice } from "../context/VoiceContext";
import { useDialogFocusTrap } from "../hooks/useDialogFocusTrap";
import type { ConfirmCompleteResponse, ConfirmPrepareResponse } from "../types/api";
import { formatTimestampIst } from "../utils/format";
import { sanitizeDisplayText, sanitizeSafeUrl } from "../utils/security";
import { ErrorBanner, LoadingPanel } from "./EmptyErrorState";
import { FactualStatusBadge, FakeDisputeBadge } from "./StatusBadges";
import { VoiceBriefingButton } from "./VoiceBriefingButton";

interface TwoStageConfirmModalProps {
  claimId: string;
  onClose: () => void;
  onCompleted: (result: ConfirmCompleteResponse) => void;
}

export function TwoStageConfirmModal({
  claimId,
  onClose,
  onCompleted,
}: TwoStageConfirmModalProps) {
  const { language, t } = useLanguage();
  const { autoVoiceEnabled, speak } = useVoice();
  const dialogRef = useRef<HTMLDivElement>(null);

  const [stage, setStage] = useState<1 | 2>(1);
  const [prep, setPrep] = useState<ConfirmPrepareResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [explicitAck, setExplicitAck] = useState(false);
  const [userConfidence, setUserConfidence] = useState(0.5);

  useDialogFocusTrap(dialogRef, onClose);

  async function loadStage1() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.confirmPrepare(claimId);
      setPrep(res);
      setStage(1);
      if (autoVoiceEnabled) {
        speak(
          `${t.twoStage.stage1Title}. ${sanitizeDisplayText(res.contradiction_or_falsity_reason)} ${sanitizeDisplayText(res.original_claim_text)}`,
          { id: "two-stage-1", language, priority: "assertive" },
        );
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t.twoStage.prepFailTitle;
      setError({
        message: msg,
        code: err instanceof ApiError ? err.code : undefined,
      });
      if (autoVoiceEnabled) speak(msg, { id: "two-stage-err", language, priority: "assertive" });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadStage1();
  }, [claimId]);

  async function handleComplete(proceedHypothetically: boolean) {
    if (!prep) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.confirmComplete(claimId, {
        challenge_token: prep.challenge_token,
        evidence_version: prep.evidence_version,
        proceed_hypothetically: proceedHypothetically,
        explicit_acknowledgement: proceedHypothetically ? explicitAck : true,
        user_confidence: userConfidence,
      });
      onCompleted(res);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t.twoStage.rejectedTitle;
      setError({
        message: msg,
        code: err instanceof ApiError ? err.code : undefined,
      });
      if (autoVoiceEnabled) speak(msg, { id: "two-stage-rej", language, priority: "assertive" });
    } finally {
      setSubmitting(false);
    }
  }

  const spokenSummary = prep
    ? stage === 1
      ? `${t.twoStage.stage1Title}. ${t.twoStage.warningContradicted}: ${sanitizeDisplayText(prep.contradiction_or_falsity_reason)}. ${t.twoStage.originalClaim}: ${sanitizeDisplayText(prep.original_claim_text)}`
      : `${t.twoStage.stage2Title}. ${t.twoStage.finalWarningTitle}: ${t.twoStage.ackText}`
    : "";

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="two-stage-title"
    >
      <div ref={dialogRef} className="modal-dialog">
        <div className="split-row">
          <div className="row-wrap">
            <AlertOctagon size={20} className="text-negative" aria-hidden="true" />
            <h2 id="two-stage-title" className="section-title">
              {stage === 1 ? t.twoStage.stage1Title : t.twoStage.stage2Title}
            </h2>
          </div>
          <div className="row-wrap">
            {spokenSummary ? <VoiceBriefingButton text={spokenSummary} language={language} /> : null}
            <button
              type="button"
              className="btn btn-sm"
              onClick={onClose}
              aria-label={t.twoStage.closeLabel}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </div>

        {loading ? (
          <LoadingPanel label={t.twoStage.loadingStage1} />
        ) : error && !prep ? (
          <ErrorBanner
            title={t.twoStage.prepFailTitle}
            message={error.message}
            code={error.code}
            onRetry={loadStage1}
          />
        ) : prep ? (
          <>
            {error ? (
              <ErrorBanner
                title={t.twoStage.rejectedTitle}
                message={error.message}
                code={error.code}
                onRetry={loadStage1}
              />
            ) : null}

            <div className="row-wrap">
              <FactualStatusBadge status={prep.factual_status} />
              <FakeDisputeBadge status={prep.fake_dispute_status} />
              <span className="badge badge-neutral mono">
                {t.twoStage.evidenceVerPrefix}
                {prep.evidence_version}
              </span>
            </div>

            {prep.fake_dispute_status === "OFFICIALLY_DENIED" ? (
              <div className="banner banner-warning small">
                <ShieldAlert size={16} className="text-warning" aria-hidden="true" />
                <span>{t.twoStage.officialDenialNote}</span>
              </div>
            ) : null}

            {stage === 1 ? (
              <div className="stack-md">
                <div className="banner banner-danger">
                  <div className="stack-sm">
                    <strong>{t.twoStage.warningContradicted}</strong>
                    <div className="small">
                      {sanitizeDisplayText(prep.contradiction_or_falsity_reason)}
                    </div>
                    <div className="small muted">{sanitizeDisplayText(prep.disclaimer)}</div>
                  </div>
                </div>

                <div className="panel-elevated stack-sm">
                  <div className="small muted">{t.twoStage.originalClaim}</div>
                  <div>{sanitizeDisplayText(prep.original_claim_text)}</div>
                </div>

                <div className="stack-sm">
                  <strong className="small">
                    {t.twoStage.evidenceCountPrefix} ({prep.original_evidence.length})
                  </strong>
                  {prep.original_evidence.length === 0 ? (
                    <div className="small muted">{t.twoStage.noPassages}</div>
                  ) : (
                    prep.original_evidence.map((ev) => {
                      const safeHref = sanitizeSafeUrl(ev.source_url);
                      return (
                        <div key={ev.evidence_id} className="panel-elevated stack-sm small">
                          <div className="split-row">
                            <strong>{sanitizeDisplayText(ev.publisher_identity)}</strong>
                            <span className="badge badge-neutral">{ev.stance}</span>
                          </div>
                          <div>&ldquo;{sanitizeDisplayText(ev.exact_passage)}&rdquo;</div>
                          <div className="split-row muted">
                            <span>
                              {t.twoStage.publishedPrefix} {formatTimestampIst(ev.published_at)}
                            </span>
                            {safeHref ? (
                              <a href={safeHref} target="_blank" rel="noopener noreferrer">
                                {t.twoStage.origEvidenceLink}{" "}
                                <ExternalLink size={11} aria-hidden="true" />
                              </a>
                            ) : (
                              <span>{t.twoStage.unsafeUrl}</span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="small muted mono">
                  {t.twoStage.expiresPrefix} {formatTimestampIst(prep.challenge_expires_at)}
                </div>

                <div className="split-row">
                  <button
                    type="button"
                    className="btn"
                    disabled={submitting}
                    onClick={() => void handleComplete(false)}
                  >
                    {t.twoStage.dontUseBtn}
                  </button>
                  <button
                    type="button"
                    className="btn btn-warning"
                    disabled={submitting}
                    onClick={() => {
                      setError(null);
                      setExplicitAck(false);
                      setStage(2);
                      if (autoVoiceEnabled) {
                        speak(`${t.twoStage.stage2Title}. ${t.twoStage.ackText}`, {
                          id: "two-stage-2",
                          language,
                          priority: "assertive",
                        });
                      }
                    }}
                  >
                    {t.twoStage.continueBtn}
                  </button>
                </div>
              </div>
            ) : (
              <div className="stack-md">
                <div className="banner banner-danger">
                  <div className="stack-sm">
                    <strong>{t.twoStage.finalWarningTitle}</strong>
                    <p className="small" style={{ margin: 0 }}>
                      ({prep.factual_status} / {prep.fake_dispute_status}) — {t.twoStage.ackText}
                    </p>
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="stage2-confidence">
                    {t.twoStage.confWeightPrefix} ({Math.round(userConfidence * 100)}%)
                  </label>
                  <input
                    id="stage2-confidence"
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    aria-valuetext={`${Math.round(userConfidence * 100)}%`}
                    value={userConfidence}
                    onChange={(e) => setUserConfidence(Number(e.target.value))}
                  />
                </div>

                <label className="row-wrap" style={{ cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={explicitAck}
                    onChange={(e) => setExplicitAck(e.target.checked)}
                  />
                  <span className="small">{t.twoStage.ackText}</span>
                </label>

                <div className="split-row">
                  <button
                    type="button"
                    className="btn"
                    disabled={submitting}
                    onClick={() => setStage(1)}
                  >
                    {t.twoStage.backBtn}
                  </button>
                  <div className="row-wrap">
                    <button
                      type="button"
                      className="btn"
                      disabled={submitting}
                      onClick={() => void handleComplete(false)}
                    >
                      {t.twoStage.discardBtn}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={submitting || !explicitAck}
                      onClick={() => void handleComplete(true)}
                    >
                      {submitting ? t.twoStage.verifyingBtn : t.twoStage.authorizeBtn}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
