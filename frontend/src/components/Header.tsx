import {
  Activity,
  BarChart3,
  FileSearch,
  LogIn,
  LogOut,
  Radar,
  ShieldAlert,
  UserCheck,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useLanguage } from "../context/LanguageContext";
import { useVoice } from "../context/VoiceContext";
import type { HealthResponse, ModelReliabilityResponse, UserPublic } from "../types/api";
import type { AppLanguage } from "../utils/beginnerGuide";

export type ActiveSection = "SCANNER" | "SIGNALS" | "EVIDENCE";

interface HeaderProps {
  activeSection: ActiveSection;
  onSelectSection: (section: ActiveSection) => void;
  user: UserPublic | null;
  onOpenAuth: () => void;
  onLogout: () => void;
  health: HealthResponse | null;
  reliability: ModelReliabilityResponse | null;
  healthError: string | null;
  language?: AppLanguage;
  onChangeLanguage?: (lang: AppLanguage) => void;
  onSpeakPage?: () => void;
}

/**
 * Sticky institutional header with global Voice Guide controls, full EN/Hindi switcher,
 * drift guard alerts, authentication, and 3-section navigation.
 */
export function Header({
  activeSection,
  onSelectSection,
  user,
  onOpenAuth,
  onLogout,
  health,
  reliability,
  healthError,
  language: langProp,
  onChangeLanguage,
  onSpeakPage,
}: HeaderProps) {
  const { language: ctxLang, setLanguage: ctxSetLanguage, t } = useLanguage();
  const {
    speechSupported,
    autoVoiceEnabled,
    setAutoVoiceEnabled,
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
      const guideKey =
        activeSection === "SCANNER"
          ? "scanner"
          : activeSection === "SIGNALS"
            ? "signals"
            : "evidence";
      const prefix =
        language === "hi"
          ? "आवाज़ गाइड चालू हो गया है। "
          : "Voice guide enabled. ";
      speak(prefix + t.header.tabGuides[guideKey], { id: "global-guide", language });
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
    <header className="top-header">
      <div className="header-inner">
        <div className="brand-block">
          <div className="brand-mark" aria-hidden="true">
            <Activity size={16} />
          </div>
          <div className="row-wrap">
            <h1 className="brand-title">SignalDesk AI</h1>
            <span className="brand-subtitle">NSE · BSE</span>
          </div>
        </div>

        <div className="header-controls">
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

          <button
            type="button"
            className={`btn btn-sm ${autoVoiceEnabled ? "btn-primary" : ""}`}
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
            <span>
              {autoVoiceEnabled ? t.header.voiceGuideOn : t.header.voiceGuideOff}
            </span>
          </button>

          {onSpeakPage ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={onSpeakPage}
              disabled={!speechSupported}
            >
              <Volume2 size={13} aria-hidden="true" />
              <span>{t.header.speakPage}</span>
            </button>
          ) : null}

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

      <nav className="nav-bar" aria-label="Primary Sections" role="tablist">
        <button
          id="tab-scanner"
          type="button"
          role="tab"
          className="nav-tab"
          aria-selected={activeSection === "SCANNER"}
          aria-controls="panel-scanner"
          onClick={() => onSelectSection("SCANNER")}
        >
          <Radar size={15} aria-hidden="true" />
          <span>{t.header.tabs.scanner}</span>
        </button>

        <button
          id="tab-signals"
          type="button"
          role="tab"
          className="nav-tab"
          aria-selected={activeSection === "SIGNALS"}
          aria-controls="panel-signals"
          onClick={() => onSelectSection("SIGNALS")}
        >
          <BarChart3 size={15} aria-hidden="true" />
          <span>{t.header.tabs.signals}</span>
        </button>

        <button
          id="tab-evidence"
          type="button"
          role="tab"
          className="nav-tab"
          aria-selected={activeSection === "EVIDENCE"}
          aria-controls="panel-evidence"
          onClick={() => onSelectSection("EVIDENCE")}
        >
          <FileSearch size={15} aria-hidden="true" />
          <span>{t.header.tabs.evidence}</span>
        </button>
      </nav>
    </header>
  );
}
