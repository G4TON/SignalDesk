import { useEffect, useState } from "react";
import { Square, Volume2 } from "lucide-react";
import type { AppLanguage } from "../utils/beginnerGuide";

interface VoiceBriefingButtonProps {
  text: string;
  language?: AppLanguage;
  compact?: boolean;
  label?: string;
}

/**
 * Accessible browser speech synthesis control that reads plain-language
 * stock explanations aloud for first-time retail investors.
 */
export function VoiceBriefingButton({
  text,
  language = "en",
  compact = true,
  label,
}: VoiceBriefingButtonProps) {
  const [speaking, setSpeaking] = useState(false);

  const speechSupported =
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.SpeechSynthesisUtterance !== "undefined";

  useEffect(() => {
    return () => {
      if (speechSupported) {
        window.speechSynthesis.cancel();
      }
    };
  }, [speechSupported, text, language]);

  function handleToggle() {
    if (!speechSupported || !text.trim()) return;

    if (speaking) {
      window.speechSynthesis.cancel();
      setSpeaking(false);
      return;
    }

    window.speechSynthesis.cancel();
    const utterance = new window.SpeechSynthesisUtterance(text);
    utterance.lang = language === "hi" ? "hi-IN" : "en-IN";
    utterance.rate = 0.96;
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);
    setSpeaking(true);
    window.speechSynthesis.speak(utterance);
  }

  const idleText = label ?? (language === "hi" ? "सुनें" : "Listen");
  const stopText = language === "hi" ? "रोकें" : "Stop";

  return (
    <button
      type="button"
      className={`btn ${compact ? "btn-sm" : ""}`}
      onClick={handleToggle}
      disabled={!speechSupported || !text.trim()}
      aria-pressed={speaking}
      aria-label={speaking ? stopText : idleText}
      title={
        speechSupported
          ? speaking
            ? stopText
            : "Read plain-language summary aloud"
          : "Voice playback unavailable in this browser"
      }
    >
      {speaking ? (
        <>
          <Square size={12} aria-hidden="true" />
          <span>{stopText}</span>
        </>
      ) : (
        <>
          <Volume2 size={13} aria-hidden="true" />
          <span>{speechSupported ? idleText : "Voice N/A"}</span>
        </>
      )}
    </button>
  );
}
