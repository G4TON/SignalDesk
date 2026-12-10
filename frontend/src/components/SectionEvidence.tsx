import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import type {
  ConfirmCompleteResponse,
  EvidenceOverviewResponse,
  FactualStatus,
  FakeDisputeStatus,
  ForecastOut,
  InstrumentOut,
  ModelReliabilityResponse,
  SecurityStatus,
  UserPublic,
} from "../types/api";
import { EmptyStatePanel, ErrorBanner, LoadingPanel } from "./EmptyErrorState";
import type { AppLanguage } from "../utils/beginnerGuide";
import { TwoStageConfirmModal } from "./TwoStageConfirmModal";
import { AuditReliabilityPanel } from "./evidence/AuditReliabilityPanel";
import { ClaimCard } from "./evidence/ClaimCard";
import { DebatePanel } from "./evidence/DebatePanel";
import { ScenarioComparisonPanel } from "./evidence/ScenarioComparisonPanel";
import { SubmitClaimPanel } from "./evidence/SubmitClaimPanel";

interface SectionEvidenceProps {
  instruments: InstrumentOut[];
  selectedInstrumentId: string;
  onSelectInstrument: (instrumentId: string) => void;
  user: UserPublic | null;
  onOpenAuth: () => void;
  reliability: ModelReliabilityResponse | null;
  onRefreshReliability: () => void;
  language?: AppLanguage;
}

type EvidenceTab = "CLAIMS" | "DEBATE" | "SCENARIOS" | "AUDIT";

/**
 * Section C — Evidence explorer, 3-axis claim verification, live feed submission,
 * 4-agent debate, Baseline vs. Scenario isolation, and audit history.
 */
export function SectionEvidence({
  instruments,
  selectedInstrumentId,
  onSelectInstrument,
  user,
  onOpenAuth,
  reliability,
  onRefreshReliability,
  language = "en",
}: SectionEvidenceProps) {
  const [subTab, setSubTab] = useState<EvidenceTab>("CLAIMS");
  const [overview, setOverview] = useState<EvidenceOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [factualFilter, setFactualFilter] = useState<"" | FactualStatus>("");
  const [fakeFilter, setFakeFilter] = useState<"" | FakeDisputeStatus>("");
  const [securityFilter, setSecurityFilter] = useState<"" | SecurityStatus>("");

  const [baselineForecast, setBaselineForecast] = useState<ForecastOut | null>(null);
  const [debateLoading, setDebateLoading] = useState(false);

  const [twoStageClaimId, setTwoStageClaimId] = useState<string | null>(null);
  const [twoStageFeedback, setTwoStageFeedback] = useState<Record<string, string>>({});

  const activeInstrumentId = selectedInstrumentId || instruments[0]?.instrument_id || "";
  const loadReqIdRef = useRef(0);

  const loadEvidenceAndDebate = useCallback(async () => {
    const reqId = ++loadReqIdRef.current;
    if (!activeInstrumentId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [ev, sigs] = await Promise.all([
        api.getEvidenceOverview(activeInstrumentId),
        api.listSignals({ run_scope: "BASELINE", instrument_id: activeInstrumentId }).catch(() => []),
      ]);
      if (reqId !== loadReqIdRef.current) return;
      setOverview(ev);

      if (sigs[0]) {
        const fct = await api.getForecast(sigs[0].forecast_id).catch(() => null);
        if (reqId !== loadReqIdRef.current) return;
        setBaselineForecast(fct);
      } else {
        setBaselineForecast(null);
      }
    } catch (err) {
      if (reqId !== loadReqIdRef.current) return;
      setError(err instanceof ApiError ? err.message : "Failed to load research evidence.");
    } finally {
      if (reqId === loadReqIdRef.current) setLoading(false);
    }
  }, [activeInstrumentId]);

  useEffect(() => {
    void loadEvidenceAndDebate();
  }, [loadEvidenceAndDebate]);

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
      setError(err instanceof ApiError ? err.message : "Failed to run 4-agent debate.");
    } finally {
      setDebateLoading(false);
    }
  }

  function handleTwoStageCompleted(res: ConfirmCompleteResponse) {
    setTwoStageClaimId(null);
    setTwoStageFeedback((prev) => ({
      ...prev,
      [res.claim_id]: `${res.message} (Evidence v${res.evidence_version}, Baseline unaffected: ${res.baseline_unaffected ? "Yes" : "No"}).`,
    }));
    void loadEvidenceAndDebate();
  }

  return (
    <section className="stack-md" aria-labelledby="evidence-heading">
      <div className="panel stack-md">
        <div className="split-row">
          <div>
            <h2 id="evidence-heading" className="section-title">
              Research &amp; Evidence
            </h2>
            <p className="small muted" style={{ margin: "2px 0 0" }}>
              See verified facts, spot rumors or prompt injections, and test what-if scenarios
              separately from baseline data.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void loadEvidenceAndDebate()}>
            <RefreshCw size={13} aria-hidden="true" />
            Refresh
          </button>
        </div>

        <div className="split-row">
          <div className="field" style={{ minWidth: 260 }}>
            <label htmlFor="ev-instrument">Select Stock</label>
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

          {overview ? (
            <div className="row-wrap">
              <span className="badge badge-info mono">{overview.claims.length} Claim(s)</span>
              <span className="badge badge-positive mono">
                {overview.independent_sources_count} Independent Source(s)
              </span>
              <span className="badge badge-warning mono">
                {overview.syndicated_copies_count} Syndicated Copy(ies)
              </span>
            </div>
          ) : null}
        </div>

        <div className="subtabs" role="tablist" aria-label="Research Views">
          <button
            id="subtab-claims"
            type="button"
            role="tab"
            className="subtab"
            aria-selected={subTab === "CLAIMS"}
            aria-controls="subpanel-claims"
            onClick={() => setSubTab("CLAIMS")}
          >
            Claims &amp; Verification ({filteredClaims.length})
          </button>
          <button
            id="subtab-debate"
            type="button"
            role="tab"
            className="subtab"
            aria-selected={subTab === "DEBATE"}
            aria-controls="subpanel-debate"
            onClick={() => setSubTab("DEBATE")}
          >
            AI Debate (Bull / Bear / Risk / Judge)
          </button>
          <button
            id="subtab-scenarios"
            type="button"
            role="tab"
            className="subtab"
            aria-selected={subTab === "SCENARIOS"}
            aria-controls="subpanel-scenarios"
            onClick={() => setSubTab("SCENARIOS")}
          >
            Baseline vs. What-If Scenario
          </button>
          <button
            id="subtab-audit"
            type="button"
            role="tab"
            className="subtab"
            aria-selected={subTab === "AUDIT"}
            aria-controls="subpanel-audit"
            onClick={() => setSubTab("AUDIT")}
          >
            Confirmation History &amp; Audit
          </button>
        </div>
      </div>

      {error ? (
        <ErrorBanner title="Evidence Load Error" message={error} onRetry={loadEvidenceAndDebate} />
      ) : null}

      {subTab === "CLAIMS" ? (
        <div
          id="subpanel-claims"
          role="tabpanel"
          aria-labelledby="subtab-claims"
          className="stack-md"
        >
          <SubmitClaimPanel
            instrumentId={activeInstrumentId}
            user={user}
            onOpenAuth={onOpenAuth}
            onSubmitted={async (rerunAfter) => {
              if (rerunAfter) await handleGenerateDebate();
              await loadEvidenceAndDebate();
            }}
          />

          <div className="inline-form">
            <div className="field" style={{ minWidth: 150 }}>
              <label htmlFor="ev-factual-filter">Factual</label>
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
            <div className="field" style={{ minWidth: 155 }}>
              <label htmlFor="ev-fake-filter">Fake / Dispute</label>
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
            <div className="field" style={{ minWidth: 155 }}>
              <label htmlFor="ev-sec-filter">Security</label>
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

          {loading ? (
            <LoadingPanel label="Loading verified claims..." />
          ) : filteredClaims.length === 0 ? (
            <EmptyStatePanel
              title="No matching claims"
              description="Clear filters or submit a claim above."
            />
          ) : (
            <div className="stack-md">
              {filteredClaims.map((claim) => (
                <ClaimCard
                  key={claim.claim_id}
                  claim={claim}
                  user={user}
                  onOpenAuth={onOpenAuth}
                  onChanged={loadEvidenceAndDebate}
                  onOpenTwoStage={setTwoStageClaimId}
                  externalFeedback={twoStageFeedback[claim.claim_id]}
                />
              ))}
            </div>
          )}
        </div>
      ) : null}

      {subTab === "DEBATE" ? (
        <div id="subpanel-debate" role="tabpanel" aria-labelledby="subtab-debate">
          <DebatePanel
            instrumentId={activeInstrumentId}
            baselineForecast={baselineForecast}
            loading={debateLoading}
            onRefreshDebate={() => void handleGenerateDebate()}
            language={language}
          />
        </div>
      ) : null}

      {subTab === "SCENARIOS" ? (
        <div id="subpanel-scenarios" role="tabpanel" aria-labelledby="subtab-scenarios">
          <ScenarioComparisonPanel
            instrumentId={activeInstrumentId}
            user={user}
            baselineForecast={baselineForecast}
            claims={overview?.claims ?? []}
            onOpenAuth={onOpenAuth}
          />
        </div>
      ) : null}

      {subTab === "AUDIT" ? (
        <div id="subpanel-audit" role="tabpanel" aria-labelledby="subtab-audit">
          <AuditReliabilityPanel
            user={user}
            baselineForecast={baselineForecast}
            reliability={reliability}
            onRefreshReliability={onRefreshReliability}
          />
        </div>
      ) : null}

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
