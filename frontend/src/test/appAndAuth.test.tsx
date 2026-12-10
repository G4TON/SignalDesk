import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import App from "../App";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";

describe("App Navigation, AuthModal & Accessibility", () => {
  it("renders skip link, drift guard banner, switches tabs, and supports Escape on AuthModal", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "getHealth").mockResolvedValue({
      status: "ok",
      service: "SignalDesk AI",
      version: "0.1.0",
      database_ok: true,
      model_version: "signaldesk-model-v1.0.0",
      formula_version: "deterministic-formula-v1.0.0",
      signals_suspended: true,
      timestamp_utc: "2026-12-10T04:00:00Z",
    });
    vi.spyOn(api, "getReliability").mockResolvedValue({
      model_version: "signaldesk-model-v1.0.0",
      formula_version: "deterministic-formula-v1.0.0",
      evaluated_forecasts: 3,
      directional_accuracy: 0.33,
      mean_absolute_error: 0.25,
      interval_coverage_rate: 0.33,
      benchmark_excess_return: -0.2,
      drift_score: 0.45,
      is_calibrated: false,
      signals_suspended: true,
      suspension_reason: "Drift exceeded threshold.",
      evaluated_at: "2026-12-10T04:00:00Z",
    });
    vi.spyOn(api, "listInstruments").mockResolvedValue([
      {
        instrument_id: "NSE:TCS",
        company_id: "COMP_TCS",
        exchange: "NSE",
        ticker: "TCS",
        isin: "INE467B01029",
        company_name: "Tata Consultancy Services Limited",
        sector: "Information Technology",
        status: "ACTIVE",
        previous_tickers: [],
        delisted_at: null,
      },
    ]);
    vi.spyOn(api, "listScans").mockResolvedValue([]);
    vi.spyOn(api, "listSignals").mockResolvedValue([]);
    vi.spyOn(api, "getEvidenceOverview").mockResolvedValue({
      instrument_id: "NSE:TCS",
      claims: [],
      independent_sources_count: 0,
      syndicated_copies_count: 0,
      retrieved_at: "2026-12-10T04:00:00Z",
    });

    render(<App />);

    expect(screen.getByRole("link", { name: /Skip to main content/i })).toBeInTheDocument();
    expect(await screen.findByText(/Signals Suspended \(Drift Guard\)/i)).toBeInTheDocument();

    // Open and close AuthModal with Escape
    await user.click(screen.getByRole("button", { name: /Sign In \/ Register/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Switch to Signals tab
    await user.click(screen.getByRole("tab", { name: /Buy \/ Sell Signals/i }));
    await waitFor(() => {
      expect(screen.getByText(/Signals Paused \(Reliability Guard\)/i)).toBeInTheDocument();
    });

    // Switch to Research & Evidence tab
    await user.click(screen.getByRole("tab", { name: /Research & Evidence/i }));
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /Research & Evidence/i })).toBeInTheDocument();
    });
  });

  it("shows readable error banner when backend is offline", async () => {
    vi.spyOn(api, "getHealth").mockRejectedValue(
      new ApiError({
        status: 0,
        code: "BACKEND_UNAVAILABLE",
        message: "Unable to reach the SignalDesk backend API.",
        isNetworkError: true,
      }),
    );
    vi.spyOn(api, "listScans").mockResolvedValue([]);

    render(<App />);

    expect(await screen.findByText(/Backend Connection Unavailable/i)).toBeInTheDocument();
    expect(screen.getByText("Backend Offline")).toBeInTheDocument();
  });
});
