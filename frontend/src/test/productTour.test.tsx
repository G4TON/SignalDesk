import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { api } from "../api/endpoints";
import { DICTIONARY } from "../utils/i18n";
import {
  buildMainTourSteps,
  buildPageTourSteps,
  hasSeenPageTour,
  resetProductTour,
  TOUR_STORAGE_KEY,
  waitForTourElement,
} from "../utils/productTour";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function mockBaseApis() {
  vi.spyOn(api, "getHealth").mockResolvedValue({
    status: "ok",
    service: "SignalDesk AI",
    version: "0.1.0",
    database_ok: true,
    model_version: "signaldesk-model-v1.0.0",
    formula_version: "deterministic-formula-v1.0.0",
    signals_suspended: false,
    timestamp_utc: "2026-12-10T04:00:00Z",
  });
  vi.spyOn(api, "getReliability").mockResolvedValue({
    model_version: "signaldesk-model-v1.0.0",
    formula_version: "deterministic-formula-v1.0.0",
    evaluated_forecasts: 5,
    directional_accuracy: 0.72,
    mean_absolute_error: 0.08,
    interval_coverage_rate: 0.85,
    benchmark_excess_return: 0.04,
    drift_score: 0.12,
    is_calibrated: true,
    signals_suspended: false,
    suspension_reason: null,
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
  vi.spyOn(api, "listScenarios").mockResolvedValue([]);
  vi.spyOn(api, "getAuditHistory").mockResolvedValue({
    chain_valid: true,
    total_entries: 0,
    entries: [],
  });
  vi.spyOn(api, "listPortfolios").mockResolvedValue([]);
}

describe("Interactive Guided Product Tour (Multi-Page & EN/Hindi)", () => {
  const originalStorageDescriptor = Object.getOwnPropertyDescriptor(window, "localStorage");
  const originalScrollIntoView = Element.prototype.scrollIntoView;
  let memoryStorage: Storage;

  beforeEach(() => {
    memoryStorage = createMemoryStorage();
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: memoryStorage,
    });
    Element.prototype.scrollIntoView = vi.fn();
    mockBaseApis();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalStorageDescriptor) {
      Object.defineProperty(window, "localStorage", originalStorageDescriptor);
    }
    Element.prototype.scrollIntoView = originalScrollIntoView;
  });

  it("auto-launches on Scanner first visit, supports Skip & inline Hindi switch, and persists reload", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App autoTour />);

    expect(
      await screen.findByText(DICTIONARY.en.tour.steps.sidebar.title, {}, { timeout: 2500 }),
    ).toBeInTheDocument();
    expect(screen.getByText("Step 1 of 4")).toBeInTheDocument();

    // Switch tutorial directly into Hindi from inside the popover OR header lang toggle
    const inlineLangBtn = screen.getByTestId("tour-lang-toggle-btn");
    expect(inlineLangBtn).toHaveTextContent("हिंदी");
    await user.click(inlineLangBtn);

    expect(
      await screen.findByText(DICTIONARY.hi.tour.steps.sidebar.title, {}, { timeout: 2500 }),
    ).toBeInTheDocument();
    expect(screen.getByText("चरण 1 / 4")).toBeInTheDocument();

    const skipBtn = screen.getByTestId("tour-skip-btn");
    expect(skipBtn).toHaveTextContent(DICTIONARY.hi.tour.skipBtn);
    await user.click(skipBtn);

    await waitFor(() => {
      expect(screen.queryByText(DICTIONARY.hi.tour.steps.sidebar.title)).not.toBeInTheDocument();
    });
    expect(hasSeenPageTour("SCANNER", "hi")).toBe(true);
    expect(window.localStorage.getItem(TOUR_STORAGE_KEY)).toBe("1");

    unmount();

    // Simulate reload: Hindi Scanner tour should NOT auto-launch again
    render(<App autoTour />);
    expect(
      await screen.findByRole("button", { name: /Find Best Opportunity|सर्वश्रेष्ठ अवसर खोजें/i }),
    ).toBeInTheDocument();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 450));
    });
    expect(screen.queryByText(DICTIONARY.hi.tour.steps.sidebar.title)).not.toBeInTheDocument();
    expect(screen.queryByText(DICTIONARY.en.tour.steps.sidebar.title)).not.toBeInTheDocument();
  }, 15_000);

  it(
    "auto-launches dedicated tutorials on Signals, Paper Trading, and Research & Evidence on first visit",
    async () => {
      const user = userEvent.setup();
      resetProductTour();
      render(<App autoTour />);

      // 1. Skip Scanner tour cleanly
      expect(
        await screen.findByText(DICTIONARY.en.tour.steps.sidebar.title, {}, { timeout: 2500 }),
      ).toBeInTheDocument();
      await user.click(screen.getByTestId("tour-skip-btn"));
      await waitFor(() => {
        expect(screen.queryByText(DICTIONARY.en.tour.steps.sidebar.title)).not.toBeInTheDocument();
      });

      // 2. Navigate to Buy / Sell Signals -> Signals page tutorial auto-launches!
      await user.click(screen.getByRole("tab", { name: /Buy \/ Sell Signals/i }));
      expect(
        await screen.findByText(DICTIONARY.en.tour.pages.signalsFilter.title, {}, { timeout: 2500 }),
      ).toBeInTheDocument();
      await user.click(screen.getByTestId("tour-skip-btn"));
      await waitFor(() => {
        expect(
          screen.queryByText(DICTIONARY.en.tour.pages.signalsFilter.title),
        ).not.toBeInTheDocument();
      });
      expect(hasSeenPageTour("SIGNALS")).toBe(true);

      // 3. Navigate to Paper Trading -> Paper Trading tutorial auto-launches!
      await user.click(screen.getByRole("tab", { name: /^Paper Trading$/i }));
      expect(
        await screen.findByText(DICTIONARY.en.tour.pages.paperWorkspace.title, {}, { timeout: 2500 }),
      ).toBeInTheDocument();
      await user.click(screen.getByTestId("tour-skip-btn"));
      expect(hasSeenPageTour("PAPER_TRADING")).toBe(true);

      // 4. Navigate to Research & Evidence -> 4-step Evidence tutorial auto-launches!
      await user.click(screen.getByRole("tab", { name: /^Research & Evidence$/i }));
      expect(
        await screen.findByText(DICTIONARY.en.tour.pages.evidenceHeader.title, {}, { timeout: 2500 }),
      ).toBeInTheDocument();
      expect(screen.getByText("Step 1 of 4")).toBeInTheDocument();

      const nextBtn = document.querySelector(".driver-popover-next-btn") as HTMLButtonElement;
      await user.click(nextBtn);
      expect(
        await screen.findByText(DICTIONARY.en.tour.pages.evidenceSubtabs.title, {}, { timeout: 2000 }),
      ).toBeInTheDocument();
      expect(screen.getByText("Step 2 of 4")).toBeInTheDocument();
    },
    20_000,
  );

  it(
    "replays the active page tutorial in Hindi when clicking Take a Tour on Evidence or Debate",
    async () => {
      const user = userEvent.setup();
      // Pre-mark all pages seen so we isolate manual replay
      window.localStorage.setItem(
        "signaldesk_tour_v2_seen_pages",
        JSON.stringify({
          SCANNER: true,
          SIGNALS: true,
          PAPER_TRADING: true,
          EVIDENCE: true,
          EVIDENCE_DEBATE: true,
          EVIDENCE_SCENARIOS: true,
          EVIDENCE_AUDIT: true,
        }),
      );
      render(<App autoTour />);

      await user.click(screen.getByRole("button", { name: "हिंदी" }));
      await user.click(screen.getByRole("tab", { name: /AI बहस/i }));

      const replayBtn = await screen.findByTestId("replay-tour-btn");
      expect(replayBtn).toHaveTextContent(DICTIONARY.hi.header.takeTourBtn);
      await user.click(replayBtn);

      // Starts right on the AI Debate tutorial (3 steps) instead of jumping back to Scanner!
      expect(
        await screen.findByText(DICTIONARY.hi.tour.pages.debateHeader.title, {}, { timeout: 2500 }),
      ).toBeInTheDocument();
      expect(screen.getByText("चरण 1 / 3")).toBeInTheDocument();

      const nextBtn = document.querySelector(".driver-popover-next-btn") as HTMLButtonElement;
      await user.click(nextBtn);
      expect(
        await screen.findByText(DICTIONARY.hi.tour.pages.debatePanel.title, {}, { timeout: 2000 }),
      ).toBeInTheDocument();
      expect(screen.getByText("चरण 2 / 3")).toBeInTheDocument();

      const nextBtn2 = document.querySelector(".driver-popover-next-btn") as HTMLButtonElement;
      await user.click(nextBtn2);
      expect(
        await screen.findByText(DICTIONARY.hi.tour.pages.debateActions.title, {}, { timeout: 2000 }),
      ).toBeInTheDocument();

      const finishBtn = document.querySelector(".driver-popover-next-btn") as HTMLButtonElement;
      expect(finishBtn).toHaveTextContent(DICTIONARY.hi.tour.doneBtn);
      await user.click(finishBtn);

      await waitFor(() => {
        expect(
          screen.queryByText(DICTIONARY.hi.tour.pages.debateActions.title),
        ).not.toBeInTheDocument();
      });
    },
    15_000,
  );

  it("builds localized page steps for every section and resolves missing DOM anchors safely", async () => {
    const missingEl = await waitForTourElement('[data-tour="non-existent-anchor"]', 75);
    expect(missingEl).toBeNull();

    const routes = [
      "SCANNER",
      "SIGNALS",
      "PAPER_TRADING",
      "EVIDENCE",
      "EVIDENCE_DEBATE",
      "EVIDENCE_SCENARIOS",
      "EVIDENCE_AUDIT",
    ] as const;

    for (const r of routes) {
      expect(buildPageTourSteps(r, DICTIONARY.en).length).toBeGreaterThanOrEqual(2);
      expect(buildPageTourSteps(r, DICTIONARY.hi).length).toBeGreaterThanOrEqual(2);
    }

    const fullSteps = buildMainTourSteps(DICTIONARY.hi, {
      navigateAndWait: vi.fn().mockResolvedValue(undefined),
      getTransitionLock: () => false,
      setTransitionLock: vi.fn(),
    });
    expect(fullSteps).toHaveLength(8);
    expect(fullSteps.every((s) => s.skipMissingElement === true)).toBe(true);
  });
});
