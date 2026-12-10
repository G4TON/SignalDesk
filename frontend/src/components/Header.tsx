import {
  Compass,
  Keyboard,
  LogIn,
  LogOut,
  Moon,
  ShieldAlert,
  Square,
  Sun,
  UserCheck,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useLanguage } from "../context/LanguageContext";
import { useTheme } from "../context/ThemeContext";
import { useVoice } from "../context/VoiceContext";
import type { HealthResponse, ModelReliabilityResponse, UserPublic } from "../types/api";
import type { AppLanguage } from "../utils/beginnerGuide";

export type ActiveSection = "SCANNER" | "SIGNALS" | "PAPER_TRADING" | "EVIDENCE";

interface HeaderProps {
  activeSection: ActiveSection;
  user: UserPublic | null;
  onOpenAuth: () => void;
  onLogout: () => void;
  health: HealthResponse | null;
  reliability: ModelReliabilityResponse | null;
  healthError: string | null;
  language?: AppLanguage;
  onChangeLanguage?: (lang: AppLanguage) => void;
  onSpeakPage?: () => void;
  onOpenAccessibility?: () => void;
  onStartTour?: () => void;
}

/**
 * Slim top glass utility bar with branding, status alerts, Voice Guide,
 * Light/Dark theme switch, Accessibility help, EN/Hindi switch, and Account actions.
 */
export function Header({
  activeSection,
  user,
  onOpenAuth,
  onLogout,
  health,
  reliability,
  healthError,
  language: langProp,
  onChangeLanguage,
  onSpeakPage,
  onOpenAccessibility,
  onStartTour,
}: HeaderProps) {
  const { language: ctxLang, setLanguage: ctxSetLanguage, t } = useLanguage();
  const { theme, toggleTheme } = useTheme();
  const {
    speechSupported,
    autoVoiceEnabled,
    setAutoVoiceEnabled,
    speechRate,
    setSpeechRate,
    activeSpeakerId,
    hasHindiVoice,
    speak,
    stop,
  } = useVoice();

  const language = langProp ?? ctxLang;
  const applyLanguage = onChangeLanguage ?? ctxSetLanguage;
  const signalsSuspended = Boolean(health?.signals_suspended || reliability?.signals_suspended);

  function handleToggleAutoVoice() {
    const next = !autoVoiceEnabled;
    setAutoVoiceEnabled(next);
    if (next) {
      const prefix =
        language === "hi" ? "आवाज़ गाइड चालू हो गया है। " : "Voice guide enabled. ";
      if (onSpeakPage) {
        const guideKey =
          activeSection === "SCANNER"
            ? "scanner"
            : activeSection === "SIGNALS" || activeSection === "PAPER_TRADING"
              ? "signals"
              : "evidence";
        speak(prefix + t.header.tabGuides[guideKey], { id: "global-guide", language });
      }
    } else {
      stop();
    }
  }

  function handleSwitchLanguage(nextLang: AppLanguage) {
    applyLanguage(nextLang);
    if (autoVoiceEnabled) {
      speak(
        nextLang === "hi"
          ? "पूरी वेबसाइट हिंदी में बदल दी गई है।"
          : "Switched entire website to English.",
        { id: "global-guide", language: nextLang },
      );
    }
  }

  return (
    <header className="top-header glass-surface">
      <div className="header-inner">
        <div className="brand-block">
          <div className="brand-mark" aria-hidden="true">
            <img
              src="/signaldesk-logo.jpg"
              alt=""
              width="28"
              height="28"
              style={{ display: "block", borderRadius: 7, objectFit: "cover" }}
            />
          </div>
          <div className="row-wrap">
            <h1 className="brand-title">SignalDesk AI</h1>
            <span className="brand-subtitle">NSE · BSE</span>
          </div>
        </div>

        <div className="header-controls" data-tour="header-utilities">
          {healthError ? (
            <span className="badge badge-negative" role="status">
              <ShieldAlert size={12} aria-hidden="true" />
              {t.header.backendOffline}
            </span>
          ) : null}

          {signalsSuspended ? (
            <span className="badge badge-warning" role="status">
              <ShieldAlert size={12} aria-hidden="true" />
              {t.header.signalsSuspended}
            </span>
          ) : null}

          <div className="control-cluster">
            <button
              type="button"
              data-testid="voice-toggle-btn"
              className={`btn btn-sm voice-toggle-btn ${autoVoiceEnabled ? "btn-primary" : ""}`}
              aria-pressed={autoVoiceEnabled}
              onClick={handleToggleAutoVoice}
              title={
                language === "hi" && !hasHindiVoice && speechSupported
                  ? t.header.hindiVoiceHint
                  : undefined
              }
            >
              {autoVoiceEnabled ? (
                <Volume2 size={13} aria-hidden="true" />
              ) : (
                <VolumeX size={13} aria-hidden="true" />
              )}
              <span>{autoVoiceEnabled ? t.header.voiceGuideOn : t.header.voiceGuideOff}</span>
            </button>

            {onSpeakPage ? (
              <button
                type="button"
                data-testid="speak-page-btn"
                className="btn btn-sm speak-page-btn"
                onClick={onSpeakPage}
                disabled={!speechSupported}
              >
                <Volume2 size={13} aria-hidden="true" />
                <span>{t.header.speakPage}</span>
              </button>
            ) : null}

            {activeSpeakerId !== null ? (
              <button type="button" className="btn btn-sm btn-warning" onClick={stop}>
                <Square size={12} aria-hidden="true" />
                <span>{t.header.stopVoice}</span>
              </button>
            ) : null}

            {autoVoiceEnabled ? (
              <select
                aria-label={t.header.speedLabel}
                className="select"
                style={{ width: "auto", padding: "4px 8px", fontSize: 12, minHeight: 32 }}
                value={String(speechRate)}
                onChange={(e) => setSpeechRate(Number(e.target.value))}
              >
                <option value="0.85">{t.header.speedSlow}</option>
                <option value="0.96">{t.header.speedNormal}</option>
                <option value="1.2">{t.header.speedFast}</option>
              </select>
            ) : null}
          </div>

          {onStartTour ? (
            <button
              type="button"
              data-testid="replay-tour-btn"
              className="btn btn-sm"
              aria-label={t.header.replayTourLabel}
              onClick={onStartTour}
            >
              <Compass size={13} aria-hidden="true" />
              <span>{t.header.takeTourBtn}</span>
            </button>
          ) : null}

          {onOpenAccessibility ? (
            <button type="button" className="btn btn-sm" onClick={onOpenAccessibility}>
              <Keyboard size={13} aria-hidden="true" />
              <span>{t.header.shortcutsBtn}</span>
            </button>
          ) : null}

          <button
            type="button"
            data-testid="theme-toggle-btn"
            className="btn btn-sm"
            aria-pressed={theme === "light"}
            onClick={toggleTheme}
          >
            {theme === "dark" ? (
              <Sun size={13} aria-hidden="true" />
            ) : (
              <Moon size={13} aria-hidden="true" />
            )}
            <span>{theme === "dark" ? t.header.themeLight : t.header.themeDark}</span>
          </button>

          <div className="lang-switch" role="group" aria-label={t.header.languageGroupLabel}>
            <button
              type="button"
              className={`lang-btn ${language === "en" ? "active" : ""}`}
              aria-pressed={language === "en"}
              onClick={() => handleSwitchLanguage("en")}
            >
              EN
            </button>
            <button
              type="button"
              className={`lang-btn ${language === "hi" ? "active" : ""}`}
              aria-pressed={language === "hi"}
              onClick={() => handleSwitchLanguage("hi")}
            >
              हिंदी
            </button>
          </div>

          {user ? (
            <div className="row-wrap">
              <span className="badge badge-info">
                <UserCheck size={12} aria-hidden="true" />
                {user.full_name}
              </span>
              <button type="button" className="btn btn-sm" onClick={onLogout}>
                <LogOut size={13} aria-hidden="true" />
                {t.common.signOut}
              </button>
            </div>
          ) : (
            <button type="button" className="btn btn-sm" onClick={onOpenAuth}>
              <LogIn size={13} aria-hidden="true" />
              {t.header.signInRegister}
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
