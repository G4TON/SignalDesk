import type {
  ForecastOut,
  ScanCandidateOut,
  SignalOut,
  SignalState,
} from "../types/api";
import { formatInr, formatPct, formatSignedPct } from "./format";

export type AppLanguage = "en" | "hi";

export const NAV_LABELS: Record<
  AppLanguage,
  { scanner: string; signals: string; evidence: string; footer: string }
> = {
  en: {
    scanner: "Find Best Opportunity",
    signals: "Buy / Sell Signals",
    evidence: "Research & Evidence",
    footer: "Educational Stock Research & Paper-Trading Simulator — Not SEBI investment advice.",
  },
  hi: {
    scanner: "सर्वश्रेष्ठ अवसर खोजें",
    signals: "खरीद / बिक्री संकेत",
    evidence: "शोध एवं प्रमाण",
    footer: "शैक्षिक स्टॉक शोध और पेपर-ट्रेडिंग सिम्युलेटर — यह सेबी निवेश सलाह नहीं है।",
  },
};

export const PLAIN_STATE_HINTS: Record<AppLanguage, Record<SignalState, string>> = {
  en: {
    BUY_CONDITION_MET: "Entry conditions met — review before simulating a paper buy.",
    WATCH: "On watchlist — wait for entry price and verified triggers to align.",
    HOLD: "Paper thesis remains active above risk threshold.",
    EXIT_CONDITION_MET: "Exit or profit/risk threshold reached — consider closing paper trade.",
    RECHECK_REQUIRED: "Price or evidence moved; rerun baseline analysis before acting.",
    WAIT: "Model reliability check paused active signals to protect accuracy.",
    EXPIRED: "Signal forecast horizon ended; refresh analysis for a current signal.",
    CLOSED: "Signal closed after exit or manual completion.",
    NO_SIGNAL: "Insufficient conviction for an actionable signal.",
  },
  hi: {
    BUY_CONDITION_MET: "खरीद की शर्तें पूरी हैं — पेपर बाय करने से पहले समीक्षा करें।",
    WATCH: "वॉचलिस्ट में है — सही कीमत और प्रमाणित संकेतों का इंतजार करें।",
    HOLD: "जोखिम सीमा से ऊपर रहने तक पेपर पोजीशन सक्रिय है।",
    EXIT_CONDITION_MET: "लक्ष्य या जोखिम स्तर पूरा हुआ — पेपर ट्रेड बंद करने पर विचार करें।",
    RECHECK_REQUIRED: "कीमत या समाचार बदले हैं; आगे बढ़ने से पहले विश्लेषण दोबारा चलाएं।",
    WAIT: "मॉडल सुरक्षा जांच के कारण नए संकेत अभी रुके हुए हैं।",
    EXPIRED: "संकेत की समय सीमा समाप्त हो गई है; नया विश्लेषण चलाएं।",
    CLOSED: "लक्ष्य या मैनुअल समापन के बाद संकेत बंद हो गया है।",
    NO_SIGNAL: "अभी पर्याप्त मजबूत प्रमाण उपलब्ध नहीं हैं।",
  },
};

export const BEGINNER_GLOSSARY: Record<
  AppLanguage,
  { heading: string; expandLabel: string; items: Array<{ term: string; meaning: string }> }
> = {
  en: {
    heading: "Beginner Guide: Key Terms",
    expandLabel: "Learn",
    items: [
      {
        term: "Buy Zone (Entry Band)",
        meaning: "Suggested price range to consider entering a simulated paper buy without chasing sharp spikes.",
      },
      {
        term: "Profit Target",
        meaning: "Model-estimated upside price goal over the chosen horizon — an estimate, never a guarantee.",
      },
      {
        term: "Risk Stop (Stop-Loss)",
        meaning: "Protective price floor; if price drops here, the thesis is invalidated to limit downside loss.",
      },
      {
        term: "Max Paper Qty",
        meaning: "Maximum virtual shares allowed under the 20% single-stock cap and market liquidity rules.",
      },
    ],
  },
  hi: {
    heading: "शुरुआती निवेशक मार्गदर्शिका (सरल अर्थ)",
    expandLabel: "सीखें",
    items: [
      {
        term: "Buy Zone (खरीद सीमा)",
        meaning: "पेपर ट्रेड शुरू करने के लिए सुरक्षित मूल्य सीमा, ताकि बहुत महंगे स्तर पर खरीदारी न हो।",
      },
      {
        term: "Profit Target (लाभ लक्ष्य)",
        meaning: "चुनी हुई अवधि के लिए अनुमानित ऊपरी लक्ष्य — यह केवल अनुमान है, गारंटी नहीं।",
      },
      {
        term: "Risk Stop (स्टॉप-लॉस)",
        meaning: "सुरक्षा सीमा; यदि शेयर इस कीमत से नीचे जाता है तो नुकसान सीमित करने के लिए बाहर निकलें।",
      },
      {
        term: "Max Paper Qty (अधिकतम शेयर)",
        meaning: "पोर्टफोलियो के 20% जोखिम नियम के अनुसार अनुमत अधिकतम वर्चुअल शेयर।",
      },
    ],
  },
};

export function buildScannerVoiceBrief(
  candidate: ScanCandidateOut,
  forecast: ForecastOut | null,
  horizon: string,
  lang: AppLanguage,
): string {
  const est = formatSignedPct(candidate.expected_net_return);
  const downside = formatSignedPct(candidate.downside_estimate);
  const prob = forecast ? formatPct(forecast.probability_positive, 0) : null;
  if (lang === "hi") {
    return `${candidate.company_name} (${candidate.ticker}), ${horizon} अवधि के लिए शीर्ष रैंक वाला स्टॉक है। अनुमानित शुद्ध रिटर्न ${est}, संभावित गिरावट जोखिम ${downside}${prob ? `, और सकारात्मक संभावना ${prob}` : ""} है। ${forecast?.simple_explanation ?? ""} ध्यान दें, यह केवल शैक्षिक अनुमान है, निश्चित लाभ की गारंटी नहीं।`;
  }
  return `Top ranked stock for ${horizon}: ${candidate.company_name} (${candidate.ticker}). Estimated net return is ${est}, potential downside is ${downside}${prob ? `, with ${prob} positive probability` : ""}. ${forecast?.simple_explanation ?? ""} Educational estimate only, never a guaranteed return.`;
}

export function buildSignalVoiceBrief(
  signal: SignalOut,
  companyName: string | undefined,
  forecast: ForecastOut | null,
  lang: AppLanguage,
): string {
  const name = companyName ? `${companyName} (${signal.ticker})` : signal.ticker;
  const entry = `${formatInr(signal.eligible_entry_min)} to ${formatInr(signal.eligible_entry_max)}`;
  const target = formatInr(signal.profit_target);
  const stop = formatInr(signal.risk_threshold);
  const net = formatSignedPct(signal.estimated_net_return);
  const hint = PLAIN_STATE_HINTS[lang][signal.state];

  if (lang === "hi") {
    return `${name} के लिए वर्तमान संकेत ${signal.state} है। ${hint} खरीद सीमा ${formatInr(signal.eligible_entry_min)} से ${formatInr(signal.eligible_entry_max)}, लाभ लक्ष्य ${target}, और जोखिम स्टॉप-लॉस ${stop} है। अनुमत पेपर मात्रा ${signal.estimated_quantity} शेयर और अनुमानित शुद्ध रिटर्न ${net} है। यह केवल पेपर-ट्रेडिंग अभ्यास के लिए है।`;
  }
  return `${name} status is ${signal.state}. ${hint} Buy zone is ${entry}, target is ${target}, and protective risk stop is ${stop}. Permitted paper quantity is ${signal.estimated_quantity} shares with estimated net return ${net}. ${forecast?.simple_explanation ?? ""} Educational simulation only.`;
}

export function buildDebateVoiceBrief(
  instrumentId: string,
  forecast: ForecastOut,
  lang: AppLanguage,
): string {
  const judge = forecast.agent_debate.find((m) => m.authorized_role === "JUDGE");
  const risk = forecast.agent_debate.find((m) => m.authorized_role === "RISK");
  if (lang === "hi") {
    return `${instrumentId} के लिए 4-एजेंट शोध निष्कर्ष: अनुमानित शुद्ध रिटर्न ${formatSignedPct(forecast.expected_return)} और सकारात्मक संभावना ${formatPct(forecast.probability_positive, 0)} है। ${forecast.simple_explanation}`;
  }
  return `Research summary for ${instrumentId}: Estimated net return ${formatSignedPct(forecast.expected_return)} with ${formatPct(forecast.probability_positive, 0)} positive probability. ${forecast.simple_explanation}${judge ? ` Judge view: ${judge.summary}` : ""}${risk ? ` Risk note: ${risk.summary}` : ""}`;
}
