import { useEffect, useRef } from "react";
import { Keyboard, X } from "lucide-react";
import { useLanguage } from "../context/LanguageContext";
import { useVoice } from "../context/VoiceContext";
import { useDialogFocusTrap } from "../hooks/useDialogFocusTrap";
import { VoiceBriefingButton } from "./VoiceBriefingButton";

interface AccessibilityModalProps {
  onClose: () => void;
}

/**
 * Keyboard shortcuts & Voice Assist guide dialog for blind and beginner users.
 */
export function AccessibilityModal({ onClose }: AccessibilityModalProps) {
  const { language, t } = useLanguage();
  const { autoVoiceEnabled, hasHindiVoice, speechSupported, speak } = useVoice();
  const dialogRef = useRef<HTMLDivElement>(null);

  useDialogFocusTrap(dialogRef, onClose);

  const copy = t.accessibility;
  const spokenGuide = `${copy.title}. ${copy.intro} ${copy.shortcuts.map((s) => `${s.keys}: ${s.desc}`).join(". ")}`;

  useEffect(() => {
    if (autoVoiceEnabled) {
      speak(spokenGuide, { id: "a11y-modal", language });
    }
  }, [autoVoiceEnabled, language, speak, spokenGuide]);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="a11y-modal-title"
    >
      <div ref={dialogRef} className="modal-dialog" style={{ maxWidth: 560 }}>
        <div className="split-row">
          <div className="row-wrap">
            <Keyboard size={18} aria-hidden="true" />
            <h2 id="a11y-modal-title" className="section-title">
              {copy.title}
            </h2>
          </div>
          <div className="row-wrap">
            <VoiceBriefingButton text={spokenGuide} language={language} />
            <button
              type="button"
              className="btn btn-sm"
              onClick={onClose}
              aria-label={copy.closeLabel}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </div>

        <p className="small muted" style={{ margin: 0 }}>
          {copy.intro}
        </p>

        {language === "hi" && speechSupported && !hasHindiVoice ? (
          <div className="banner banner-info small" role="status">
            <span>{t.header.hindiVoiceHint}</span>
          </div>
        ) : null}

        <div className="table-wrap">
          <table>
            <caption className="sr-only">{copy.title}</caption>
            <thead>
              <tr>
                <th scope="col">{copy.colShortcut}</th>
                <th scope="col">{copy.colAction}</th>
              </tr>
            </thead>
            <tbody>
              {copy.shortcuts.map((item) => (
                <tr key={item.keys}>
                  <td className="mono">
                    <strong>{item.keys}</strong>
                  </td>
                  <td>{item.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="split-row">
          <span className="small muted">{copy.srNote}</span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-autofocus="true"
            onClick={onClose}
          >
            {copy.doneBtn}
          </button>
        </div>
      </div>
    </div>
  );
}
