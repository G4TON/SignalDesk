import { useRef } from "react";
import {
  Activity,
  BarChart3,
  FileSearch,
  Keyboard,
  LogIn,
  LogOut,
  Radar,
  ShieldAlert,
  Square,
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
  onOpenAccessibility?: () => void;
}

const SECTION_ORDER: ActiveSection[] = ["SCANNER", "SIGNALS", "EVIDENCE"];

/**
 * Sticky institutional header with global Voice Guide, speech speed, keyboard shortcuts guide,
 * full EN/Hindi switcher, drift guard alerts, authentication, and WAI-ARIA tablist navigation.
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
  onOpenAccessibility,
}: HeaderProps) {
  const { language: ctxLang, setLanguage: ctxSetLanguage, t } = useLanguage();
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

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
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
            : activeSection === "SIGNALS"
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

  function handleTabKeyDown(e: React.KeyboardEvent, currentIndex: number) {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (currentIndex + 1) % SECTION_ORDER.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (currentIndex - 1 + SECTION_ORDER.length) % SECTION_ORDER.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = SECTION_ORDER.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const nextSection = SECTION_ORDER[nextIdx];
    if (nextSection) {
      onSelectSection(nextSection);
      tabRefs.current[nextIdx]?.focus();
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
              style={{ width: "auto", padding: "4px 8px", fontSize: 12 }}
              value={String(speechRate)}
              onChange={(e) => setSpeechRate(Number(e.target.value))}
            >
              <option value="0.85">{t.header.speedSlow}</option>
              <option value="0.96">{t.header.speedNormal}</option>
              <option value="1.2">{t.header.speedFast}</option>
            </select>
          ) : null}

          {onOpenAccessibility ? (
            <button type="button" className="btn btn-sm" onClick={onOpenAccessibility}>
              <Keyboard size={13} aria-hidden="true" />
              <span>{t.header.shortcutsBtn}</span>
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
          ref={(el) => {
            tabRefs.current[0] = el;
          }}
          id="tab-scanner"
          type="button"
          role="tab"
          className="nav-tab"
          tabIndex={activeSection === "SCANNER" ? 0 : -1}
          aria-selected={activeSection === "SCANNER"}
          aria-controls="panel-scanner"
          onClick={() => onSelectSection("SCANNER")}
          onKeyDown={(e) => handleTabKeyDown(e, 0)}
        >
          <Radar size={15} aria-hidden="true" />
          <span>{t.header.tabs.scanner}</span>
        </button>

        <button
          ref={(el) => {
            tabRefs.current[1] = el;
          }}
          id="tab-signals"
          type="button"
          role="tab"
          className="nav-tab"
          tabIndex={activeSection === "SIGNALS" ? 0 : -1}
          aria-selected={activeSection === "SIGNALS"}
          aria-controls="panel-signals"
          onClick={() => onSelectSection("SIGNALS")}
          onKeyDown={(e) => handleTabKeyDown(e, 1)}
        >
          <BarChart3 size={15} aria-hidden="true" />
          <span>{t.header.tabs.signals}</span>
        </button>

        <button
          ref={(el) => {
            tabRefs.current[2] = el;
          }}
          id="tab-evidence"
          type="button"
          role="tab"
          className="nav-tab"
          tabIndex={activeSection === "EVIDENCE" ? 0 : -1}
          aria-selected={activeSection === "EVIDENCE"}
          aria-controls="panel-evidence"
          onClick={() => onSelectSection("EVIDENCE")}
          onKeyDown={(e) => handleTabKeyDown(e, 2)}
        >
          <FileSearch size={15} aria-hidden="true" />
          <span>{t.header.tabs.evidence}</span>
        </button>
      </nav>
    </header>
  );
}
