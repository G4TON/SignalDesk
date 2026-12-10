import { useState, type FormEvent } from "react";
import { AlertTriangle, ExternalLink, RefreshCw, ShieldAlert } from "lucide-react";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
import { useLanguage } from "../../context/LanguageContext";
import { useVoice } from "../../context/VoiceContext";
import type { ClaimOut, UserDecisionAction, UserPublic } from "../../types/api";
import { formatPct, formatTimestampIst } from "../../utils/format";
import { sanitizeDisplayText, sanitizeSafeUrl } from "../../utils/security";
import { FactualStatusBadge, FakeDisputeBadge, SecurityStatusBadge } from "../StatusBadges";
import { VoiceBriefingButton } from "../VoiceBriefingButton";

interface ClaimCardProps {
  claim: ClaimOut;
  user: UserPublic | null;
  onOpenAuth: () => void;
  onChanged: () => Promise<void>;
  onOpenTwoStage: (claimId: string) => void;
  externalFeedback?: string;
}

/**
 * Displays a single atomic claim with 3 independent classifications,
 * confidence bars, voice readout, unverified actions, two-stage trigger, and sources.
 */
export function ClaimCard({
  claim,
  user,
  onOpenAuth,
  onChanged,
  onOpenTwoStage,
  externalFeedback,
}: ClaimCardProps) {
  const { language, t } = useLanguage();
  const { autoVoiceEnabled, speak } = useVoice();

  const [userConf, setUserConf] = useState<number>(claim.user_confidence ?? 0.6);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [showVerifyForm, setShowVerifyForm] = useState(false);
  const [verifyPassage, setVerifyPassage] = useState("");
  const [verifyUrl, setVerifyUrl] = useState("");
  const [verifyPublisher, setVerifyPublisher] = useState("");
  const [verifyStance, setVerifyStance] = useState<
    "SUPPORTS" | "CONTRADICTS" | "OFFICIAL_DENIAL" | "DISPUTED"
  >("SUPPORTS");
  const [verifyConclusive, setVerifyConclusive] = useState(false);

  const isUnverified =
    claim.factual_status === "UNVERIFIED" && claim.fake_dispute_status !== "CONFIRMED_FALSE";
  const needsTwoStage =
    claim.fake_dispute_status === "CONFIRMED_FALSE" ||
    claim.fake_dispute_status === "DISPUTED" ||
    claim.fake_dispute_status === "OFFICIALLY_DENIED" ||
    claim.factual_status === "CONTRADICTED";

  function notifyFeedback(text: string) {
    setFeedback(text);
    if (autoVoiceEnabled) speak(text, { id: `claim-fb-${claim.claim_id}`, language });
  }

  async function handleUserDecision(action: UserDecisionAction) {
    setBusy(true);
    try {
      const res = await api.decideOnClaim(claim.claim_id, {
        action,
        user_confidence: userConf,
      });
      notifyFeedback(
        language === "hi"
          ? `${res.action} सुरक्षित किया गया (${formatPct(res.user_confidence, 0)} उपयोगकर्ता विश्वास · मुख्य परिणाम अप्रभावित)।`
          : `Saved ${res.action} (${formatPct(res.user_confidence, 0)} user confidence · Baseline unaffected).`,
      );
      await onChanged();
    } catch (err) {
      notifyFeedback(err instanceof ApiError ? err.message : "Decision failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRecheck() {
    setBusy(true);
    try {
      const updated = await api.recheckClaim(claim.claim_id);
      const srcCount = updated.evidences?.length ?? 0;
      notifyFeedback(
        language === "hi"
          ? `कई स्वतंत्र स्रोतों से पुनः जांच पूरी हुई (${srcCount} स्रोत संलग्न)।`
          : `Cross-checked claim across independent sources (${srcCount} source(s) attached).`,
      );
      await onChanged();
    } catch (err) {
      notifyFeedback(err instanceof ApiError ? err.message : "Recheck failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.verifyClaim(claim.claim_id, {
        evidence_passage: verifyPassage.trim(),
        source_url: verifyUrl.trim() || null,
        publisher_name: verifyPublisher.trim() || null,
        stance: verifyStance,
        conclusive_falsity_proven: verifyConclusive,
      });
      setShowVerifyForm(false);
      setVerifyPassage("");
      setVerifyUrl("");
      setVerifyPublisher("");
      setVerifyConclusive(false);
      notifyFeedback(
        language === "hi"
          ? "प्रमाण जोड़ दिया गया और स्थितियां अपडेट कर दी गईं।"
          : "Evidence attached and statuses updated.",
      );
      await onChanged();
    } catch (err) {
      notifyFeedback(err instanceof ApiError ? err.message : "Verification failed.");
    } finally {
      setBusy(false);
    }
  }

  const displayedFeedback = externalFeedback ?? feedback;
  const voiceSummary = `${sanitizeDisplayText(claim.claim_text)}. ${t.badges.factualStatuses[claim.factual_status]}. ${t.badges.fakeStatuses[claim.fake_dispute_status]}. ${t.badges.securityStatuses[claim.security_status]}.${isUnverified ? ` ${t.claims.noSourceFound}` : ""}`;

  return (
    <article className="panel stack-md">
      <div className="split-row">
        <div className="row-wrap" aria-label="Three independent claim classifications">
          <FactualStatusBadge status={claim.factual_status} />
          <FakeDisputeBadge status={claim.fake_dispute_status} />
          <SecurityStatusBadge status={claim.security_status} />
        </div>
        <div className="row-wrap">
          <VoiceBriefingButton text={voiceSummary} language={language} />
          <span className="small muted mono">
            {claim.independent_source_count} {t.claims.indepTotalSuffix} {claim.total_source_count}
          </span>
        </div>
      </div>

      <div style={{ fontSize: 15, fontWeight: 500 }}>
        {sanitizeDisplayText(claim.claim_text)}
      </div>

      <div className="grid-2">
        <div className="stack-sm">
          <div className="split-row small">
            <span className="muted">{t.claims.indepConfLabel}</span>
            <strong className="mono">{formatPct(claim.evidence_confidence, 0)}</strong>
          </div>
          <div className="conf-bar-track" aria-hidden="true">
            <div
              className="conf-bar-fill"
              style={{
                width: `${Math.round(claim.evidence_confidence * 100)}%`,
                background: "var(--positive)",
              }}
            />
          </div>
        </div>
        <div className="stack-sm">
          <div className="split-row small">
            <span className="muted">{t.claims.userConfLabel}</span>
            <strong className="mono text-scenario">
              {claim.user_confidence !== null ? formatPct(claim.user_confidence, 0) : t.claims.notSet}
            </strong>
          </div>
          <div className="conf-bar-track" aria-hidden="true">
            <div
              className="conf-bar-fill"
              style={{
                width: `${Math.round((claim.user_confidence ?? 0) * 100)}%`,
                background: "var(--scenario)",
              }}
            />
          </div>
        </div>
      </div>

      {claim.security_status !== "CLEAN" || claim.security_notes ? (
        <div className="banner banner-warning small">
          <ShieldAlert size={15} className="text-warning" aria-hidden="true" />
          <span>
            <strong>
              {t.claims.securityPrefix} ({claim.security_status}):
            </strong>{" "}
            {sanitizeDisplayText(
              claim.security_notes ?? "Hidden instructions stripped while preserving factual text.",
            )}
          </span>
        </div>
      ) : null}

      {claim.contradiction_reason ? (
        <div className="banner banner-danger small">
          <AlertTriangle size={15} className="text-negative" aria-hidden="true" />
          <span>
            {sanitizeDisplayText(claim.contradiction_reason)}
            {claim.fake_dispute_status === "OFFICIALLY_DENIED"
              ? ` ${t.claims.officialDenialNote}`
              : ""}
          </span>
        </div>
      ) : null}

      {isUnverified ? (
        <div className="panel-elevated stack-sm">
          <div className="row-wrap small">
            <AlertTriangle size={14} className="text-warning" aria-hidden="true" />
            <strong>{t.claims.noSourceFound}</strong>
            <span className="muted">{t.claims.scenarioOnlyNote}</span>
          </div>
          {user ? (
            <div className="stack-sm">
              <div className="row-wrap small">
                <label htmlFor={`conf-${claim.claim_id}`}>
                  {t.claims.yourConfLabel} ({Math.round(userConf * 100)}%):
                </label>
                <input
                  id={`conf-${claim.claim_id}`}
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  aria-valuetext={`${Math.round(userConf * 100)}%`}
                  value={userConf}
                  onChange={(e) => setUserConf(Number(e.target.value))}
                />
              </div>
              <div className="row-wrap">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => void handleUserDecision("RECHECK_LATER")}
                >
                  {t.claims.checkLater}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-warning"
                  disabled={busy}
                  onClick={() => void handleUserDecision("CONFIRM_ASSUMPTION")}
                >
                  {t.claims.confirmMyself}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={busy}
                  onClick={() => void handleUserDecision("USE_HYPOTHETICALLY")}
                >
                  {t.claims.useHypothetical}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => void handleUserDecision("IGNORE")}
                >
                  {t.claims.ignore}
                </button>
              </div>
            </div>
          ) : (
            <div>
              <button type="button" className="btn btn-sm" onClick={onOpenAuth}>
                {t.claims.signInAction}
              </button>
            </div>
          )}
        </div>
      ) : null}

      {needsTwoStage ? (
        <div>
          {user ? (
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => onOpenTwoStage(claim.claim_id)}
            >
              <ShieldAlert size={14} aria-hidden="true" />
              {t.claims.twoStageBtn}
            </button>
          ) : (
            <button type="button" className="btn btn-sm" onClick={onOpenAuth}>
              {t.claims.signInTwoStage}
            </button>
          )}
        </div>
      ) : null}

      {displayedFeedback ? (
        <div className="banner banner-info small" role="status">
          {displayedFeedback}
        </div>
      ) : null}

      <details className="accordion">
        <summary>
          <span>
            {t.claims.sourcesHeading} ({claim.evidences.length})
          </span>
          <span className="small muted">{t.common.expand}</span>
        </summary>
        <div className="accordion-body stack-md">
          <div className="row-wrap small mono muted">
            <span>v{claim.version}</span>
            <span>
              · {t.claims.published} {formatTimestampIst(claim.published_at)}
            </span>
            {claim.event_time ? (
              <span>
                · {t.claims.event} {formatTimestampIst(claim.event_time)}
              </span>
            ) : null}
            <span>
              · {t.claims.collected} {formatTimestampIst(claim.fetched_at)}
            </span>
          </div>

          {claim.evidences.length === 0 ? (
            <div className="small muted">{t.claims.noPassages}</div>
          ) : (
            claim.evidences.map((ev) => {
              const safeHref = sanitizeSafeUrl(ev.source_url);
              return (
                <div key={ev.evidence_id} className="panel stack-sm small">
                  <div className="split-row">
                    <div className="row-wrap">
                      <strong>{sanitizeDisplayText(ev.publisher_identity)}</strong>
                      <span
                        className={`badge ${ev.is_independent_source ? "badge-positive" : "badge-warning"}`}
                      >
                        {ev.is_independent_source
                          ? t.claims.independentBadge
                          : t.claims.syndicatedBadge}
                      </span>
                      <span className="badge badge-neutral">
                        {t.options.stances[ev.stance] ?? ev.stance}
                      </span>
                    </div>
                    {safeHref ? (
                      <a href={safeHref} target="_blank" rel="noopener noreferrer">
                        {t.claims.sourceLink} <ExternalLink size={11} aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="muted">{t.claims.urlBlocked}</span>
                    )}
                  </div>
                  <div>&ldquo;{sanitizeDisplayText(ev.exact_passage)}&rdquo;</div>
                </div>
              );
            })
          )}

          {user ? (
            <div className="stack-sm">
              <div className="row-wrap">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => void handleRecheck()}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  {t.claims.recheckBtn}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setShowVerifyForm((v) => !v)}
                >
                  {t.claims.attachEvidenceBtn}
                </button>
              </div>

              {showVerifyForm ? (
                <form className="panel stack-sm" onSubmit={(e) => void handleVerify(e)}>
                  <div className="grid-2">
                    <div className="field">
                      <label htmlFor={`vp-pub-${claim.claim_id}`}>
                        {t.submitClaim.publisherLabel}
                      </label>
                      <input
                        id={`vp-pub-${claim.claim_id}`}
                        className="input"
                        value={verifyPublisher}
                        onChange={(e) => setVerifyPublisher(e.target.value)}
                        placeholder="NSE Corporate Filings"
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`vp-url-${claim.claim_id}`}>{t.submitClaim.urlLabel}</label>
                      <input
                        id={`vp-url-${claim.claim_id}`}
                        className="input"
                        value={verifyUrl}
                        onChange={(e) => setVerifyUrl(e.target.value)}
                        placeholder="https://www.nseindia.com/..."
                      />
                    </div>
                  </div>
                  <div className="grid-2">
                    <div className="field">
                      <label htmlFor={`vp-stance-${claim.claim_id}`}>{t.claims.stanceLabel}</label>
                      <select
                        id={`vp-stance-${claim.claim_id}`}
                        className="select"
                        value={verifyStance}
                        onChange={(e) =>
                          setVerifyStance(
                            e.target.value as
                              | "SUPPORTS"
                              | "CONTRADICTS"
                              | "OFFICIAL_DENIAL"
                              | "DISPUTED",
                          )
                        }
                      >
                        <option value="SUPPORTS">{t.options.stances.SUPPORTS}</option>
                        <option value="CONTRADICTS">{t.options.stances.CONTRADICTS}</option>
                        <option value="OFFICIAL_DENIAL">{t.options.stances.OFFICIAL_DENIAL}</option>
                        <option value="DISPUTED">{t.options.stances.DISPUTED}</option>
                      </select>
                    </div>
                    <label className="row-wrap small" style={{ alignSelf: "end", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={verifyConclusive}
                        onChange={(e) => setVerifyConclusive(e.target.checked)}
                      />
                      <span>{t.claims.conclusiveLabel}</span>
                    </label>
                  </div>
                  <div className="field">
                    <label htmlFor={`vp-passage-${claim.claim_id}`}>
                      {t.claims.passageLabel}
                    </label>
                    <textarea
                      id={`vp-passage-${claim.claim_id}`}
                      className="textarea"
                      required
                      minLength={5}
                      value={verifyPassage}
                      onChange={(e) => setVerifyPassage(e.target.value)}
                    />
                  </div>
                  <div>
                    <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                      {t.claims.submitEvidenceBtn}
                    </button>
                  </div>
                </form>
              ) : null}
            </div>
          ) : null}
        </div>
      </details>
    </article>
  );
}
