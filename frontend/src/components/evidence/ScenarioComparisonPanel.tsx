import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, Sparkles, Zap } from "lucide-react";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
import type {
  ClaimOut,
  ForecastOut,
  ScenarioOut,
  UserPublic,
} from "../../types/api";
import { formatInr, formatPct, formatSignedPct } from "../../utils/format";
import { sanitizeDisplayText } from "../../utils/security";
import { RunScopeBadge } from "../StatusBadges";

interface ScenarioComparisonPanelProps {
  instrumentId: string;
  user: UserPublic | null;
  baselineForecast: ForecastOut | null;
  claims: ClaimOut[];
  onOpenAuth: () => void;
}

/**
 * Isolated Baseline vs. Hypothetical Scenario comparison, market shock runner,
 * and assumption withdrawal panel.
 */
export function ScenarioComparisonPanel({
  instrumentId,
  user,
  baselineForecast,
  claims,
  onOpenAuth,
}: ScenarioComparisonPanelProps) {
  const [scenarios, setScenarios] = useState<ScenarioOut[]>([]);
  const [selectedScenarioId, setSelectedScenarioId] = useState("");
  const [scenarioForecast, setScenarioForecast] = useState<ForecastOut | null>(null);
  const [scenarioName, setScenarioName] = useState("");
  const [scenarioClaimIds, setScenarioClaimIds] = useState<string[]>([]);
  const [scenarioNotes, setScenarioNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "info" | "error"; text: string } | null>(null);

  const [shockName, setShockName] = useState("Margin Pressure Shock");
  const [shockPricePct, setShockPricePct] = useState("-0.08");
  const [shockVolMult, setShockVolMult] = useState("1.5");
  const [shockSentDelta, setShockSentDelta] = useState("-0.20");
  const [shockDesc, setShockDesc] = useState("Hypothetical macro stress test.");
  const [withdrawReason, setWithdrawReason] = useState("");

  async function refreshScenarios() {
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
      // ignore transient error
    }
  }

  useEffect(() => {
    void refreshScenarios();
  }, [user]);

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

  async function handleCreateScenario(e: FormEvent) {
    e.preventDefault();
    if (!baselineForecast) return;
    setBusy(true);
    setFeedback(null);
    try {
      const scen = await api.createScenario({
        name: scenarioName.trim(),
        baseline_forecast_id: baselineForecast.forecast_id,
        included_claim_ids: scenarioClaimIds,
        notes: scenarioNotes.trim() || null,
      });
      setScenarioName("");
      setScenarioNotes("");
      setFeedback({ kind: "info", text: `Created isolated Scenario "${scen.name}".` });
      await refreshScenarios();
      setSelectedScenarioId(scen.scenario_id);
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Failed to create scenario.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyShock(e: FormEvent) {
    e.preventDefault();
    if (!activeScenario) return;
    setBusy(true);
    setFeedback(null);
    try {
      const fct = await api.applyMarketShock(activeScenario.scenario_id, {
        shock_name: shockName.trim(),
        price_shock_pct: Number.parseFloat(shockPricePct),
        volatility_multiplier: Number.parseFloat(shockVolMult),
        sentiment_delta: Number.parseFloat(shockSentDelta),
        description: shockDesc.trim(),
      });
      setScenarioForecast(fct);
      setFeedback({
        kind: "info",
        text: `Applied shock "${shockName}" to Scenario only (Baseline untouched).`,
      });
      await refreshScenarios();
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Failed to apply market shock.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleWithdrawAssumption(e: FormEvent) {
    e.preventDefault();
    if (!activeScenario) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.withdrawScenarioAssumption(activeScenario.scenario_id, {
        reason: withdrawReason.trim(),
      });
      setWithdrawReason("");
      setFeedback({
        kind: "info",
        text: "Scenario assumption withdrawn and scenario invalidated.",
      });
      await refreshScenarios();
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Failed to withdraw assumption.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel stack-md">
      <div className="split-row">
        <div className="row-wrap">
          <Sparkles size={18} className="text-scenario" aria-hidden="true" />
          <h3 className="card-title">Baseline vs. What-If Scenario</h3>
        </div>
        <div className="row-wrap">
          <RunScopeBadge scope="BASELINE" />
          <RunScopeBadge scope="SCENARIO" />
        </div>
      </div>

      <div className="banner banner-scenario small">
        <AlertTriangle size={15} className="text-scenario" aria-hidden="true" />
        <span>
          Baseline stays protected with verified facts only. Scenarios test hypothetical what-if
          assumptions separately.
        </span>
      </div>

      {!user ? (
        <div>
          <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAuth}>
            Sign in to test What-If Scenarios
          </button>
        </div>
      ) : (
        <div className="stack-md">
          {feedback ? (
            <div
              className={`banner small ${feedback.kind === "error" ? "banner-danger" : "banner-info"}`}
              role="status"
            >
              {feedback.text}
            </div>
          ) : null}

          <div className="grid-2">
            <div className="panel-elevated stack-sm">
              <div className="split-row">
                <strong>BASELINE (Protected)</strong>
                <RunScopeBadge scope="BASELINE" />
              </div>
              {baselineForecast ? (
                <div className="metrics-grid">
                  <div className="metric-tile">
                    <div className="metric-label">Price</div>
                    <div className="metric-value mono">
                      {formatInr(baselineForecast.starting_price)}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Est. Return</div>
                    <div className="metric-value mono">
                      {formatSignedPct(baselineForecast.central_estimate)}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Downside</div>
                    <div className="metric-value mono text-negative">
                      {formatSignedPct(baselineForecast.downside_estimate)}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-label">Uncertainty</div>
                    <div className="metric-value mono">
                      {formatPct(baselineForecast.forecast_uncertainty, 2)}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="small muted">
                  Run AI Debate first to create a Baseline forecast for {instrumentId}.
                </div>
              )}
            </div>

            <div
              className="panel-elevated stack-sm"
              style={{ borderColor: "var(--scenario-border)" }}
            >
              <div className="split-row">
                <strong>SCENARIO (Hypothetical)</strong>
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
                          <div className="metric-label">Scenario Price</div>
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
                          <div className="metric-label">Downside</div>
                          <div className="metric-value mono text-negative">
                            {formatSignedPct(scenarioForecast.downside_estimate)}
                          </div>
                        </div>
                        <div className="metric-tile">
                          <div className="metric-label">Uncertainty</div>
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
                          )}
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </div>
              ) : (
                <div className="small muted">No scenarios yet. Create one below.</div>
              )}
            </div>
          </div>

          <div className="grid-2">
            <form className="panel-elevated stack-sm" onSubmit={handleCreateScenario}>
              <h4 className="card-title">New Scenario</h4>
              <div className="field">
                <label htmlFor="scen-name">Name</label>
                <input
                  id="scen-name"
                  className="input"
                  required
                  minLength={2}
                  value={scenarioName}
                  onChange={(e) => setScenarioName(e.target.value)}
                  placeholder="e.g., Margin Stress Case"
                />
              </div>
              {claims.length > 0 ? (
                <div className="field">
                  <label>Include Claims (Optional)</label>
                  <div className="stack-sm" style={{ maxHeight: 110, overflowY: "auto" }}>
                    {claims.map((c) => (
                      <label
                        key={c.claim_id}
                        className="row-wrap small"
                        style={{ cursor: "pointer" }}
                      >
                        <input
                          type="checkbox"
                          checked={scenarioClaimIds.includes(c.claim_id)}
                          onChange={(e) =>
                            setScenarioClaimIds((prev) =>
                              e.target.checked
                                ? [...prev, c.claim_id]
                                : prev.filter((id) => id !== c.claim_id),
                            )
                          }
                        />
                        <span>
                          [{c.factual_status}/{c.fake_dispute_status}]{" "}
                          {sanitizeDisplayText(c.claim_text.slice(0, 70))}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              ) : null}
              <div className="field">
                <label htmlFor="scen-notes">Notes (Optional)</label>
                <input
                  id="scen-notes"
                  className="input"
                  value={scenarioNotes}
                  onChange={(e) => setScenarioNotes(e.target.value)}
                />
              </div>
              <div>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={busy || !baselineForecast || scenarioName.trim().length < 2}
                >
                  Create Scenario
                </button>
              </div>
            </form>

            {activeScenario ? (
              <div className="panel-elevated stack-sm">
                <h4 className="card-title">Apply Market Shock or Withdraw</h4>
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
                      <label htmlFor="shock-pct">Price Shock (-0.6 to +0.6)</label>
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
                      <label htmlFor="shock-vol">Volatility Mult</label>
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
                      <label htmlFor="shock-sent">Sentiment Delta</label>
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
                    <label htmlFor="shock-desc">Description</label>
                    <input
                      id="shock-desc"
                      className="input"
                      required
                      minLength={5}
                      value={shockDesc}
                      onChange={(e) => setShockDesc(e.target.value)}
                    />
                  </div>
                  <button
                    type="submit"
                    className="btn btn-warning btn-sm"
                    disabled={busy || activeScenario.status !== "ACTIVE"}
                  >
                    <Zap size={13} aria-hidden="true" />
                    Apply Shock
                  </button>
                </form>

                <form className="inline-form" onSubmit={handleWithdrawAssumption}>
                  <div className="field" style={{ flex: 1 }}>
                    <label htmlFor="withdraw-reason">Withdraw Reason</label>
                    <input
                      id="withdraw-reason"
                      className="input"
                      required
                      minLength={3}
                      value={withdrawReason}
                      onChange={(e) => setWithdrawReason(e.target.value)}
                    />
                  </div>
                  <button
                    type="submit"
                    className="btn btn-danger btn-sm"
                    disabled={busy || withdrawReason.trim().length < 3}
                  >
                    Invalidate
                  </button>
                </form>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
