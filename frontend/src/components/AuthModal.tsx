import { useEffect, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { ApiError, setStoredToken } from "../api/client";
import { api } from "../api/endpoints";
import { useLanguage } from "../context/LanguageContext";
import { useVoice } from "../context/VoiceContext";
import { useDialogFocusTrap } from "../hooks/useDialogFocusTrap";
import type { UserPublic } from "../types/api";
import { ErrorBanner } from "./EmptyErrorState";

interface AuthModalProps {
  onClose: () => void;
  onAuthenticated: (user: UserPublic) => void;
}

/**
 * Accessible sign-in and account registration modal with focus trapping,
 * full EN/HI localization, and voice-guide announcement.
 */
export function AuthModal({ onClose, onAuthenticated }: AuthModalProps) {
  const { language, t } = useLanguage();
  const { autoVoiceEnabled, speak } = useVoice();
  const dialogRef = useRef<HTMLDivElement>(null);

  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useDialogFocusTrap(dialogRef, onClose);

  useEffect(() => {
    if (autoVoiceEnabled) {
      speak(`${t.auth.signInTitle}. ${t.auth.helperText}`, { id: "auth-modal", language });
    }
  }, [autoVoiceEnabled, language, speak, t.auth.helperText, t.auth.signInTitle]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res =
        mode === "login"
          ? await api.login({ email: email.trim(), password })
          : await api.register({
              email: email.trim(),
              password,
              full_name: fullName.trim(),
            });
      setStoredToken(res.access_token);
      if (autoVoiceEnabled) {
        speak(
          language === "hi"
            ? `${res.user.full_name} के रूप में साइन इन सफल हुआ।`
            : `Signed in as ${res.user.full_name}.`,
          { id: "auth-ok", language },
        );
      }
      onAuthenticated(res.user);
      onClose();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t.auth.failedFallback;
      setError(msg);
      if (autoVoiceEnabled) speak(msg, { id: "auth-err", language, priority: "assertive" });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div ref={dialogRef} className="modal-dialog" style={{ maxWidth: 440 }}>
        <div className="split-row">
          <h2 id="auth-modal-title" className="section-title">
            {mode === "login" ? t.auth.signInTitle : t.auth.registerTitle}
          </h2>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            aria-label={t.auth.closeLabel}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        <p className="small muted" style={{ margin: 0 }}>
          {t.auth.helperText}
        </p>

        <div className="row-wrap">
          <button
            type="button"
            className={`btn btn-sm ${mode === "login" ? "btn-primary" : ""}`}
            onClick={() => {
              setMode("login");
              setError(null);
            }}
          >
            {t.common.signIn}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${mode === "register" ? "btn-primary" : ""}`}
            onClick={() => {
              setMode("register");
              setError(null);
            }}
          >
            {t.common.register}
          </button>
        </div>

        {error ? <ErrorBanner title={t.auth.errorTitle} message={error} /> : null}

        <form className="stack-md" onSubmit={handleSubmit}>
          {mode === "register" ? (
            <div className="field">
              <label htmlFor="auth-full-name">{t.auth.fullNameLabel}</label>
              <input
                id="auth-full-name"
                className="input"
                type="text"
                autoComplete="name"
                required
                minLength={1}
                maxLength={120}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Aryan Sharma"
              />
            </div>
          ) : null}

          <div className="field">
            <label htmlFor="auth-email">{t.auth.emailLabel}</label>
            <input
              id="auth-email"
              className="input"
              type="email"
              autoComplete="email"
              data-autofocus="true"
              required
              minLength={5}
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="investor@example.com"
            />
          </div>

          <div className="field">
            <label htmlFor="auth-password">{t.auth.passwordLabel}</label>
            <input
              id="auth-password"
              className="input"
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              required
              minLength={8}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <div className="split-row">
            <button type="button" className="btn" onClick={onClose}>
              {t.common.cancel}
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting
                ? t.common.pleaseWait
                : mode === "login"
                  ? t.common.signIn
                  : t.auth.createAccountBtn}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
