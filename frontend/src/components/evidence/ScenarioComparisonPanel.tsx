import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, Sparkles, Zap } from "lucide-react";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
import { useLanguage } from "../../context/LanguageContext";
import { useVoice } from "../../context/VoiceContext";
import type { ClaimOut, ForecastOut, ScenarioOut, UserPublic } from "../../types/api";
import { formatInr, formatPct, formatSignedPct } from "../../utils/format";
import { sanitizeDisplayText } from "../../utils/security";
import { RunScopeBadge } from "../StatusBadges";
import { VoiceBriefingButton } from "../VoiceBriefingButton";

interface ScenarioComparisonPanelProps {
  instrumentId: string;
  user: UserPublic | null;
  baselineForecast: ForecastOut | null;
  claims: ClaimOut[];
  onOpenAuth: () => void;
  onScenarioUpdated?: (scenario: ScenarioOut | null, forecast: ForecastOut | null) => void;
  onInspectScenarioDebate?: (scenario: ScenarioOut, forecast: ForecastOut | null) => void;
}

function getProjectedEndPrice(forecast: ForecastOut | null): number | null {
  if (!forecast) return null;
  const pts = forecast.projected_series;
  if (Array.isArray(pts) && pts.length > 0) {
    return pts[pts.length - 1]?.central_price ?? forecast.starting_price;
  }
  return Number((forecast.starting_price * (1 + forecast.central_estimate)).toFixed(2));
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
  onScenarioUpdated,
  onInspectScenarioDebate,
}: ScenarioComparisonPanelProps) {
  const { language, t } = useLanguage();
  const { autoVoiceEnabled, speak } = useVoice();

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
        if (!cancelled) {
          setScenarioForecast(fct);
          onScenarioUpdated?.(activeScenario, fct);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setScenarioForecast(null);
          onScenarioUpdated?.(activeScenario, null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeScenario, onScenarioUpdated]);

  function notify(kind: "info" | "error", text: string) {
    setFeedback({ kind, text });
    if (autoVoiceEnabled) {
      speak(text, {
        id: "scenario-fb",
        language,
        priority: kind === "error" ? "assertive" : "polite",
      });
    }
  }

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
      notify("info", `Created isolated Scenario "${scen.name}".`);
      await refreshScenarios();
      setSelectedScenarioId(scen.scenario_id);
    } catch (err) {
      notify("error", err instanceof ApiError ? err.message : "Failed to create scenario.");
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyShock(e: FormEvent) {
    e.preventDefault();
    if (!activeScenario) return;
    const pricePct = Number(shockPricePct);
    const volMult = Number(shockVolMult);
    const sentDelta = Number(shockSentDelta);
    if (!Number.isFinite(pricePct) || !Number.isFinite(volMult) || !Number.isFinite(sentDelta)) {
      notify(
        "error",
        language === "hi"
          ? "कृपया झटके के लिए मान्य संख्याएं दर्ज करें।"
          : "Enter valid numeric shock parameters.",
      );
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const fct = await api.applyMarketShock(activeScenario.scenario_id, {
        shock_name: shockName.trim(),
        price_shock_pct: pricePct,
        volatility_multiplier: volMult,
        sentiment_delta: sentDelta,
        description: shockDesc.trim(),
      });
      setScenarioForecast(fct);
      notify(
        "info",
        language === "hi"
          ? `झटका "${shockName}" केवल काल्पनिक परिदृश्य में लागू किया गया (मुख्य डेटा सुरक्षित)।`
          : `Applied shock "${shockName}" to Scenario only (Baseline untouched).`,
      );
      await refreshScenarios();
    } catch (err) {
      notify("error", err instanceof ApiError ? err.message : "Failed to apply market shock.");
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
      notify(
        "info",
        language === "hi"
          ? "परिदृश्य अनुमान वापस ले लिया गया और परिदृश्य रद्द हो गया।"
          : "Scenario assumption withdrawn and scenario invalidated.",
      );
      await refreshScenarios();
    } catch (err) {
      notify("error", err instanceof ApiError ? err.message : "Failed to withdraw assumption.");
    } finally {
      setBusy(false);
    }
  }

  const comparisonBrief =
    baselineForecast && scenarioForecast
      ? language === "hi"
        ? `मुख्य अनुमान ${formatSignedPct(baselineForecast.central_estimate)} है, जबकि काल्पनिक परिदृश्य अनुमान ${formatSignedPct(scenarioForecast.central_estimate)} है। मुख्य परिणाम अप्रभावित हैं।`
        : `Baseline estimate is ${formatSignedPct(baselineForecast.central_estimate)}, compared to Scenario estimate ${formatSignedPct(scenarioForecast.central_estimate)}. Baseline remains protected.`
      : "";

  return (
    <div className="panel stack-md" data-tour="scenario-panel">
      <div className="split-row">
        <div className="row-wrap">
          <Sparkles size={18} className="text-scenario" aria-hidden="true" />
          <h3 className="card-title">{t.scenarios.heading}</h3>
        </div>
        <div className="row-wrap">
          {comparisonBrief ? <VoiceBriefingButton text={comparisonBrief} language={language} /> : null}
          <RunScopeBadge scope="BASELINE" />
          <RunScopeBadge scope="SCENARIO" />
        </div>
      </div>

      <div className="banner banner-scenario small">
        <AlertTriangle size={15} className="text-scenario" aria-hidden="true" />
        <span>{t.scenarios.infoBanner}</span>
      </div>

      {!user ? (
        <div>
          <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAuth}>
            {t.scenarios.signInBtn}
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

          <div className="grid-2" data-tour="scenario-compare">
            <div className="panel-elevated stack-sm">
              <div className="split-row">
                <strong>{t.scenarios.baselineProtected}</strong>
                <RunScopeBadge scope="BASELINE" />
              </div>
              {baselineForecast ? (
                <div className="stack-sm">
                  <div className="metrics-grid">
                    <div className="metric-tile">
                      <div className="metric-label">{t.scenarios.projectedTarget}</div>
                      <div className="metric-value mono">
                        {formatInr(getProjectedEndPrice(baselineForecast))}
                      </div>
                      <div className="small muted mono">
                        {t.scenarios.startPricePrefix} {formatInr(baselineForecast.starting_price)}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">{t.scenarios.estReturn}</div>
                      <div className="metric-value mono">
                        {formatSignedPct(baselineForecast.central_estimate)}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">{t.scenarios.downside}</div>
                      <div className="metric-value mono text-negative">
                        {formatSignedPct(baselineForecast.downside_estimate)}
                      </div>
                    </div>
                    <div className="metric-tile">
                      <div className="metric-label">{t.scenarios.uncertainty}</div>
                      <div className="metric-value mono">
                        {formatPct(baselineForecast.forecast_uncertainty, 2)}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="small muted">
                  {t.scenarios.runDebateFirst} {instrumentId}.
                </div>
              )}
            </div>

            <div
              className="panel-elevated stack-sm"
              style={{ borderColor: "var(--scenario-border)" }}
            >
              <div className="split-row">
                <strong>{t.scenarios.scenarioHypothetical}</strong>
                <div className="row-wrap">
                  {activeScenario && onInspectScenarioDebate ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => onInspectScenarioDebate(activeScenario, scenarioForecast)}
                    >
                      {t.scenarios.openInDebateBtn}
                    </button>
                  ) : null}
                  <RunScopeBadge scope="SCENARIO" />
                </div>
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
                          <div className="metric-label">{t.scenarios.scenPrice}</div>
                          <div className="metric-value mono">
                            {formatInr(getProjectedEndPrice(scenarioForecast))}
                          </div>
                          <div className="small muted mono">
                            {t.scenarios.startPricePrefix}{" "}
                            {formatInr(scenarioForecast.starting_price)}
                          </div>
                        </div>
                        <div className="metric-tile">
                          <div className="metric-label">{t.scenarios.scenReturn}</div>
                          <div className="metric-value mono">
                            {formatSignedPct(scenarioForecast.central_estimate)}
                          </div>
                        </div>
                        <div className="metric-tile">
                          <div className="metric-label">{t.scenarios.downside}</div>
                          <div className="metric-value mono text-negative">
                            {formatSignedPct(scenarioForecast.downside_estimate)}
                          </div>
                        </div>
                        <div className="metric-tile">
                          <div className="metric-label">{t.scenarios.uncertainty}</div>
                          <div className="metric-value mono">
                            {formatPct(scenarioForecast.forecast_uncertainty, 2)}
                          </div>
                        </div>
                      </div>

                      {baselineForecast &&
                      baselineForecast.forecast_id === activeScenario.baseline_forecast_id ? (
                        <div className="banner banner-scenario small stack-sm">
                          <div className="mono">
                            {t.scenarios.diffPrefix}{" "}
                            {formatSignedPct(
                              scenarioForecast.central_estimate -
                                baselineForecast.central_estimate,
                            )}{" "}
                            ·{" "}
                            {formatInr(
                              (getProjectedEndPrice(scenarioForecast) ?? 0) -
                                (getProjectedEndPrice(baselineForecast) ?? 0),
                            )}
                          </div>
                          <div>
                            <strong>{t.scenarios.whyChangedTitle}</strong>{" "}
                            <span className="muted">{t.scenarios.whyChangedNote}</span>
                          </div>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </div>
              ) : (
                <div className="small muted">{t.scenarios.noScenariosYet}</div>
              )}
            </div>
          </div>

          <div className="grid-2" data-tour="scenario-create">
            <form className="panel-elevated stack-sm" onSubmit={handleCreateScenario}>
              <h4 className="card-title">{t.scenarios.newScenario}</h4>
              <div className="field">
                <label htmlFor="scen-name">{t.scenarios.nameLabel}</label>
                <input
                  id="scen-name"
                  className="input"
                  required
                  minLength={2}
                  value={scenarioName}
                  onChange={(e) => setScenarioName(e.target.value)}
                  placeholder={t.scenarios.namePlaceholder}
                />
              </div>
              {claims.length > 0 ? (
                <div className="field">
                  <label>{t.scenarios.includeClaims}</label>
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
                <label htmlFor="scen-notes">{t.scenarios.notesLabel}</label>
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
                  {t.scenarios.createBtn}
                </button>
              </div>
            </form>

            {activeScenario ? (
              <div className="panel-elevated stack-sm" data-tour="scenario-shock">
                <h4 className="card-title">{t.scenarios.shockHeading}</h4>
                <form className="stack-sm" onSubmit={handleApplyShock}>
                  <div className="grid-2">
                    <div className="field">
                      <label htmlFor="shock-name">{t.scenarios.shockName}</label>
                      <input
                        id="shock-name"
                        className="input"
                        required
                        value={shockName}
                        onChange={(e) => setShockName(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="shock-pct">{t.scenarios.priceShock}</label>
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
                      <label htmlFor="shock-vol">{t.scenarios.volMult}</label>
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
                      <label htmlFor="shock-sent">{t.scenarios.sentDelta}</label>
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
                    <label htmlFor="shock-desc">{t.scenarios.descLabel}</label>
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
                    {t.scenarios.applyShockBtn}
                  </button>
                </form>

                <form className="inline-form" onSubmit={handleWithdrawAssumption}>
                  <div className="field" style={{ flex: 1 }}>
                    <label htmlFor="withdraw-reason">{t.scenarios.withdrawReason}</label>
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
                    {t.scenarios.invalidateBtn}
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
