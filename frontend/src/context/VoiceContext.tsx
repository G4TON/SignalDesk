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

interface SpeakOptions {
  id?: string;
  language?: AppLanguage;
  priority?: "polite" | "assertive";
}

interface VoiceContextValue {
  speechSupported: boolean;
  autoVoiceEnabled: boolean;
  setAutoVoiceEnabled: (enabled: boolean) => void;
  activeSpeakerId: string | null;
  hasHindiVoice: boolean;
  liveAnnouncement: string;
  livePriority: "polite" | "assertive";
  speak: (text: string, opts?: SpeakOptions) => void;
  announce: (text: string, priority?: "polite" | "assertive") => void;
  stop: () => void;
}

const defaultVoiceContext: VoiceContextValue = {
  speechSupported: false,
  autoVoiceEnabled: false,
  setAutoVoiceEnabled: () => {},
  activeSpeakerId: null,
  hasHindiVoice: false,
  liveAnnouncement: "",
  livePriority: "polite",
  speak: () => {},
  announce: () => {},
  stop: () => {},
};

const VoiceContext = createContext<VoiceContextValue>(defaultVoiceContext);

function pickBestVoice(
  voices: SpeechSynthesisVoice[],
  lang: AppLanguage,
): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  const prefix = lang === "hi" ? "hi" : "en-in";
  const exact = voices.find((v) => v.lang.toLowerCase().startsWith(prefix));
  if (exact) return exact;
  if (lang === "en") {
    return voices.find((v) => v.lang.toLowerCase().startsWith("en")) ?? null;
  }
  return null;
}

export function VoiceProvider({ children }: { children: ReactNode }) {
  const [autoVoiceEnabled, setAutoVoiceEnabled] = useState(false);
  const [activeSpeakerId, setActiveSpeakerId] = useState<string | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [livePriority, setLivePriority] = useState<"polite" | "assertive">("polite");

  const pendingTimerRef = useRef<number | null>(null);
  const seqRef = useRef(0);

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
    // Reset briefly so identical repeated announcements still fire aria-live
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

      // Defer slightly so Chromium/Edge does not silently drop utterance after cancel()
      pendingTimerRef.current = window.setTimeout(() => {
        if (seq !== seqRef.current) return;
        try {
          const utterance = new window.SpeechSynthesisUtterance(cleaned);
          utterance.lang = lang === "hi" ? "hi-IN" : "en-IN";
          const matchedVoice = pickBestVoice(voices, lang);
          if (matchedVoice) utterance.voice = matchedVoice;
          utterance.rate = 0.96;
          utterance.onend = () => {
            if (seq === seqRef.current) setActiveSpeakerId(null);
          };
          utterance.onerror = () => {
            if (seq === seqRef.current) setActiveSpeakerId(null);
          };
          window.speechSynthesis.speak(utterance);
        } catch {
          if (seq === seqRef.current) setActiveSpeakerId(null);
        }
      }, 40);
    },
    [announce, clearPending, speechSupported, voices],
  );

  const hasHindiVoice = useMemo(
    () => voices.some((v) => v.lang.toLowerCase().startsWith("hi")),
    [voices],
  );

  const value = useMemo<VoiceContextValue>(
    () => ({
      speechSupported,
      autoVoiceEnabled,
      setAutoVoiceEnabled,
      activeSpeakerId,
      hasHindiVoice,
      liveAnnouncement,
      livePriority,
      speak,
      announce,
      stop,
    }),
    [
      speechSupported,
      autoVoiceEnabled,
      activeSpeakerId,
      hasHindiVoice,
      liveAnnouncement,
      livePriority,
      speak,
      announce,
      stop,
    ],
  );

  return <VoiceContext.Provider value={value}>{children}</VoiceContext.Provider>;
}

export function useVoice(): VoiceContextValue {
  return useContext(VoiceContext);
}
