import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { api } from "../api/endpoints";
import { SectionEvidence } from "../components/SectionEvidence";
import { SectionPaperTrading } from "../components/SectionPaperTrading";
import type {
  ForecastOut,
  InstrumentOut,
  MarketDataRecordOut,
  PaperPortfolioOut,
  SignalOut,
  UserPublic,
} from "../types/api";

const instruments: InstrumentOut[] = [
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
];

const signedInUser: UserPublic = {
  user_id: "u-1",
  email: "aryan@example.com",
  full_name: "Aryan",
  is_active: true,
  created_at: "2026-12-10T04:00:00Z",
};

const signal: SignalOut = {
  signal_id: "sig-1",
  instrument_id: "NSE:TCS",
  ticker: "TCS",
  forecast_id: "fct-1",
  run_scope: "BASELINE",
  scenario_id: null,
  state: "BUY_CONDITION_MET",
  entry_conditions: "Enter within band.",
  eligible_entry_min: 4050,
  eligible_entry_max: 4160,
  profit_target: 4340,
  risk_threshold: 3990,
  thesis_invalidation: "Stop below 3990.",
  forecast_expiry: "2026-12-30T10:00:00Z",
  estimated_quantity: 24,
  estimated_gross_return: 0.028,
  estimated_net_return: 0.024,
  recheck_reason: null,
  updated_at: "2026-12-10T04:00:00Z",
};

const baseForecast: ForecastOut = {
  forecast_id: "fct-1",
  run_scope: "BASELINE",
  baseline_forecast_id: null,
  scenario_id: null,
  instrument_id: "NSE:TCS",
  ticker: "TCS",
  starting_price: 4120.5,
  price_timestamp: "2026-12-10T04:00:00Z",
  return_definition: "TOTAL_RETURN",
  forecast_horizon: "30D",
  benchmark: "NIFTY 50",
  expected_return: 0.024,
  lower_estimate: -0.018,
  central_estimate: 0.024,
  upper_estimate: 0.066,
  downside_estimate: -0.031,
  forecast_uncertainty: 0.032,
  probability_positive: 0.71,
  transaction_cost_assumptions: { total_round_trip_cost_pct: 0.0042 },
  evidence_ids: ["ev-1"],
  market_snapshot_id: "snap-1",
  model_version: "signaldesk-model-v1.0.0",
  formula_version: "deterministic-formula-v1.0.0",
  generated_at: "2026-12-10T04:01:00Z",
  calibration_notice: "Uncalibrated analytical intervals.",
  simple_explanation: "TCS baseline explanation.",
  projected_series: [
    {
      day_offset: 0,
      date_label: "2026-12-10",
      lower_price: 4120.5,
      central_price: 4120.5,
      upper_price: 4120.5,
      downside_price: 4120.5,
    },
    {
      day_offset: 30,
      date_label: "2027-01-09",
      lower_price: 4046.3,
      central_price: 4219.4,
      upper_price: 4392.4,
      downside_price: 3992.8,
    },
  ],
  agent_debate: [
    {
      message_id: "m-bull",
      agent_identity: "bull-agent",
      authorized_role: "BULL",
      timestamp_utc: "2026-12-10T04:00:30Z",
      schema_version: "1.0",
      evidence_ids: ["ev-1"],
      summary: "Strong BFSI pipeline.",
      key_points: ["Resilient margins"],
      risk_flags: [],
    },
  ],
};

const marketData: MarketDataRecordOut = {
  snapshot_id: "snap-1",
  instrument_id: "NSE:TCS",
  company_id: "COMP_TCS",
  exchange: "NSE",
  ticker: "TCS",
  isin: "INE467B01029",
  provider: "yfinance",
  source_url: "https://www.nseindia.com",
  event_time: "2026-12-10T04:00:00Z",
  published_at: "2026-12-10T04:00:00Z",
  updated_at: "2026-12-10T04:00:00Z",
  fetched_at: "2026-12-10T04:00:00Z",
  timestamp_utc: "2026-12-10T04:00:00Z",
  currency: "INR",
  raw_price: 4120.5,
  adjusted_price: 4120.5,
  adjustment_basis: "SPLIT_AND_DIVIDEND_ADJUSTED",
  volume: 2450000,
  corporate_action_id: null,
  source_version: "v1",
  is_cached_fallback: false,
  market_session_status: "OPEN",
  is_halted: false,
  circuit_limit_hit: false,
  data_freshness_seconds: 15,
  avg_daily_volume_20d: 2300000,
  volatility_annualized: 0.19,
};

const portfolio: PaperPortfolioOut = {
  portfolio_id: "pf-1",
  user_id: "u-1",
  run_scope: "BASELINE",
  scenario_id: null,
  initial_capital: 1_000_000,
  available_cash: 1_000_000,
  total_equity: 1_000_000,
  drawdown_pct: 0,
  positions: [],
  paper_trading_disclaimer: "Educational paper trading only.",
};

describe("Paper Trading & Evidence Sub-Tabs", () => {
  it("submits manual paper trade and surfaces backend risk rejection", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "listSignals").mockResolvedValue([signal]);
    vi.spyOn(api, "getForecast").mockResolvedValue(baseForecast);
    vi.spyOn(api, "getMarketData").mockResolvedValue(marketData);
    vi.spyOn(api, "listPortfolios").mockResolvedValue([portfolio]);
    vi.spyOn(api, "listPortfolioTrades").mockResolvedValue([]);
    vi.spyOn(api, "listOrders").mockResolvedValue([]);
    vi.spyOn(api, "getPortfolioAnalytics").mockResolvedValue({
      portfolio_id: "pf-1",
      initial_capital: 1_000_000,
      realized_pnl_excl_fees: 0,
      realized_pnl_incl_fees: 0,
      unrealized_pnl_excl_fees: 0,
      unrealized_pnl_incl_fees: 0,
      total_fees_paid: 0,
      closed_trades_count: 0,
      win_rate: null,
      avg_win_excl_fees: null,
      avg_win_incl_fees: null,
      avg_loss_excl_fees: null,
      avg_loss_incl_fees: null,
      max_drawdown_excl_fees: 0,
      max_drawdown_incl_fees: 0,
      equity_curve: [],
    });
    const tradeSpy = vi.spyOn(api, "submitPaperOrder").mockResolvedValue({
      status: "REJECTED",
      order: null,
      message: "Position-size limit exceeded.",
      trade: {
        trade_id: "tr-1",
        portfolio_id: "pf-1",
        instrument_id: "NSE:TCS",
        ticker: "TCS",
        side: "BUY",
        requested_quantity: 24,
        executed_quantity: 0,
        execution_status: "REJECTED",
        reference_price: 4120.5,
        execution_price: 4120.5,
        estimated_fees_and_taxes: 0,
        slippage_cost: 0,
        spread_cost: 0,
        rejection_reason: "Position-size limit exceeded.",
        execution_assumptions: {},
        executed_at: "2026-12-10T04:02:00Z",
      },
    });

    render(
      <SectionPaperTrading
        instruments={instruments}
        selectedInstrumentId="NSE:TCS"
        onSelectInstrument={vi.fn()}
        onInspectSignals={vi.fn()}
        user={signedInUser}
        onOpenAuth={vi.fn()}
      />,
    );

    const buyBtn = await screen.findByRole("button", { name: /Simulate BUY/i });
    await user.click(buyBtn);

    await waitFor(() => {
      expect(tradeSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Rejected: Position-size limit exceeded\./i)).toBeInTheDocument();
    });

    // Reject fractional quantity on client before hitting backend
    const qtyInput = screen.getByLabelText(/^Qty$/i);
    await user.clear(qtyInput);
    await user.type(qtyInput, "1.5");
    await user.click(buyBtn);
    expect(await screen.findByText(/Enter a whole positive share quantity\./i)).toBeInTheDocument();
    expect(tradeSpy).toHaveBeenCalledTimes(1);
  });

  it("navigates Research sub-tabs, lazily loads audit, and creates isolated scenario", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "getEvidenceOverview").mockResolvedValue({
      instrument_id: "NSE:TCS",
      claims: [],
      independent_sources_count: 1,
      syndicated_copies_count: 0,
      retrieved_at: "2026-12-10T04:00:00Z",
    });
    vi.spyOn(api, "listSignals").mockResolvedValue([signal]);
    vi.spyOn(api, "getForecast").mockResolvedValue(baseForecast);
    vi.spyOn(api, "listScenarios").mockResolvedValue([]);
    const createScenSpy = vi.spyOn(api, "createScenario").mockResolvedValue({
      scenario_id: "scen-1",
      user_id: "u-1",
      name: "Rate Hike Test",
      status: "ACTIVE",
      baseline_forecast_id: "fct-1",
      baseline_snapshot_id: "snap-1",
      included_claim_ids: [],
      latest_scenario_forecast_id: null,
      shocks_applied: [],
      created_at: "2026-12-10T04:03:00Z",
      updated_at: "2026-12-10T04:03:00Z",
    });
    const auditSpy = vi.spyOn(api, "getAuditHistory").mockResolvedValue({
      chain_valid: true,
      total_entries: 1,
      entries: [
        {
          audit_id: "aud-1",
          sequence_no: 1,
          actor_user_id: "u-1",
          action: "USER_KNOWLEDGE_DECISION",
          resource_type: "claim",
          resource_id: "claim-1",
          run_scope: "SCENARIO",
          payload_summary: {},
          prev_hash: "0".repeat(64),
          entry_hash: "a".repeat(64),
          created_at: "2026-12-10T04:03:00Z",
        },
      ],
    });

    render(
      <SectionEvidence
        instruments={instruments}
        selectedInstrumentId="NSE:TCS"
        onSelectInstrument={vi.fn()}
        user={signedInUser}
        onOpenAuth={vi.fn()}
        reliability={null}
        onRefreshReliability={vi.fn()}
      />,
    );

    // Lazy efficiency check: audit NOT fetched while on Claims tab
    await waitFor(() => {
      expect(screen.getByText(/Add Live Feed Item/i)).toBeInTheDocument();
    });
    expect(auditSpy).not.toHaveBeenCalled();

    // Debate tab
    await user.click(screen.getByRole("tab", { name: /AI Debate/i }));
    expect(await screen.findByText(/Strong BFSI pipeline\./i)).toBeInTheDocument();

    // Scenarios tab
    await user.click(screen.getByRole("tab", { name: /Baseline vs\. What-If Scenario/i }));
    await user.type(screen.getByLabelText(/^Name$/i), "Rate Hike Test");
    await user.click(screen.getByRole("button", { name: /Create Scenario/i }));
    await waitFor(() => {
      expect(createScenSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Created isolated Scenario "Rate Hike Test"/i)).toBeInTheDocument();
    });

    // Audit tab -> now audit loads lazily
    await user.click(screen.getByRole("tab", { name: /Confirmation History & Audit/i }));
    await waitFor(() => {
      expect(auditSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText("SHA-256 Chain Valid")).toBeInTheDocument();
    });
  });
});
