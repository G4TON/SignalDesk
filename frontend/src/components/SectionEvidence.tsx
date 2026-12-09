import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Zap,
} from "lucide-react";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import type {
  AuditHistoryResponse,
  ClaimOut,
  ConfirmCompleteResponse,
  EvidenceOverviewResponse,
  FactualStatus,
  FakeDisputeStatus,
  ForecastOut,
  InstrumentOut,
  ModelReliabilityResponse,
  ScenarioOut,
  SecurityStatus,
  UserDecisionAction,
  UserPublic,
} from "../types/api";
import { formatInr, formatPct, formatSignedPct, formatTimestampIst } from "../utils/format";
import { sanitizeDisplayText, sanitizeSafeUrl } from "../utils/security";
import { EmptyStatePanel, ErrorBanner, LoadingPanel } from "./EmptyErrorState";
import {
  FactualStatusBadge,
  FakeDisputeBadge,
  RunScopeBadge,
  SecurityStatusBadge,
} from "./StatusBadges";
import { TwoStageConfirmModal } from "./TwoStageConfirmModal";

interface SectionEvidenceProps {
  instruments: InstrumentOut[];
  selectedInstrumentId: string;
  onSelectInstrument: (instrumentId: string) => void;
  user: UserPublic | null;
  onOpenAuth: () => void;
  reliability: ModelReliabilityResponse | null;
  onRefreshReliability: () => void;
}

export function SectionEvidence({
  instruments,
  selectedInstrumentId,
  onSelectInstrument,
  user,
  onOpenAuth,
  reliability,
  onRefreshReliability,
}: SectionEvidenceProps) {
  const [overview, setOverview] = useState<EvidenceOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Claim filters
  const [factualFilter, setFactualFilter] = useState<"" | FactualStatus>("");
  const [fakeFilter, setFakeFilter] = useState<"" | FakeDisputeStatus>("");
  const [securityFilter, setSecurityFilter] = useState<"" | SecurityStatus>("");

  // Baseline forecast & multi-agent debate for selected instrument
  const [baselineForecast, setBaselineForecast] = useState<ForecastOut | null>(null);
  const [debateLoading, setDebateLoading] = useState(false);

  // Claim submission form
  const [subContent, setSubContent] = useState("");
  const [subUrl, setSubUrl] = useState("");
  const [subPublisher, setSubPublisher] = useState("");
  const [subNoConf, setSubNoConf] = useState(false);
  const [submittingClaim, setSubmittingClaim] = useState(false);
  const [submitFeedback, setSubmitFeedback] = useState<{
    kind: "info" | "error";
    text: string;
  } | null>(null);

  // Claim decision / verify inline controls
  const [userConfByClaim, setUserConfByClaim] = useState<Record<string, number>>({});
  const [actionBusyClaimId, setActionBusyClaimId] = useState<string | null>(null);
  const [claimActionFeedback, setClaimActionFeedback] = useState<Record<string, string>>({});

  const [verifyTargetClaimId, setVerifyTargetClaimId] = useState<string | null>(null);
  const [verifyPassage, setVerifyPassage] = useState("");
  const [verifyUrl, setVerifyUrl] = useState("");
  const [verifyPublisher, setVerifyPublisher] = useState("");
  const [verifyStance, setVerifyStance] = useState<
    "SUPPORTS" | "CONTRADICTS" | "OFFICIAL_DENIAL" | "DISPUTED"
  >("SUPPORTS");
  const [verifyConclusive, setVerifyConclusive] = useState(false);

  // Two-stage confirmed-fake modal
  const [twoStageClaimId, setTwoStageClaimId] = useState<string | null>(null);

  // Scenarios (Baseline vs Scenario comparison)
  const [scenarios, setScenarios] = useState<ScenarioOut[]>([]);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>("");
  const [scenarioForecast, setScenarioForecast] = useState<ForecastOut | null>(null);
  const [scenarioName, setScenarioName] = useState("");
  const [scenarioClaimIds, setScenarioClaimIds] = useState<string[]>([]);
  const [scenarioNotes, setScenarioNotes] = useState("");
  const [scenarioBusy, setScenarioBusy] = useState(false);
  const [scenarioFeedback, setScenarioFeedback] = useState<{
    kind: "info" | "error";
    text: string;
  } | null>(null);

  // Market Shock form
  const [shockName, setShockName] = useState("Supply / Margin Shock");
  const [shockPricePct, setShockPricePct] = useState("-0.08");
  const [shockVolMult, setShockVolMult] = useState("1.5");
  const [shockSentDelta, setShockSentDelta] = useState("-0.20");
  const [shockDesc, setShockDesc] = useState("Hypothetical downside macro shock test.");
  const [withdrawReason, setWithdrawReason] = useState("");

  // Audit trail & confirmation history
  const [auditHistory, setAuditHistory] = useState<AuditHistoryResponse | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);

  // Outcome evaluation form (Reliability)
  const [evalPrice, setEvalPrice] = useState("");
  const [evalBench, setEvalBench] = useState("0.01");
  const [evalRealizedAt, setEvalRealizedAt] = useState("");
  const [evalFeedback, setEvalFeedback] = useState<string | null>(null);

  const activeInstrumentId = selectedInstrumentId || instruments[0]?.instrument_id || "";

  const loadEvidenceAndDebate = useCallback(async () => {
    if (!activeInstrumentId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [ev, sigs, audit] = await Promise.all([
        api.getEvidenceOverview(activeInstrumentId),
        api.listSignals({ run_scope: "BASELINE", instrument_id: activeInstrumentId }).catch(() => []),
        api.getAuditHistory(60).catch(() => null),
      ]);
      setOverview(ev);
      if (audit) setAuditHistory(audit);

      if (sigs[0]) {
        const fct = await api.getForecast(sigs[0].forecast_id).catch(() => null);
        setBaselineForecast(fct);
      } else {
        setBaselineForecast(null);
      }
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to load research evidence overview.",
      );
    } finally {
      setLoading(false);
    }
  }, [activeInstrumentId]);

  useEffect(() => {
    void loadEvidenceAndDebate();
  }, [loadEvidenceAndDebate]);

  const loadScenarios = useCallback(async () => {
    if (!user) {
      setScenarios([]);
      setSelectedScenarioId("");
      setScenarioForecast(null);
      return;
    }
    try {
      const list = await api.listScenarios();
      setScenarios(list);
      const first = list[0];
      if (first) {
        setSelectedScenarioId((prev) =>
          prev && list.some((s) => s.scenario_id === prev) ? prev : first.scenario_id,
        );
      } else {
        setSelectedScenarioId("");
        setScenarioForecast(null);
      }
    } catch {
      // ignore
    }
  }, [user]);

  useEffect(() => {
    void loadScenarios();
  }, [loadScenarios]);

  const activeScenario = useMemo(
    () => scenarios.find((s) => s.scenario_id === selectedScenarioId) ?? null,
    [scenarios, selectedScenarioId],
  );

  useEffect(() => {
    if (!activeScenario?.latest_scenario_forecast_id) {
      setScenarioForecast(null);
      return;
    }
    let cancelled = false;
    api
      .getForecast(activeScenario.latest_scenario_forecast_id)
      .then((fct) => {
        if (!cancelled) setScenarioForecast(fct);
      })
      .catch(() => {
        if (!cancelled) setScenarioForecast(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeScenario]);

  const filteredClaims = useMemo(() => {
    const all = overview?.claims ?? [];
    return all.filter((c) => {
      if (factualFilter && c.factual_status !== factualFilter) return false;
      if (fakeFilter && c.fake_dispute_status !== fakeFilter) return false;
      if (securityFilter && c.security_status !== securityFilter) return false;
      return true;
    });
  }, [overview, factualFilter, fakeFilter, securityFilter]);

  async function handleGenerateDebate() {
    if (!activeInstrumentId) return;
    setDebateLoading(true);
    try {
      const fct = await api.rerunForecast(activeInstrumentId, {
        forecast_horizon: "30D",
        return_definition: "TOTAL_RETURN",
      });
      setBaselineForecast(fct);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to run multi-agent baseline research.",
      );
    } finally {
      setDebateLoading(false);
    }
  }

  async function handleSubmitClaim(e: FormEvent) {
    e.preventDefault();
    if (!activeInstrumentId) return;
    setSubmittingClaim(true);
    setSubmitFeedback(null);
    try {
      const res = await api.submitClaims({
        instrument_id: activeInstrumentId,
        content: subContent.trim(),
        source_url: subUrl.trim() || null,
        publisher_name: subPublisher.trim() || null,
        acknowledge_no_confidential_info: subNoConf,
      });
      setSubmitFeedback({
        kind: "info",
        text: `Submitted ${res.claims.length} atomic claim(s). Quarantined/blocked fragments: ${res.quarantined_count}. ${res.confidentiality_warning}`,
      });
      setSubContent("");
      setSubUrl("");
      setSubPublisher("");
      await loadEvidenceAndDebate();
    } catch (err) {
      setSubmitFeedback({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Claim submission failed.",
      });
    } finally {
      setSubmittingClaim(false);
    }
  }

  async function handleUserDecision(claim: ClaimOut, action: UserDecisionAction) {
    setActionBusyClaimId(claim.claim_id);
    const conf = userConfByClaim[claim.claim_id] ?? 0.6;
    try {
      const res = await api.decideOnClaim(claim.claim_id, {
        action,
        user_confidence: conf,
      });
      setClaimActionFeedback((prev) => ({
        ...prev,
        [claim.claim_id]: `Recorded ${res.action} (User Confidence ${formatPct(res.user_confidence, 0)}, Independent Evidence ${formatPct(res.evidence_confidence, 0)}). Baseline excluded: ${res.baseline_excluded ? "Yes" : "No"}.`,
      }));
      await loadEvidenceAndDebate();
    } catch (err) {
      setClaimActionFeedback((prev) => ({
        ...prev,
        [claim.claim_id]: err instanceof ApiError ? err.message : "Decision failed.",
      }));
    } finally {
      setActionBusyClaimId(null);
    }
  }

  async function handleRecheckClaim(claimId: string) {
    setActionBusyClaimId(claimId);
    try {
      await api.recheckClaim(claimId);
      setClaimActionFeedback((prev) => ({
        ...prev,
        [claimId]: "Claim re-evaluated against attached evidence.",
      }));
      await loadEvidenceAndDebate();
    } catch (err) {
      setClaimActionFeedback((prev) => ({
        ...prev,
        [claimId]: err instanceof ApiError ? err.message : "Recheck failed.",
      }));
    } finally {
      setActionBusyClaimId(null);
    }
  }

  async function handleVerifyClaim(e: FormEvent, claimId: string) {
    e.preventDefault();
    setActionBusyClaimId(claimId);
    try {
      await api.verifyClaim(claimId, {
        evidence_passage: verifyPassage.trim(),
        source_url: verifyUrl.trim() || null,
        publisher_name: verifyPublisher.trim() || null,
        stance: verifyStance,
        conclusive_falsity_proven: verifyConclusive,
      });
      setVerifyTargetClaimId(null);
      setVerifyPassage("");
      setVerifyUrl("");
      setVerifyPublisher("");
      setVerifyConclusive(false);
      setClaimActionFeedback((prev) => ({
        ...prev,
        [claimId]: "Evidence attached and claim verification status updated.",
      }));
      await loadEvidenceAndDebate();
    } catch (err) {
      setClaimActionFeedback((prev) => ({
        ...prev,
        [claimId]: err instanceof ApiError ? err.message : "Verification request failed.",
      }));
    } finally {
      setActionBusyClaimId(null);
    }
  }

  function handleTwoStageCompleted(res: ConfirmCompleteResponse) {
    setTwoStageClaimId(null);
    setClaimActionFeedback((prev) => ({
      ...prev,
      [res.claim_id]: `${res.message} (Evidence v${res.evidence_version}, Baseline unaffected: ${res.baseline_unaffected ? "Yes" : "No"}).`,
    }));
    void loadEvidenceAndDebate();
  }

  async function handleCreateScenario(e: FormEvent) {
    e.preventDefault();
    if (!baselineForecast) return;
    setScenarioBusy(true);
    setScenarioFeedback(null);
    try {
      const scen = await api.createScenario({
        name: scenarioName.trim(),
        baseline_forecast_id: baselineForecast.forecast_id,
        included_claim_ids: scenarioClaimIds,
        notes: scenarioNotes.trim() || null,
      });
      setScenarioName("");
      setScenarioNotes("");
      setScenarioFeedback({
        kind: "info",
        text: `Created isolated Scenario "${scen.name}" anchored to Baseline ${baselineForecast.forecast_id}.`,
      });
      await loadScenarios();
      setSelectedScenarioId(scen.scenario_id);
    } catch (err) {
      setScenarioFeedback({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Failed to create scenario.",
      });
    } finally {
      setScenarioBusy(false);
    }
  }

  async function handleApplyShock(e: FormEvent) {
    e.preventDefault();
    if (!activeScenario) return;
    setScenarioBusy(true);
    setScenarioFeedback(null);
    try {
      const fct = await api.applyMarketShock(activeScenario.scenario_id, {
        shock_name: shockName.trim(),
        price_shock_pct: Number.parseFloat(shockPricePct),
        volatility_multiplier: Number.parseFloat(shockVolMult),
        sentiment_delta: Number.parseFloat(shockSentDelta),
        description: shockDesc.trim(),
      });
      setScenarioForecast(fct);
      setScenarioFeedback({
        kind: "info",
        text: `Applied Market Shock "${shockName}" strictly inside Scenario scope. Baseline forecast remains untouched.`,
      });
      await loadScenarios();
    } catch (err) {
      setScenarioFeedback({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Failed to apply market shock.",
      });
    } finally {
      setScenarioBusy(false);
    }
  }

  async function handleWithdrawAssumption(e: FormEvent) {
    e.preventDefault();
    if (!activeScenario) return;
    setScenarioBusy(true);
    setScenarioFeedback(null);
    try {
      await api.withdrawScenarioAssumption(activeScenario.scenario_id, {
        reason: withdrawReason.trim(),
      });
      setWithdrawReason("");
      setScenarioFeedback({
        kind: "info",
        text: "Scenario assumption withdrawn and scenario invalidated. Historical records remain in audit trail.",
      });
      await loadScenarios();
    } catch (err) {
      setScenarioFeedback({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Failed to withdraw scenario assumption.",
      });
    } finally {
      setScenarioBusy(false);
    }
  }

  async function handleRefreshAudit() {
    setAuditError(null);
    try {
      const audit = await api.getAuditHistory(60);
      setAuditHistory(audit);
    } catch (err) {
      setAuditError(err instanceof ApiError ? err.message : "Failed to load audit trail.");
    }
  }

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
        `Outcome recorded. Evaluated forecasts: ${res.evaluated_forecasts}, Drift score: ${res.drift_score.toFixed(3)}, Signals suspended: ${res.signals_suspended ? "YES" : "NO"}.`,
      );
      onRefreshReliability();
    } catch (err) {
      setEvalFeedback(err instanceof ApiError ? err.message : "Evaluation rejected by backend.");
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
    <section className="stack-md" aria-labelledby="evidence-heading">
      {/* Instrument Selection & Overview Header */}
      <div className="panel stack-md">
        <div className="split-row">
          <div>
            <h2 id="evidence-heading" className="section-title">
              Research, Claim Verification &amp; Baseline vs. Scenario Transparency
            </h2>
            <p className="muted" style={{ margin: "4px 0 0" }}>
              Inspect atomic claims, three independent verification axes (Factual, Fake/Dispute,
              Security), four-agent debate, and isolated hypothetical scenarios.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void loadEvidenceAndDebate()}>
            <RefreshCw size={13} aria-hidden="true" />
            Refresh Evidence
          </button>
        </div>

        <div className="inline-form">
          <div className="field" style={{ minWidth: 260 }}>
            <label htmlFor="ev-instrument">Company / Instrument</label>
            <select
              id="ev-instrument"
              className="select"
              value={activeInstrumentId}
              onChange={(e) => onSelectInstrument(e.target.value)}
            >
              {instruments.map((inst) => (
                <option key={inst.instrument_id} value={inst.instrument_id}>
                  {inst.ticker} — {inst.company_name}
                </option>
              ))}
            </select>
          </div>

          <div className="field" style={{ minWidth: 150 }}>
            <label htmlFor="ev-factual-filter">Factual Status</label>
            <select
              id="ev-factual-filter"
              className="select"
              value={factualFilter}
              onChange={(e) => setFactualFilter(e.target.value as "" | FactualStatus)}
            >
              <option value="">All Factual</option>
              <option value="VERIFIED">VERIFIED</option>
              <option value="CONTRADICTED">CONTRADICTED</option>
              <option value="UNVERIFIED">UNVERIFIED</option>
              <option value="USER_CONFIRMED">USER_CONFIRMED</option>
            </select>
          </div>

          <div className="field" style={{ minWidth: 160 }}>
            <label htmlFor="ev-fake-filter">Fake / Dispute Status</label>
            <select
              id="ev-fake-filter"
              className="select"
              value={fakeFilter}
              onChange={(e) => setFakeFilter(e.target.value as "" | FakeDisputeStatus)}
            >
              <option value="">All Fake/Dispute</option>
              <option value="NONE">NONE</option>
              <option value="OFFICIALLY_DENIED">OFFICIALLY_DENIED</option>
              <option value="DISPUTED">DISPUTED</option>
              <option value="CONFIRMED_FALSE">CONFIRMED_FALSE</option>
            </select>
          </div>

          <div className="field" style={{ minWidth: 160 }}>
            <label htmlFor="ev-sec-filter">Security Status</label>
            <select
              id="ev-sec-filter"
              className="select"
              value={securityFilter}
              onChange={(e) => setSecurityFilter(e.target.value as "" | SecurityStatus)}
            >
              <option value="">All Security</option>
              <option value="CLEAN">CLEAN</option>
              <option value="INJECTION_DETECTED">INJECTION_DETECTED</option>
              <option value="QUARANTINED">QUARANTINED</option>
              <option value="BLOCKED">BLOCKED</option>
            </select>
          </div>
        </div>

        {overview ? (
          <div className="metrics-grid">
            <div className="metric-tile">
              <div className="metric-label">Visible Claims</div>
              <div className="metric-value mono">{overview.claims.length}</div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">Independent Origin Sources</div>
              <div className="metric-value mono text-positive">
                {overview.independent_sources_count}
              </div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">Syndicated Copies Detected</div>
              <div className="metric-value mono text-warning">
                {overview.syndicated_copies_count}
              </div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">Retrieved At</div>
              <div className="metric-value small mono">
                {formatTimestampIst(overview.retrieved_at)}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {error ? (
        <ErrorBanner title="Evidence Load Error" message={error} onRetry={loadEvidenceAndDebate} />
      ) : null}

      {/* Claims List with 3-Axis Independent Classifications */}
      {loading ? (
        <LoadingPanel label="Loading verified disclosures, claims, and source evidence..." />
      ) : filteredClaims.length === 0 ? (
        <EmptyStatePanel
          title="No claims match the selected filters"
          description="Clear one of the status filters above or submit a claim/document below to analyze."
        />
      ) : (
        <div className="stack-md">
          {filteredClaims.map((claim) => {
            const isUnverified =
              claim.factual_status === "UNVERIFIED" &&
              claim.fake_dispute_status !== "CONFIRMED_FALSE";
            const needsTwoStage =
              claim.fake_dispute_status === "CONFIRMED_FALSE" ||
              claim.fake_dispute_status === "DISPUTED" ||
              claim.fake_dispute_status === "OFFICIALLY_DENIED" ||
              claim.factual_status === "CONTRADICTED";
            const userConf = userConfByClaim[claim.claim_id] ?? claim.user_confidence ?? 0.6;
            const busy = actionBusyClaimId === claim.claim_id;
            const feedback = claimActionFeedback[claim.claim_id];

            return (
              <article key={claim.claim_id} className="panel stack-md">
                {/* 3 Independent Classifications — Never Combined */}
                <div className="split-row">
                  <div className="row-wrap" aria-label="Three independent claim classifications">
                    <FactualStatusBadge status={claim.factual_status} />
                    <FakeDisputeBadge status={claim.fake_dispute_status} />
                    <SecurityStatusBadge status={claim.security_status} />
                  </div>
                  <span className="small muted mono">
                    Claim v{claim.version} · {claim.independent_source_count} independent /{" "}
                    {claim.total_source_count} total source(s)
                  </span>
                </div>

                {/* Claim text */}
                <div style={{ fontSize: 15, fontWeight: 500 }}>
                  {sanitizeDisplayText(claim.claim_text)}
                </div>

                {/* Security Isolation Notice kept separate from factual content */}
                {claim.security_status !== "CLEAN" || claim.security_notes ? (
                  <div className="banner banner-warning small">
                    <ShieldAlert size={16} className="text-warning" aria-hidden="true" />
                    <div>
                      <strong>Security Isolation Notice ({claim.security_status}):</strong>{" "}
                      {sanitizeDisplayText(
                        claim.security_notes ??
                          "Prompt-injection or untrusted directive was detected and stripped without hiding genuine factual content.",
                      )}
                    </div>
                  </div>
                ) : null}

                {/* Contradiction / Official denial clarification */}
                {claim.contradiction_reason ? (
                  <div className="banner banner-danger small">
                    <AlertTriangle size={16} className="text-negative" aria-hidden="true" />
                    <div>
                      <strong>Contradiction / Dispute Detail:</strong>{" "}
                      {sanitizeDisplayText(claim.contradiction_reason)}
                      {claim.fake_dispute_status === "OFFICIALLY_DENIED"
                        ? " (Note: Official denial alone does not establish conclusive falsity unless independent evidence proves it.)"
                        : ""}
                    </div>
                  </div>
                ) : null}

                {/* Confidence Separation & Timestamps */}
                <div className="metrics-grid">
                  <div className="metric-tile">
                    <div className="metric-label">Independent Evidence Confidence</div>
                    <div className="metric-value mono">
                      {formatPct(claim.evidence_confidence, 0)}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">User Confidence (Scenario Only)</div>
                    <div className="metric-value mono text-scenario">
                      {claim.user_confidence !== null
                        ? formatPct(claim.user_confidence, 0)
                        : "Not set"}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Publication Date</div>
                    <div className="metric-value small mono">
                      {formatTimestampIst(claim.published_at)}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Event Date</div>
                    <div className="metric-value small mono">
                      {claim.event_time ? formatTimestampIst(claim.event_time) : "Not specified"}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Collection Timestamp</div>
                    <div className="metric-value small mono">
                      {formatTimestampIst(claim.fetched_at)}
                    </div>
                  </div>
                </div>

                {/* Unverified Claim Actions (Section 7) */}
                {isUnverified ? (
                  <div className="panel-elevated stack-sm">
                    <div className="row-wrap">
                      <AlertTriangle size={15} className="text-warning" aria-hidden="true" />
                      <strong>No reliable supporting source was found.</strong>
                    </div>
                    <div className="small muted">
                      User-confirmed information belongs in the isolated Scenario engine only and
                      will never be displayed as independently verified or included in Baseline
                      forecasts.
                    </div>
                    {user ? (
                      <div className="stack-sm">
                        <div className="row-wrap small">
                          <label htmlFor={`conf-${claim.claim_id}`}>
                            User Confidence ({Math.round(userConf * 100)}%):
                          </label>
                          <input
                            id={`conf-${claim.claim_id}`}
                            type="range"
                            min="0"
                            max="1"
                            step="0.05"
                            value={userConf}
                            onChange={(e) =>
                              setUserConfByClaim((prev) => ({
                                ...prev,
                                [claim.claim_id]: Number(e.target.value),
                              }))
                            }
                          />
                        </div>
                        <div className="row-wrap">
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busy}
                            onClick={() => void handleUserDecision(claim, "RECHECK_LATER")}
                          >
                            Check again later
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-warning"
                            disabled={busy}
                            onClick={() => void handleUserDecision(claim, "CONFIRM_ASSUMPTION")}
                          >
                            I confirm this information myself
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={busy}
                            onClick={() => void handleUserDecision(claim, "USE_HYPOTHETICALLY")}
                          >
                            Use as a hypothetical
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busy}
                            onClick={() => void handleUserDecision(claim, "IGNORE")}
                          >
                            Ignore
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div>
                        <button type="button" className="btn btn-sm" onClick={onOpenAuth}>
                          Sign in to record user decision
                        </button>
                      </div>
                    )}
                  </div>
                ) : null}

                {/* Confirmed-Fake / Disputed Two-Stage Confirmation Trigger (Section 6) */}
                {needsTwoStage ? (
                  <div className="row-wrap">
                    {user ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => setTwoStageClaimId(claim.claim_id)}
                      >
                        <ShieldAlert size={14} aria-hidden="true" />
                        Review &amp; Two-Stage Confirm for Hypothetical Scenario
                      </button>
                    ) : (
                      <button type="button" className="btn btn-sm" onClick={onOpenAuth}>
                        Sign in for Two-Stage Confirmation Review
                      </button>
                    )}
                  </div>
                ) : null}

                {feedback ? (
                  <div className="banner banner-info small" role="status">
                    {feedback}
                  </div>
                ) : null}

                {/* Expandable Evidence Passages & Verification Tools */}
                <details className="accordion">
                  <summary>
                    <span>
                      Source Evidence Passages &amp; Verification Tools ({claim.evidences.length})
                    </span>
                    <span className="small muted">Expand evidence details</span>
                  </summary>
                  <div className="accordion-body stack-md">
                    {claim.evidences.length === 0 ? (
                      <div className="small muted">
                        No source evidence passages attached yet.
                      </div>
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
                                    ? "Independent Source"
                                    : "Syndicated Copy"}
                                </span>
                                <span className="badge badge-neutral">{ev.stance}</span>
                              </div>
                              {safeHref ? (
                                <a href={safeHref} target="_blank" rel="noopener noreferrer">
                                  Original Source <ExternalLink size={11} aria-hidden="true" />
                                </a>
                              ) : (
                                <span className="muted">Invalid/unsafe URL blocked</span>
                              )}
                            </div>
                            <div>&ldquo;{sanitizeDisplayText(ev.exact_passage)}&rdquo;</div>
                            <div className="row-wrap muted mono">
                              <span>Published: {formatTimestampIst(ev.published_at)}</span>
                              <span>· Collected: {formatTimestampIst(ev.fetched_at)}</span>
                            </div>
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
                            onClick={() => void handleRecheckClaim(claim.claim_id)}
                          >
                            <RefreshCw size={12} aria-hidden="true" />
                            Recheck Claim
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() =>
                              setVerifyTargetClaimId((prev) =>
                                prev === claim.claim_id ? null : claim.claim_id,
                              )
                            }
                          >
                            Attach Verification Evidence
                          </button>
                        </div>

                        {verifyTargetClaimId === claim.claim_id ? (
                          <form
                            className="panel stack-sm"
                            onSubmit={(e) => void handleVerifyClaim(e, claim.claim_id)}
                          >
                            <div className="grid-2">
                              <div className="field">
                                <label htmlFor={`vp-pub-${claim.claim_id}`}>Publisher Name</label>
                                <input
                                  id={`vp-pub-${claim.claim_id}`}
                                  className="input"
                                  value={verifyPublisher}
                                  onChange={(e) => setVerifyPublisher(e.target.value)}
                                  placeholder="NSE Corporate Filings"
                                />
                              </div>
                              <div className="field">
                                <label htmlFor={`vp-url-${claim.claim_id}`}>Source URL</label>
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
                                <label htmlFor={`vp-stance-${claim.claim_id}`}>Evidence Stance</label>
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
                                  <option value="SUPPORTS">SUPPORTS</option>
                                  <option value="CONTRADICTS">CONTRADICTS</option>
                                  <option value="OFFICIAL_DENIAL">OFFICIAL_DENIAL</option>
                                  <option value="DISPUTED">DISPUTED</option>
                                </select>
                              </div>
                              <label className="row-wrap" style={{ alignSelf: "end", cursor: "pointer" }}>
                                <input
                                  type="checkbox"
                                  checked={verifyConclusive}
                                  onChange={(e) => setVerifyConclusive(e.target.checked)}
                                />
                                <span className="small">Conclusive falsity proven</span>
                              </label>
                            </div>
                            <div className="field">
                              <label htmlFor={`vp-passage-${claim.claim_id}`}>
                                Exact Evidence Passage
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
                                Submit Evidence &amp; Re-Verify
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
          })}
        </div>
      )}

      {/* Submit Claim / Document Panel */}
      <details className="accordion">
        <summary>
          <span>Submit Research Claim or News Excerpt for Verification</span>
          <span className="small muted">Includes SSRF &amp; Prompt-Injection Guardrails</span>
        </summary>
        <div className="accordion-body stack-md">
          <div className="banner banner-warning small">
            <ShieldAlert size={16} className="text-warning" aria-hidden="true" />
            <span>
              Do not submit confidential, unpublished price-sensitive, or unauthorized insider
              information. Unverified submissions remain isolated from Baseline forecasts.
            </span>
          </div>

          {!user ? (
            <div>
              <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAuth}>
                Sign in to submit claims
              </button>
            </div>
          ) : (
            <form className="stack-sm" onSubmit={handleSubmitClaim}>
              {submitFeedback ? (
                <div
                  className={`banner small ${submitFeedback.kind === "error" ? "banner-danger" : "banner-info"}`}
                  role="status"
                >
                  {submitFeedback.text}
                </div>
              ) : null}

              <div className="grid-2">
                <div className="field">
                  <label htmlFor="sub-publisher">Publisher Name (Optional)</label>
                  <input
                    id="sub-publisher"
                    className="input"
                    value={subPublisher}
                    onChange={(e) => setSubPublisher(e.target.value)}
                    placeholder="e.g., Reuters, NSE Corporate Filings"
                  />
                </div>
                <div className="field">
                  <label htmlFor="sub-url">Source URL (Optional)</label>
                  <input
                    id="sub-url"
                    className="input"
                    value={subUrl}
                    onChange={(e) => setSubUrl(e.target.value)}
                    placeholder="https://www.nseindia.com/..."
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="sub-content">Claim / Article Passage</label>
                <textarea
                  id="sub-content"
                  className="textarea"
                  required
                  minLength={5}
                  maxLength={50000}
                  value={subContent}
                  onChange={(e) => setSubContent(e.target.value)}
                  placeholder="Paste factual text or rumor to verify against independent sources..."
                />
              </div>

              <label className="row-wrap small" style={{ cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={subNoConf}
                  onChange={(e) => setSubNoConf(e.target.checked)}
                />
                <span>
                  I confirm this submission does not contain confidential or unauthorized insider
                  information.
                </span>
              </label>

              <div>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={submittingClaim || subContent.trim().length < 5}
                >
                  {submittingClaim ? "Analyzing & Sanitizing..." : "Submit Claim for Verification"}
                </button>
              </div>
            </form>
          )}
        </div>
      </details>

      {/* Multi-Agent Debate & Forecast Reasoning */}
      <div className="panel stack-md">
        <div className="split-row">
          <div className="row-wrap">
            <Bot size={18} aria-hidden="true" />
            <h3 className="card-title">
              Multi-Agent Debate &amp; Forecast Reasoning ({activeInstrumentId})
            </h3>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={debateLoading || !activeInstrumentId}
            onClick={() => void handleGenerateDebate()}
          >
            {debateLoading ? "Running 4-Agent Debate..." : "Run / Refresh 4-Agent Baseline Debate"}
          </button>
        </div>

        {!baselineForecast ? (
          <EmptyStatePanel
            title="No baseline forecast debate loaded for this instrument"
            description="Click 'Run / Refresh 4-Agent Baseline Debate' above to generate Bull, Bear, Risk, and Judge arguments grounded in verified evidence."
          />
        ) : (
          <div className="stack-md">
            <div className="panel-elevated stack-sm">
              <div className="row-wrap">
                <RunScopeBadge scope={baselineForecast.run_scope} />
                <span className="badge badge-neutral mono">
                  Horizon {baselineForecast.forecast_horizon} · {baselineForecast.return_definition}
                </span>
                <span className="badge badge-neutral mono">
                  Expected Net: {formatSignedPct(baselineForecast.expected_return)}
                </span>
              </div>
              <div>
                <strong>Forecast Reasoning:</strong>{" "}
                <span className="muted">
                  {sanitizeDisplayText(baselineForecast.simple_explanation)}
                </span>
              </div>
              <div className="small muted">
                {sanitizeDisplayText(baselineForecast.calibration_notice)}
              </div>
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
                      {msg.authorized_role} AGENT
                    </span>
                    <span className="small muted mono">{msg.agent_identity}</span>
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
                  <div className="small muted mono">
                    Evidence IDs: {msg.evidence_ids.length} ·{" "}
                    {formatTimestampIst(msg.timestamp_utc)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Baseline vs. Scenario Comparison (Section 8) */}
      <div className="panel stack-md">
        <div className="split-row">
          <div className="row-wrap">
            <Sparkles size={18} className="text-scenario" aria-hidden="true" />
            <h3 className="card-title">Baseline vs. Isolated Hypothetical Scenario</h3>
          </div>
          <div className="row-wrap">
            <RunScopeBadge scope="BASELINE" />
            <RunScopeBadge scope="SCENARIO" />
          </div>
        </div>

        <div className="banner banner-scenario small">
          <AlertTriangle size={16} className="text-scenario" aria-hidden="true" />
          <span>
            <strong>Scenario Isolation Rule:</strong> Baseline uses strictly verified disclosures and
            never includes unverified user assumptions or hypothetical shocks. Scenario results are
            hypothetical simulations only and must never be treated as actual market facts.
          </span>
        </div>

        {!user ? (
          <div>
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAuth}>
              Sign in to create &amp; compare isolated Scenarios
            </button>
          </div>
        ) : (
          <div className="stack-md">
            {scenarioFeedback ? (
              <div
                className={`banner small ${scenarioFeedback.kind === "error" ? "banner-danger" : "banner-info"}`}
                role="status"
              >
                {scenarioFeedback.text}
              </div>
            ) : null}

            {/* Side-by-Side Comparison when Baseline & Scenario forecasts exist */}
            <div className="grid-2">
              <div className="panel-elevated stack-sm">
                <div className="split-row">
                  <strong>BASELINE FORECAST (Protected)</strong>
                  <RunScopeBadge scope="BASELINE" />
                </div>
                {baselineForecast ? (
                  <div className="metrics-grid">
                    <div className="metric-tile">
                      <div className="metric-label">Starting Price</div>
                      <div className="metric-value mono">
                        {formatInr(baselineForecast.starting_price)}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Central Est. Return</div>
                      <div className="metric-value mono">
                        {formatSignedPct(baselineForecast.central_estimate)}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Downside Bound</div>
                      <div className="metric-value mono text-negative">
                        {formatSignedPct(baselineForecast.downside_estimate)}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">Uncertainty (σ)</div>
                      <div className="metric-value mono">
                        {formatPct(baselineForecast.forecast_uncertainty, 2)}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="small muted">
                    Run a Baseline debate above for {activeInstrumentId} to anchor a scenario.
                  </div>
                )}
              </div>

              <div className="panel-elevated stack-sm" style={{ borderColor: "var(--scenario-border)" }}>
                <div className="split-row">
                  <strong>SCENARIO FORECAST (Hypothetical)</strong>
                  <RunScopeBadge scope="SCENARIO" />
                </div>
                {activeScenario ? (
                  <div className="stack-sm">
                    <div className="split-row small">
                      <select
                        aria-label="Select Scenario"
                        className="select"
                        value={activeScenario.scenario_id}
                        onChange={(e) => setSelectedScenarioId(e.target.value)}
                      >
                        {scenarios.map((s) => (
                          <option key={s.scenario_id} value={s.scenario_id}>
                            {s.name} ({s.status})
                          </option>
                        ))}
                      </select>
                      <span
                        className={`badge ${activeScenario.status === "ACTIVE" ? "badge-scenario" : "badge-negative"}`}
                      >
                        {activeScenario.status}
                      </span>
                    </div>

                    {scenarioForecast ? (
                      <>
                        <div className="metrics-grid">
                          <div className="metric-tile">
                            <div className="metric-label">Scenario Start Price</div>
                            <div className="metric-value mono">
                              {formatInr(scenarioForecast.starting_price)}
                            </div>
                          </div>
                          <div className="metric-tile">
                            <div className="metric-label">Scenario Return</div>
                            <div className="metric-value mono">
                              {formatSignedPct(scenarioForecast.central_estimate)}
                            </div>
                          </div>
                          <div className="metric-tile">
                            <div className="metric-label">Scenario Downside</div>
                            <div className="metric-value mono text-negative">
                              {formatSignedPct(scenarioForecast.downside_estimate)}
                            </div>
                          </div>
                          <div className="metric-tile">
                            <div className="metric-label">Scenario Uncertainty</div>
                            <div className="metric-value mono">
                              {formatPct(scenarioForecast.forecast_uncertainty, 2)}
                            </div>
                          </div>
                        </div>

                        {baselineForecast &&
                        baselineForecast.forecast_id === activeScenario.baseline_forecast_id ? (
                          <div className="banner banner-scenario small mono">
                            Diff vs Baseline: Return{" "}
                            {formatSignedPct(
                              scenarioForecast.central_estimate - baselineForecast.central_estimate,
                            )}{" "}
                            · Price{" "}
                            {formatInr(
                              scenarioForecast.starting_price - baselineForecast.starting_price,
                            )}{" "}
                            · Downside{" "}
                            {formatSignedPct(
                              scenarioForecast.downside_estimate -
                                baselineForecast.downside_estimate,
                            )}
                          </div>
                        ) : null}

                        <div className="small muted">
                          Assumptions: {activeScenario.included_claim_ids.length} claim(s) · Shocks
                          applied: {activeScenario.shocks_applied.length}
                        </div>
                      </>
                    ) : (
                      <div className="small muted">Scenario forecast loading or unavailable.</div>
                    )}
                  </div>
                ) : (
                  <div className="small muted">
                    No scenarios created yet. Create one below from the Baseline forecast.
                  </div>
                )}
              </div>
            </div>

            {/* Create Scenario & Apply Market Shocks */}
            <div className="grid-2">
              <form className="panel-elevated stack-sm" onSubmit={handleCreateScenario}>
                <h4 className="card-title">Create New Isolated Scenario</h4>
                <div className="field">
                  <label htmlFor="scen-name">Scenario Name</label>
                  <input
                    id="scen-name"
                    className="input"
                    required
                    minLength={2}
                    maxLength={120}
                    value={scenarioName}
                    onChange={(e) => setScenarioName(e.target.value)}
                    placeholder="e.g., Margin Compression Stress Case"
                  />
                </div>
                {overview && overview.claims.length > 0 ? (
                  <div className="field">
                    <label>Optional Claims to Include in Scenario</label>
                    <div className="stack-sm" style={{ maxHeight: 120, overflowY: "auto" }}>
                      {overview.claims.map((c) => (
                        <label key={c.claim_id} className="row-wrap small" style={{ cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={scenarioClaimIds.includes(c.claim_id)}
                            onChange={(e) => {
                              setScenarioClaimIds((prev) =>
                                e.target.checked
                                  ? [...prev, c.claim_id]
                                  : prev.filter((id) => id !== c.claim_id),
                              );
                            }}
                          />
                          <span>
                            [{c.factual_status}/{c.fake_dispute_status}]{" "}
                            {sanitizeDisplayText(c.claim_text.slice(0, 75))}
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div className="field">
                  <label htmlFor="scen-notes">Scenario Notes (Optional)</label>
                  <input
                    id="scen-notes"
                    className="input"
                    value={scenarioNotes}
                    onChange={(e) => setScenarioNotes(e.target.value)}
                    placeholder="Hypothetical exploration rationale"
                  />
                </div>
                <div>
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={scenarioBusy || !baselineForecast || scenarioName.trim().length < 2}
                  >
                    Create Isolated Scenario
                  </button>
                </div>
              </form>

              {activeScenario ? (
                <div className="panel-elevated stack-sm">
                  <h4 className="card-title">Market Shock &amp; Assumption Withdrawal</h4>
                  <form className="stack-sm" onSubmit={handleApplyShock}>
                    <div className="grid-2">
                      <div className="field">
                        <label htmlFor="shock-name">Shock Name</label>
                        <input
                          id="shock-name"
                          className="input"
                          required
                          value={shockName}
                          onChange={(e) => setShockName(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="shock-pct">Price Shock (-0.60 to +0.60)</label>
                        <input
                          id="shock-pct"
                          className="input mono"
                          type="number"
                          step="0.01"
                          min="-0.6"
                          max="0.6"
                          required
                          value={shockPricePct}
                          onChange={(e) => setShockPricePct(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="shock-vol">Volatility Multiplier (0.5–4.0)</label>
                        <input
                          id="shock-vol"
                          className="input mono"
                          type="number"
                          step="0.1"
                          min="0.5"
                          max="4"
                          required
                          value={shockVolMult}
                          onChange={(e) => setShockVolMult(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="shock-sent">Sentiment Delta (-0.5 to +0.5)</label>
                        <input
                          id="shock-sent"
                          className="input mono"
                          type="number"
                          step="0.05"
                          min="-0.5"
                          max="0.5"
                          required
                          value={shockSentDelta}
                          onChange={(e) => setShockSentDelta(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="field">
                      <label htmlFor="shock-desc">Shock Description</label>
                      <input
                        id="shock-desc"
                        className="input"
                        required
                        minLength={5}
                        value={shockDesc}
                        onChange={(e) => setShockDesc(e.target.value)}
                      />
                    </div>
                    <div>
                      <button
                        type="submit"
                        className="btn btn-warning btn-sm"
                        disabled={scenarioBusy || activeScenario.status !== "ACTIVE"}
                      >
                        <Zap size={13} aria-hidden="true" />
                        Apply Market Shock to Scenario
                      </button>
                    </div>
                  </form>

                  <form className="inline-form" onSubmit={handleWithdrawAssumption}>
                    <div className="field" style={{ flex: 1 }}>
                      <label htmlFor="withdraw-reason">Withdraw Assumption &amp; Invalidate Scenario</label>
                      <input
                        id="withdraw-reason"
                        className="input"
                        required
                        minLength={3}
                        value={withdrawReason}
                        onChange={(e) => setWithdrawReason(e.target.value)}
                        placeholder="Reason for withdrawing assumption..."
                      />
                    </div>
                    <button
                      type="submit"
                      className="btn btn-danger btn-sm"
                      disabled={scenarioBusy || withdrawReason.trim().length < 3}
                    >
                      Withdraw &amp; Invalidate
                    </button>
                  </form>
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>

      {/* Expandable Technical Panels: Confirmation History, Audit Trail & Model Reliability */}
      <details className="accordion">
        <summary>
          <span>
            User Confirmation History &amp; Tamper-Evident Audit Trail (
            {auditHistory ? `${auditHistory.total_entries} entries` : "Inspect"})
          </span>
          <span className="row-wrap small">
            {auditHistory ? (
              auditHistory.chain_valid ? (
                <span className="badge badge-positive">
                  <ShieldCheck size={12} aria-hidden="true" />
                  SHA-256 Chain Valid
                </span>
              ) : (
                <span className="badge badge-negative">CHAIN TAMPER DETECTED</span>
              )
            ) : null}
          </span>
        </summary>
        <div className="accordion-body stack-md">
          <div className="split-row">
            <strong className="small">
              User Confirmation Decisions ({confirmationAuditEntries.length})
            </strong>
            <button type="button" className="btn btn-sm" onClick={() => void handleRefreshAudit()}>
              <RefreshCw size={12} aria-hidden="true" />
              Refresh Audit Trail
            </button>
          </div>

          {auditError ? <ErrorBanner title="Audit Load Error" message={auditError} /> : null}

          {confirmationAuditEntries.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Seq</th>
                    <th>Action</th>
                    <th>Claim ID</th>
                    <th>Details</th>
                    <th>Timestamp</th>
                  </tr>
                </thead>
                <tbody className="small mono">
                  {confirmationAuditEntries.map((entry) => (
                    <tr key={entry.audit_id}>
                      <td>#{entry.sequence_no}</td>
                      <td>{entry.action}</td>
                      <td>{entry.resource_id}</td>
                      <td>{JSON.stringify(entry.payload_summary)}</td>
                      <td>{formatTimestampIst(entry.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="small muted">No user confirmation decisions recorded yet.</div>
          )}

          {auditHistory && auditHistory.entries.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Seq</th>
                    <th>Action</th>
                    <th>Resource</th>
                    <th>Scope</th>
                    <th>Entry Hash</th>
                    <th>Time</th>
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
          ) : null}
        </div>
      </details>

      <details className="accordion">
        <summary>
          <span>Model Reliability &amp; Out-of-Sample Calibration Monitor</span>
          <span className="small muted">
            {reliability
              ? `${reliability.evaluated_forecasts} evaluated · ${reliability.is_calibrated ? "Calibrated" : "Uncalibrated"}`
              : "Expand details"}
          </span>
        </summary>
        <div className="accordion-body stack-md">
          {reliability ? (
            <div className="metrics-grid">
              <div className="metric-tile">
                <div className="metric-label">Evaluated Forecasts</div>
                <div className="metric-value mono">{reliability.evaluated_forecasts}</div>
              </div>
              <div className="metric-tile">
                <div className="metric-label">Directional Accuracy</div>
                <div className="metric-value mono">
                  {formatPct(reliability.directional_accuracy, 1)}
                </div>
              </div>
              <div className="metric-tile">
                <div className="metric-label">Interval Coverage</div>
                <div className="metric-value mono">
                  {formatPct(reliability.interval_coverage_rate, 1)}
                </div>
              </div>
              <div className="metric-tile">
                <div className="metric-label">Drift Score</div>
                <div className="metric-value mono">{reliability.drift_score.toFixed(3)}</div>
              </div>
              <div className="metric-tile">
                <div className="metric-label">Calibration Status</div>
                <div className="metric-value small">
                  {reliability.is_calibrated ? (
                    <span className="text-positive">
                      <CheckCircle2 size={13} aria-hidden="true" /> Calibrated
                    </span>
                  ) : (
                    <span className="text-warning">Uncalibrated</span>
                  )}
                </div>
              </div>
            </div>
          ) : null}

          {user && baselineForecast ? (
            <form className="inline-form" onSubmit={handleEvaluateOutcome}>
              <div className="field">
                <label htmlFor="eval-price">Realized Price (₹)</label>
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
                <label htmlFor="eval-bench">Benchmark Return</label>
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
                <label htmlFor="eval-time">Realized At (ISO UTC, optional)</label>
                <input
                  id="eval-time"
                  className="input mono"
                  placeholder="Defaults to now"
                  value={evalRealizedAt}
                  onChange={(e) => setEvalRealizedAt(e.target.value)}
                />
              </div>
              <button type="submit" className="btn btn-sm">
                Record Outcome Evaluation
              </button>
            </form>
          ) : null}
          {evalFeedback ? <div className="small muted">{evalFeedback}</div> : null}
        </div>
      </details>

      {twoStageClaimId ? (
        <TwoStageConfirmModal
          claimId={twoStageClaimId}
          onClose={() => setTwoStageClaimId(null)}
          onCompleted={handleTwoStageCompleted}
        />
      ) : null}
    </section>
  );
}
