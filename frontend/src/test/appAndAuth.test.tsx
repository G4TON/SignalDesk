import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import { VoiceBriefingButton } from "../components/VoiceBriefingButton";
import { VoiceProvider } from "../context/VoiceContext";
import { splitSpeechChunks, transliterateDevanagariToPhonetic } from "../utils/hindiPhonetics";

describe("App Navigation, AuthModal & Accessibility", () => {
  beforeEach(() => {
    try {
      window.localStorage?.clear?.();
    } catch {
      // Node test environment without backing localStorage file
    }
  });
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

    // Open and close AuthModal with Escape and verify focus restores to trigger button
    const signInTrigger = screen.getByRole("button", { name: /Sign In \/ Register/i });
    await user.click(signInTrigger);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(signInTrigger).toHaveFocus();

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

    // Switch language to Hindi and verify full website localization + persistence + Global Voice toggle
    await user.click(screen.getByRole("button", { name: "हिंदी" }));
    expect(document.documentElement.lang).toBe("hi");
    if (typeof window.localStorage?.getItem === "function") {
      expect(window.localStorage.getItem("signaldesk_lang")).toBe("hi");
    }
    expect(screen.getByRole("tab", { name: /खरीद \/ बिक्री संकेत/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /सर्वश्रेष्ठ अवसर खोजें/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /शोध एवं प्रमाण/i })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /प्रमाणित \(VERIFIED\)/i })).toBeInTheDocument();
    const voiceGuideBtn = screen.getByRole("button", { name: /आवाज़ गाइड: बंद/i });
    await user.click(voiceGuideBtn);
    expect(screen.getByRole("button", { name: /आवाज़ गाइड: चालू/i })).toBeInTheDocument();
  });

  it("enforces exclusive speech playback across multiple VoiceBriefingButtons", async () => {
    const user = userEvent.setup();
    const speakMock = vi.fn();
    const cancelMock = vi.fn();
    class FakeUtterance {
      text: string;
      lang = "";
      rate = 1;
      voice: SpeechSynthesisVoice | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(t: string) {
        this.text = t;
      }
    }
    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        speak: speakMock,
        cancel: cancelMock,
        getVoices: () => [{ lang: "hi-IN", name: "Hindi" }, { lang: "en-IN", name: "English" }],
      },
      configurable: true,
    });

    render(
      <VoiceProvider>
        <VoiceBriefingButton text="First card summary." language="en" label="Listen First" />
        <VoiceBriefingButton text="Second card summary." language="en" label="Listen Second" />
      </VoiceProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Listen First" }));
    await waitFor(() => {
      expect(speakMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole("button", { name: "Stop" })).toHaveAttribute("aria-pressed", "true");

    // Clicking second button immediately stops the first one and resets its label
    await user.click(screen.getByRole("button", { name: "Listen Second" }));
    await waitFor(() => {
      expect(speakMock).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByRole("button", { name: "Listen First" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByRole("button", { name: "Stop" })).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(cancelMock).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("falls back to audible phonetic Hinglish when OS lacks Hindi TTS voice and uses native hi-IN when available", async () => {
    const user = userEvent.setup();
    const spokenUtterances: Array<{ text: string; lang: string; voiceName?: string }> = [];
    class FakeUtterance {
      text: string;
      lang = "";
      rate = 1;
      voice: { lang: string; name: string } | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(t: string) {
        this.text = t;
      }
    }
    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);

    // Case 1: OS has ONLY en-US English voice (no hi-IN voice installed)
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        speak: (u: FakeUtterance) => {
          spokenUtterances.push({ text: u.text, lang: u.lang, voiceName: u.voice?.name });
          u.onend?.();
        },
        cancel: vi.fn(),
        getVoices: () => [{ lang: "en-US", name: "Microsoft David - English (United States)" }],
      },
      configurable: true,
    });

    const hindiLine = "यह शेयर ₹4,120 पर है और अनुमानित रिटर्न +2.4% है।";
    const { rerender } = render(
      <VoiceProvider>
        <VoiceBriefingButton text={hindiLine} language="hi" label="सुनें टेस्ट" />
      </VoiceProvider>,
    );

    await user.click(screen.getByRole("button", { name: "सुनें टेस्ट" }));
    await waitFor(() => {
      expect(spokenUtterances.length).toBeGreaterThanOrEqual(1);
    });
    expect(/[\u0900-\u097F]/.test(spokenUtterances[0]?.text ?? "")).toBe(false);
    expect(spokenUtterances[0]?.text).toContain("rupaye");
    expect(spokenUtterances[0]?.lang).toBe("en-IN");

    // Case 2: OS has Google Hindi voice -> keeps pure Devanagari Hindi and selects hi-IN
    spokenUtterances.length = 0;
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        speak: (u: FakeUtterance) => {
          spokenUtterances.push({ text: u.text, lang: u.lang, voiceName: u.voice?.name });
          u.onend?.();
        },
        cancel: vi.fn(),
        getVoices: () => [
          { lang: "en-US", name: "Microsoft David" },
          { lang: "hi-IN", name: "Google हिन्दी" },
        ],
      },
      configurable: true,
    });

    rerender(
      <VoiceProvider>
        <VoiceBriefingButton text="सर्वश्रेष्ठ अवसर खोजें पेज तैयार है।" language="hi" label="सुनें नेटिव" />
      </VoiceProvider>,
    );
    await user.click(screen.getByRole("button", { name: "सुनें नेटिव" }));
    await waitFor(() => {
      expect(spokenUtterances.length).toBeGreaterThanOrEqual(1);
    });
    expect(spokenUtterances[0]?.text).toContain("सर्वश्रेष्ठ");
    expect(spokenUtterances[0]?.voiceName).toBe("Google हिन्दी");

    // Verify chunker and transliterator directly
    expect(/[\u0900-\u097F]/.test(transliterateDevanagariToPhonetic(hindiLine))).toBe(false);
    const chunks = splitSpeechChunks("Sentence one. Sentence two. Sentence three.", 25);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    vi.unstubAllGlobals();
  });

  it("opens Accessibility & Shortcuts modal and restores focus on close", async () => {
    const user = userEvent.setup();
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
    vi.spyOn(api, "getReliability").mockRejectedValue(new Error("none"));
    vi.spyOn(api, "listInstruments").mockResolvedValue([]);
    vi.spyOn(api, "listScans").mockResolvedValue([]);

    render(<App />);
    const a11yBtn = await screen.findByRole("button", { name: /Accessibility \(Alt\+H\)/i });
    await user.click(a11yBtn);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/Alt \+ V/i)).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(a11yBtn).toHaveFocus();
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

  it("supports vertical sidebar individual tabs (Paper Trading, AI Debate) and Light/White mode toggle", async () => {
    const user = userEvent.setup();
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
    vi.spyOn(api, "getReliability").mockRejectedValue(new Error("none"));
    vi.spyOn(api, "listInstruments").mockResolvedValue([]);
    vi.spyOn(api, "listScans").mockResolvedValue([]);
    vi.spyOn(api, "listSignals").mockResolvedValue([]);

    render(<App />);

    // Toggle White / Light mode
    const themeBtn = await screen.findByTestId("theme-toggle-btn");
    await user.click(themeBtn);
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");

    // Dedicated Paper Trading tab in vertical left sidebar
    await user.click(screen.getByRole("tab", { name: /Paper Trading/i }));
    expect(
      await screen.findByRole("heading", { name: /Simulated Paper Trading/i }),
    ).toBeInTheDocument();

    // Direct jump to AI Debate tab in vertical left sidebar
    await user.click(screen.getByRole("tab", { name: /AI Debate/i }));
    expect(await screen.findByRole("heading", { name: /4-Agent Research Debate/i })).toBeInTheDocument();
  });
});
