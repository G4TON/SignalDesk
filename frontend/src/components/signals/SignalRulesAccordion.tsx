import { useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
import type { ForecastOut, SignalOut, SignalState } from "../../types/api";
import { sanitizeDisplayText } from "../../utils/security";
import { ErrorBanner } from "../EmptyErrorState";

const ALLOWED_TRANSITIONS: Record<SignalState, SignalState[]> = {
  NO_SIGNAL: ["WATCH", "BUY_CONDITION_MET", "WAIT"],
  WATCH: ["BUY_CONDITION_MET", "WAIT", "RECHECK_REQUIRED", "EXPIRED", "NO_SIGNAL"],
  BUY_CONDITION_MET: [
    "HOLD",
    "WAIT",
    "RECHECK_REQUIRED",
    "EXPIRED",
    "EXIT_CONDITION_MET",
  ],
  HOLD: ["EXIT_CONDITION_MET", "RECHECK_REQUIRED", "EXPIRED", "CLOSED"],
  EXIT_CONDITION_MET: ["CLOSED", "RECHECK_REQUIRED", "EXPIRED"],
  WAIT: ["WATCH", "BUY_CONDITION_MET", "RECHECK_REQUIRED", "EXPIRED", "NO_SIGNAL"],
  RECHECK_REQUIRED: [
    "WATCH",
    "BUY_CONDITION_MET",
    "HOLD",
    "WAIT",
    "EXPIRED",
    "NO_SIGNAL",
  ],
  EXPIRED: ["RECHECK_REQUIRED", "CLOSED"],
  CLOSED: [],
};

interface SignalRulesAccordionProps {
  signal: SignalOut;
  forecast: ForecastOut | null;
  onTransitioned: (updated: SignalOut) => void;
}

/**
 * Expandable entry/exit/invalidation rule details and controlled state transition form.
 */
export function SignalRulesAccordion({
  signal,
  forecast,
  onTransitioned,
}: SignalRulesAccordionProps) {
  const nextStates = ALLOWED_TRANSITIONS[signal.state];
  const [targetState, setTargetState] = useState<SignalState>(nextStates[0] ?? "WATCH");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (nextStates[0]) setTargetState(nextStates[0]);
    setError(null);
  }, [signal.signal_id, signal.state, nextStates]);

  async function handleTransition(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const updated = await api.transitionSignal(signal.signal_id, {
        target_state: targetState,
        reason: reason.trim(),
      });
      setReason("");
      onTransitioned(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Signal state transition rejected.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <details className="accordion">
      <summary>
        <span>Signal Rules, Invalidation &amp; State Transition</span>
        <span className="small muted">Expand</span>
      </summary>
      <div className="accordion-body stack-md small">
        <div>
          <strong>Entry Rule:</strong>{" "}
          <span className="muted">{sanitizeDisplayText(signal.entry_conditions)}</span>
        </div>
        <div>
          <strong>Exit / Invalidation:</strong>{" "}
          <span className="muted">{sanitizeDisplayText(signal.thesis_invalidation)}</span>
        </div>
        {forecast ? (
          <div>
            <strong>Plain-Language Summary:</strong>{" "}
            <span className="muted">{sanitizeDisplayText(forecast.simple_explanation)}</span>
          </div>
        ) : null}

        {error ? <ErrorBanner title="Transition Rejected" message={error} /> : null}

        {nextStates.length > 0 ? (
          <form className="stack-sm" onSubmit={handleTransition}>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="sig-target-state">Target State</label>
                <select
                  id="sig-target-state"
                  className="select"
                  value={targetState}
                  onChange={(e) => setTargetState(e.target.value as SignalState)}
                >
                  {nextStates.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="sig-transition-reason">Transition Reason</label>
                <input
                  id="sig-transition-reason"
                  className="input"
                  type="text"
                  required
                  minLength={3}
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Reason for state change"
                />
              </div>
            </div>
            <div>
              <button
                type="submit"
                className="btn btn-sm"
                disabled={submitting || reason.trim().length < 3}
              >
                {submitting ? "Updating..." : "Apply State Transition"}
              </button>
            </div>
          </form>
        ) : (
          <div className="muted">Signal is in terminal state ({signal.state}).</div>
        )}
      </div>
    </details>
  );
}
