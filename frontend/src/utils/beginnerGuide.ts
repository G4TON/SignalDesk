import type {
  ClaimOut,
  EvidenceOverviewResponse,
  ForecastOut,
  MarketDataRecordOut,
  PaperPortfolioOut,
  ScanCandidateOut,
  ScanCoverageOut,
  ScanResultOut,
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
        meaning:
          "Suggested price range to consider entering a simulated paper buy without chasing sharp spikes.",
      },
      {
        term: "Profit Target",
        meaning:
          "Model-estimated upside price goal over the chosen horizon — an estimate, never a guarantee.",
      },
      {
        term: "Risk Stop (Stop-Loss)",
        meaning:
          "Protective price floor; if price drops here, the thesis is invalidated to limit downside loss.",
      },
      {
        term: "Max Paper Qty",
        meaning:
          "Maximum virtual shares allowed under the 20% single-stock cap and market liquidity rules.",
      },
    ],
  },
  hi: {
    heading: "शुरुआती निवेशक मार्गदर्शिका (सरल अर्थ)",
    expandLabel: "सीखें",
    items: [
      {
        term: "Buy Zone (खरीद सीमा)",
        meaning:
          "पेपर ट्रेड शुरू करने के लिए सुरक्षित मूल्य सीमा, ताकि बहुत महंगे स्तर पर खरीदारी न हो।",
      },
      {
        term: "Profit Target (लाभ लक्ष्य)",
        meaning:
          "चुनी हुई अवधि के लिए अनुमानित ऊपरी लक्ष्य — यह केवल अनुमान है, गारंटी नहीं।",
      },
      {
        term: "Risk Stop (स्टॉप-लॉस)",
        meaning:
          "सुरक्षा सीमा; यदि शेयर इस कीमत से नीचे जाता है तो नुकसान सीमित करने के लिए बाहर निकलें।",
      },
      {
        term: "Max Paper Qty (अधिकतम शेयर)",
        meaning:
          "पोर्टफोलियो के 20% जोखिम नियम के अनुसार अनुमत अधिकतम वर्चुअल शेयर।",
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
  const risks =
    forecast?.agent_debate.find((m) => m.authorized_role === "RISK")?.risk_flags ?? [];
  const riskText = risks.length > 0 ? risks.join(", ") : "";

  if (lang === "hi") {
    return `${candidate.company_name} (${candidate.ticker}), ${horizon} अवधि के लिए शीर्ष रैंक वाला स्टॉक है। अनुमानित शुद्ध रिटर्न ${est}, संभावित गिरावट जोखिम ${downside}${prob ? `, और सफलता की संभावना ${prob}` : ""} है।${riskText ? ` मुख्य जोखिम: ${riskText}।` : ""} ${forecast?.simple_explanation ?? ""} ध्यान दें, यह केवल शैक्षिक अनुमान है, निश्चित लाभ की गारंटी नहीं।`;
  }
  return `Top ranked stock for ${horizon}: ${candidate.company_name} (${candidate.ticker}). Estimated net return is ${est}, potential downside is ${downside}${prob ? `, with ${prob} positive probability` : ""}.${riskText ? ` Key risks: ${riskText}.` : ""} ${forecast?.simple_explanation ?? ""} Educational estimate only, never a guaranteed return.`;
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
    return `${name} के लिए वर्तमान संकेत ${signal.state} है। ${hint} खरीद सीमा ${formatInr(signal.eligible_entry_min)} से ${formatInr(signal.eligible_entry_max)}, लाभ लक्ष्य ${target}, और सुरक्षा स्टॉप-लॉस ${stop} है। अनुमत पेपर मात्रा ${signal.estimated_quantity} शेयर और अनुमानित शुद्ध रिटर्न ${net} है। ${forecast?.simple_explanation ?? ""} यह केवल अभ्यास पेपर-ट्रेडिंग के लिए है।`;
  }
  return `${name} status is ${signal.state}. ${hint} Buy zone is ${entry}, target is ${target}, and protective risk stop is ${stop}. Permitted paper quantity is ${signal.estimated_quantity} shares with estimated net return ${net}. ${forecast?.simple_explanation ?? ""} Educational simulation only.`;
}

export function buildDebateVoiceBrief(
  instrumentId: string,
  forecast: ForecastOut,
  lang: AppLanguage,
): string {
  const bull = forecast.agent_debate.find((m) => m.authorized_role === "BULL");
  const bear = forecast.agent_debate.find((m) => m.authorized_role === "BEAR");
  const risk = forecast.agent_debate.find((m) => m.authorized_role === "RISK");
  const judge = forecast.agent_debate.find((m) => m.authorized_role === "JUDGE");

  if (lang === "hi") {
    return `${instrumentId} के लिए 4-एजेंट शोध निष्कर्ष: अनुमानित शुद्ध रिटर्न ${formatSignedPct(forecast.expected_return)} और सकारात्मक संभावना ${formatPct(forecast.probability_positive, 0)} है। ${forecast.simple_explanation}${judge ? ` निर्णायक सारांश: ${judge.summary}` : ""}${risk ? ` जोखिम चेतावनी: ${risk.summary}` : ""}`;
  }
  return `Research summary for ${instrumentId}: Estimated net return ${formatSignedPct(forecast.expected_return)} with ${formatPct(forecast.probability_positive, 0)} positive probability. ${forecast.simple_explanation}${bull ? ` Bull case: ${bull.summary}` : ""}${bear ? ` Bear case: ${bear.summary}` : ""}${risk ? ` Risk note: ${risk.summary}` : ""}${judge ? ` Judge view: ${judge.summary}` : ""}`;
}

export function buildChartVoiceBrief(forecast: ForecastOut, lang: AppLanguage): string {
  const series = forecast.projected_series;
  const last = series[series.length - 1];
  if (!last) {
    return lang === "hi"
      ? `${forecast.ticker} के लिए कीमत चार्ट डेटा अभी उपलब्ध नहीं है।`
      : `Chart data is currently unavailable for ${forecast.ticker}.`;
  }
  if (lang === "hi") {
    return `${forecast.ticker} का ${forecast.forecast_horizon} कीमत अनुमान चार्ट। प्रारंभिक कीमत ${formatInr(forecast.starting_price)} है। ${last.date_label} तक मुख्य अनुमान ${formatInr(last.central_price)} है, संभावित सीमा ${formatInr(last.lower_price)} से ${formatInr(last.upper_price)} तक, और गिरावट परिदृश्य ${formatInr(last.downside_price)} है। तुलना बेंचमार्क ${forecast.benchmark} है। ${forecast.calibration_notice}`;
  }
  return `${forecast.ticker} ${forecast.forecast_horizon} price chart. Starting reference price is ${formatInr(forecast.starting_price)}. By ${last.date_label}, central estimate is ${formatInr(last.central_price)}, forecast range is ${formatInr(last.lower_price)} to ${formatInr(last.upper_price)}, and downside scenario is ${formatInr(last.downside_price)}. Benchmark is ${forecast.benchmark}. ${forecast.calibration_notice}`;
}

export function buildPageBriefScanner(
  activeScan: ScanResultOut | null,
  coverage: ScanCoverageOut | null,
  winnerForecast: ForecastOut | null,
  lang: AppLanguage,
): string {
  if (!activeScan) {
    return lang === "hi"
      ? "आप सर्वश्रेष्ठ अवसर खोजें पेज पर हैं। अभी कोई स्कैन लोड नहीं है। सभी योग्य भारतीय शेयरों की जांच करने के लिए सर्वश्रेष्ठ अवसर खोजें बटन दबाएं।"
      : "You are on the Find Best Opportunity screen. No scan is loaded yet. Press FIND BEST OPPORTUNITY to rank eligible Indian NSE stocks.";
  }

  const covPart = coverage
    ? lang === "hi"
      ? `कुल ${coverage.total_eligible} योग्य शेयरों में से ${coverage.analyzed_count} का पूरा विश्लेषण हुआ और ${coverage.excluded_count} हटाए गए।`
      : `Out of ${coverage.total_eligible} eligible stocks, ${coverage.analyzed_count} were analyzed and ${coverage.excluded_count} were excluded.`
    : "";

  if (activeScan.outcome_status === "NO_RELIABLE_OPPORTUNITY") {
    return lang === "hi"
      ? `स्कैन पूरा हुआ। ${covPart} किसी भी शेयर ने प्रमाणित सबूत और न्यूनतम रिटर्न शर्त पूरी नहीं की, इसलिए कोई विश्वसनीय अवसर नहीं मिला।`
      : `Scan completed. ${covPart} Outcome is no reliable opportunity because no stock passed verified evidence and minimum net return rules.`;
  }

  if (activeScan.status !== "COMPLETED") {
    return lang === "hi"
      ? `वर्तमान स्कैन स्थिति ${activeScan.status} है। अधूरे परिणाम अवसर के रूप में नहीं दिखाए जाते।`
      : `Current scan status is ${activeScan.status}. Partial results are never shown as opportunities.`;
  }

  const winnerBrief = activeScan.winner
    ? buildScannerVoiceBrief(activeScan.winner, winnerForecast, activeScan.forecast_horizon, lang)
    : "";
  const nextStep =
    lang === "hi"
      ? "आगे बढ़ने के लिए संकेत देखें या प्रमाण बटन चुनें।"
      : "Use View Signal to inspect price targets and paper trading, or Evidence to verify sources.";

  return `${covPart} ${winnerBrief} ${nextStep}`.trim();
}

export function buildPageBriefSignals(
  signal: SignalOut | null,
  companyName: string | undefined,
  forecast: ForecastOut | null,
  marketData: MarketDataRecordOut | null,
  portfolio: PaperPortfolioOut | null,
  lang: AppLanguage,
): string {
  if (!signal) {
    return lang === "hi"
      ? "आप खरीद और बिक्री संकेत पेज पर हैं। अभी कोई संकेत नहीं चुना गया है। नया विश्लेषण चलाने के लिए विश्लेषण करें बटन दबाएं।"
      : "You are on Buy and Sell Signals. No signal is currently selected. Press Analyze or run the scanner first.";
  }

  const mainBrief = buildSignalVoiceBrief(signal, companyName, forecast, lang);
  const priceLine = marketData
    ? lang === "hi"
      ? `ताज़ा संदर्भ कीमत ${formatInr(marketData.raw_price)} (${marketData.is_cached_fallback ? "स्नैपशॉट बैकअप" : "लाइव/संदर्भ"}) है।`
      : `Latest reference price is ${formatInr(marketData.raw_price)}${marketData.is_cached_fallback ? ", from cached snapshot fallback" : ""}.`
    : "";
  const chartLine = forecast ? buildChartVoiceBrief(forecast, lang) : "";
  const portLine = portfolio
    ? lang === "hi"
      ? `आपके वर्चुअल पोर्टफोलियो में नकद शेष ${formatInr(portfolio.available_cash)} और कुल मूल्य ${formatInr(portfolio.total_equity)} है।`
      : `Your paper portfolio has ${formatInr(portfolio.available_cash)} cash and ${formatInr(portfolio.total_equity)} total equity.`
    : lang === "hi"
      ? "पेपर ट्रेड अभ्यास करने के लिए साइन इन करें।"
      : "Sign in to practice virtual paper trading.";

  return `${mainBrief} ${priceLine} ${chartLine} ${portLine}`.replace(/\s+/g, " ").trim();
}

export function buildPageBriefEvidence(
  instrumentId: string,
  subTab: "CLAIMS" | "DEBATE" | "SCENARIOS" | "AUDIT",
  claims: ClaimOut[],
  overview: EvidenceOverviewResponse | null,
  baselineForecast: ForecastOut | null,
  lang: AppLanguage,
): string {
  const counts = overview
    ? lang === "hi"
      ? `${instrumentId} के लिए कुल ${overview.claims.length} दावे, ${overview.independent_sources_count} स्वतंत्र स्रोत, और ${overview.syndicated_copies_count} दोहराए गए स्रोत हैं।`
      : `${instrumentId} has ${overview.claims.length} claims, ${overview.independent_sources_count} independent sources, and ${overview.syndicated_copies_count} syndicated copies.`
    : "";

  const quarCount = claims.filter(
    (c) => c.security_status === "QUARANTINED" || c.security_status === "INJECTION_DETECTED",
  ).length;
  const secAlert =
    quarCount > 0
      ? lang === "hi"
        ? `चेतावनी: ${quarCount} दावे में संदिग्ध या प्रॉम्प्ट-इंजेक्शन निर्देश पकड़े गए हैं।`
        : `Alert: ${quarCount} claim has prompt injection instructions detected or quarantined.`
      : "";

  if (subTab === "DEBATE" && baselineForecast) {
    return `${counts} ${buildDebateVoiceBrief(instrumentId, baselineForecast, lang)}`.trim();
  }
  if (subTab === "SCENARIOS") {
    return lang === "hi"
      ? `${counts} आप मुख्य बनाम काल्पनिक परिदृश्य टैब पर हैं। यहां आप सुरक्षित मुख्य डेटा को बदले बिना बाज़ार झटके आज़मा सकते हैं।`
      : `${counts} You are on the Baseline versus What-If Scenario tab. Test hypothetical shocks safely without changing verified baseline data.`;
  }
  if (subTab === "AUDIT") {
    return lang === "hi"
      ? `${counts} आप पुष्टि इतिहास और SHA-256 ऑडिट रिकॉर्ड टैब पर हैं।`
      : `${counts} You are on Confirmation History and Audit Trail, showing model reliability and cryptographic audit integrity.`;
  }
  return lang === "hi"
    ? `${counts} ${secAlert} नीचे दिए गए किसी भी दावे पर सुनें बटन दबाकर उसकी सत्यता, विवाद और सुरक्षा स्थिति सुन सकते हैं।`
    : `${counts} ${secAlert} Press Listen on any claim card below to hear its factual, dispute, and security status.`;
}
