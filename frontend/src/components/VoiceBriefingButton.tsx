import { useId } from "react";
import { Square, Volume2 } from "lucide-react";
import { useLanguage } from "../context/LanguageContext";
import { useVoice } from "../context/VoiceContext";
import type { AppLanguage } from "../utils/beginnerGuide";

interface VoiceBriefingButtonProps {
  text: string;
  language?: AppLanguage;
  compact?: boolean;
  label?: string;
}

/**
 * Accessible speech-synthesis toggle button wired into the global VoiceContext so only
 * one speaker plays at a time and stops cleanly across card/tab switches.
 */
export function VoiceBriefingButton({
  text,
  language: langProp,
  compact = true,
  label,
}: VoiceBriefingButtonProps) {
  const speakerId = useId();
  const { language: ctxLang, t } = useLanguage();
  const { speechSupported, activeSpeakerId, speak, stop } = useVoice();

  const language = langProp ?? ctxLang;
  const speaking = activeSpeakerId === speakerId;

  function handleToggle() {
    if (!speechSupported || !text.trim()) return;
    if (speaking) {
      stop();
      return;
    }
    speak(text, { id: speakerId, language });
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
            : language === "hi"
              ? "सरल हिंदी सारांश सुनें"
              : "Read plain-language summary aloud"
          : t.header.voiceUnavailable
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
          <span>{speechSupported ? idleText : t.header.voiceUnavailable}</span>
        </>
      )}
    </button>
  );
}
