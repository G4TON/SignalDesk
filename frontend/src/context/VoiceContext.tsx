import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { AppLanguage } from "../utils/beginnerGuide";
import { splitSpeechChunks, transliterateDevanagariToPhonetic } from "../utils/hindiPhonetics";

interface SpeakOptions {
  id?: string;
  language?: AppLanguage;
  priority?: "polite" | "assertive";
}

export type VoiceEngineMode = "native_hindi" | "phonetic_hindi" | "native_english" | "unavailable";

interface VoiceContextValue {
  speechSupported: boolean;
  autoVoiceEnabled: boolean;
  setAutoVoiceEnabled: (enabled: boolean) => void;
  speechRate: number;
  setSpeechRate: (rate: number) => void;
  activeSpeakerId: string | null;
  hasHindiVoice: boolean;
  voiceEngineMode: VoiceEngineMode;
  liveAnnouncement: string;
  livePriority: "polite" | "assertive";
  speak: (text: string, opts?: SpeakOptions) => void;
  announce: (text: string, priority?: "polite" | "assertive") => void;
  stop: () => void;
  registerPageNarrator: (narrator: (() => string) | null) => void;
  speakCurrentPage: (language: AppLanguage) => void;
}

const defaultVoiceContext: VoiceContextValue = {
  speechSupported: false,
  autoVoiceEnabled: false,
  setAutoVoiceEnabled: () => {},
  speechRate: 0.96,
  setSpeechRate: () => {},
  activeSpeakerId: null,
  hasHindiVoice: false,
  voiceEngineMode: "unavailable",
  liveAnnouncement: "",
  livePriority: "polite",
  speak: () => {},
  announce: () => {},
  stop: () => {},
  registerPageNarrator: () => {},
  speakCurrentPage: () => {},
};

const VoiceContext = createContext<VoiceContextValue>(defaultVoiceContext);

const HINDI_VOICE_NAME_RE = /hindi|हिन्दी|swara|madhur|lekha|hemant|kalpana|google हिन्दी/i;

function pickBestVoice(
  voices: SpeechSynthesisVoice[],
  lang: AppLanguage,
): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  if (lang === "hi") {
    return (
      voices.find((v) => v.lang.toLowerCase().replace("_", "-").startsWith("hi-in")) ??
      voices.find((v) => v.lang.toLowerCase().startsWith("hi")) ??
      voices.find((v) => HINDI_VOICE_NAME_RE.test(v.name)) ??
      null
    );
  }
  return (
    voices.find((v) => v.lang.toLowerCase().replace("_", "-").startsWith("en-in")) ??
    voices.find((v) => v.lang.toLowerCase().startsWith("en")) ??
    voices[0] ??
    null
  );
}

export function VoiceProvider({ children }: { children: ReactNode }) {
  const [autoVoiceEnabled, setAutoVoiceEnabled] = useState(false);
  const [speechRate, setSpeechRate] = useState(0.96);
  const [activeSpeakerId, setActiveSpeakerId] = useState<string | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [livePriority, setLivePriority] = useState<"polite" | "assertive">("polite");

  const pendingTimerRef = useRef<number | null>(null);
  const seqRef = useRef(0);
  const speechRateRef = useRef(speechRate);
  speechRateRef.current = speechRate;
  const pageNarratorRef = useRef<(() => string) | null>(null);

  const speechSupported =
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.SpeechSynthesisUtterance !== "undefined";

  useEffect(() => {
    if (!speechSupported) return;
    const synth = window.speechSynthesis;
    const loadVoices = () => {
      try {
        setVoices(synth.getVoices());
      } catch {
        setVoices([]);
      }
    };
    loadVoices();
    if (typeof synth.addEventListener === "function") {
      synth.addEventListener("voiceschanged", loadVoices);
      return () => synth.removeEventListener("voiceschanged", loadVoices);
    }
    return undefined;
  }, [speechSupported]);

  const clearPending = useCallback(() => {
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    seqRef.current += 1;
    clearPending();
    setActiveSpeakerId(null);
    if (speechSupported) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser speech synthesis cancellation errors
      }
    }
  }, [clearPending, speechSupported]);

  useEffect(() => () => stop(), [stop]);

  const announce = useCallback((text: string, priority: "polite" | "assertive" = "polite") => {
    const cleaned = text.trim();
    if (!cleaned) return;
    setLivePriority(priority);
    setLiveAnnouncement("");
    window.setTimeout(() => setLiveAnnouncement(cleaned), 10);
  }, []);

  const speak = useCallback(
    (text: string, opts?: SpeakOptions) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      const priority = opts?.priority ?? "polite";
      const speakerId = opts?.id ?? "global";
      const lang: AppLanguage = opts?.language ?? "en";

      // Always publish pure Devanagari / English text to ARIA live region for screen readers
      announce(cleaned, priority);
      if (!speechSupported) return;

      const seq = ++seqRef.current;
      clearPending();
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore cancel failure
      }
      setActiveSpeakerId(speakerId);

      // Refresh voices synchronously at speak-time because Chrome/Edge often populate lazily
      let liveVoices = voices;
      try {
        const fetched = window.speechSynthesis.getVoices();
        if (fetched.length > 0) liveVoices = fetched;
      } catch {
        // fallback to cached voices
      }

      const nativeHindiVoice = pickBestVoice(liveVoices, "hi");
      const fallbackEnglishVoice = pickBestVoice(liveVoices, "en");
      const usePhoneticHindi = lang === "hi" && !nativeHindiVoice;

      const spokenText = usePhoneticHindi
        ? transliterateDevanagariToPhonetic(cleaned)
        : cleaned;
      const chunks = splitSpeechChunks(spokenText);
      if (chunks.length === 0) {
        setActiveSpeakerId(null);
        return;
      }

      const speakChunkAt = (idx: number, allowVoiceFallback = true) => {
        if (seq !== seqRef.current || idx >= chunks.length) {
          if (seq === seqRef.current) setActiveSpeakerId(null);
          return;
        }
        const chunkText = chunks[idx];
        if (!chunkText) {
          if (seq === seqRef.current) setActiveSpeakerId(null);
          return;
        }
        try {
          const utterance = new window.SpeechSynthesisUtterance(chunkText);
          if (lang === "hi" && nativeHindiVoice && allowVoiceFallback) {
            utterance.lang = nativeHindiVoice.lang || "hi-IN";
            utterance.voice = nativeHindiVoice;
          } else {
            utterance.lang = lang === "hi" && nativeHindiVoice ? "hi-IN" : "en-IN";
            if (allowVoiceFallback && fallbackEnglishVoice) {
              utterance.voice = fallbackEnglishVoice;
            }
          }
          utterance.rate = speechRateRef.current;
          utterance.onend = () => {
            if (seq === seqRef.current) speakChunkAt(idx + 1, allowVoiceFallback);
          };
          utterance.onerror = () => {
            // Retry once with browser default voice if a specific OS/cloud voice errored
            if (seq === seqRef.current && allowVoiceFallback) {
              speakChunkAt(idx, false);
              return;
            }
            if (seq === seqRef.current) setActiveSpeakerId(null);
          };
          window.speechSynthesis.speak(utterance);
          // Workaround for Chrome/Edge where speechSynthesis stays paused after cancel()
          if (window.speechSynthesis.paused) {
            window.speechSynthesis.resume();
          }
        } catch {
          if (seq === seqRef.current) setActiveSpeakerId(null);
        }
      };

      pendingTimerRef.current = window.setTimeout(() => speakChunkAt(0), 40);
    },
    [announce, clearPending, speechSupported, voices],
  );

  const registerPageNarrator = useCallback((narrator: (() => string) | null) => {
    pageNarratorRef.current = narrator;
  }, []);

  const speakCurrentPage = useCallback(
    (language: AppLanguage) => {
      const text = pageNarratorRef.current?.() ?? "";
      if (text.trim()) {
        speak(text, { id: "page-guide", language });
      }
    },
    [speak],
  );

  const hasHindiVoice = useMemo(() => Boolean(pickBestVoice(voices, "hi")), [voices]);

  const voiceEngineMode: VoiceEngineMode = useMemo(() => {
    if (!speechSupported) return "unavailable";
    if (hasHindiVoice) return "native_hindi";
    return "phonetic_hindi";
  }, [hasHindiVoice, speechSupported]);

  const value = useMemo<VoiceContextValue>(
    () => ({
      speechSupported,
      autoVoiceEnabled,
      setAutoVoiceEnabled,
      speechRate,
      setSpeechRate,
      activeSpeakerId,
      hasHindiVoice,
      voiceEngineMode,
      liveAnnouncement,
      livePriority,
      speak,
      announce,
      stop,
      registerPageNarrator,
      speakCurrentPage,
    }),
    [
      speechSupported,
      autoVoiceEnabled,
      speechRate,
      activeSpeakerId,
      hasHindiVoice,
      voiceEngineMode,
      liveAnnouncement,
      livePriority,
      speak,
      announce,
      stop,
      registerPageNarrator,
      speakCurrentPage,
    ],
  );

  return <VoiceContext.Provider value={value}>{children}</VoiceContext.Provider>;
}

export function useVoice(): VoiceContextValue {
  return useContext(VoiceContext);
}
