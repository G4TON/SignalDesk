import { useCallback, useEffect, useState } from "react";
import { ApiError, getStoredToken, setStoredToken, setUnauthorizedHandler } from "./api/client";
import { api } from "./api/endpoints";
import { AccessibilityModal } from "./components/AccessibilityModal";
import { AuthModal } from "./components/AuthModal";
import { ErrorBanner } from "./components/EmptyErrorState";
import { Header, type ActiveSection } from "./components/Header";
import { SectionEvidence } from "./components/SectionEvidence";
import { SectionScanner } from "./components/SectionScanner";
import { SectionSignals } from "./components/SectionSignals";
import { LanguageProvider, useLanguage } from "./context/LanguageContext";
import { VoiceProvider, useVoice } from "./context/VoiceContext";
import type {
  HealthResponse,
  InstrumentOut,
  ModelReliabilityResponse,
  UserPublic,
} from "./types/api";
import { NAV_LABELS } from "./utils/beginnerGuide";

function AppContent() {
  const { language, setLanguage, t } = useLanguage();
  const {
    autoVoiceEnabled,
    setAutoVoiceEnabled,
    liveAnnouncement,
    livePriority,
    speak,
    stop,
    speakCurrentPage,
  } = useVoice();

  const [activeSection, setActiveSection] = useState<ActiveSection>("SCANNER");
  const [instruments, setInstruments] = useState<InstrumentOut[]>([]);
  const [selectedInstrumentId, setSelectedInstrumentId] = useState<string>("");

  const [user, setUser] = useState<UserPublic | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showA11yModal, setShowA11yModal] = useState(false);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [reliability, setReliability] = useState<ModelReliabilityResponse | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  const loadBootstrap = useCallback(async () => {
    setBootstrapError(null);
    try {
      const [h, rel, insts] = await Promise.all([
        api.getHealth(),
        api.getReliability().catch(() => null),
        api.listInstruments(),
      ]);
      setHealth(h);
      setReliability(rel);
      setInstruments(insts);
      setSelectedInstrumentId((prev) => prev || insts[0]?.instrument_id || "");
    } catch (err) {
      setBootstrapError(
        err instanceof ApiError
          ? err.message
          : language === "hi"
            ? "SignalDesk AI बैकएंड से संपर्क नहीं हो पा रहा। कृपया सर्वर जांचें।"
            : "SignalDesk AI backend is unreachable. Start the FastAPI server and retry.",
      );
    }
  }, [language]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
    });
    void loadBootstrap();

    if (getStoredToken()) {
      api
        .me()
        .then(setUser)
        .catch(() => {
          setStoredToken(null);
          setUser(null);
        });
    }
    return () => setUnauthorizedHandler(null);
  }, [loadBootstrap]);

  const handleSelectSection = useCallback(
    (section: ActiveSection) => {
      setActiveSection(section);
      if (autoVoiceEnabled) {
        window.setTimeout(() => {
          speakCurrentPage(language);
        }, 120);
      }
    },
    [autoVoiceEnabled, language, speakCurrentPage],
  );

  // Global keyboard shortcuts for blind & low-vision users
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !showAuthModal && !showA11yModal) {
        stop();
        return;
      }
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const key = e.key.toLowerCase();
      if (key === "v") {
        e.preventDefault();
        const next = !autoVoiceEnabled;
        setAutoVoiceEnabled(next);
        if (next) speakCurrentPage(language);
        else stop();
      } else if (key === "r") {
        e.preventDefault();
        speakCurrentPage(language);
      } else if (key === "s") {
        e.preventDefault();
        stop();
      } else if (key === "l") {
        e.preventDefault();
        const nextLang = language === "en" ? "hi" : "en";
        setLanguage(nextLang);
        if (autoVoiceEnabled) {
          speak(
            nextLang === "hi"
              ? "पूरी वेबसाइट हिंदी में बदल दी गई है।"
              : "Switched entire website to English.",
            { id: "lang-hotkey", language: nextLang },
          );
        }
      } else if (key === "h") {
        e.preventDefault();
        setShowA11yModal((prev) => !prev);
      } else if (key === "1") {
        e.preventDefault();
        handleSelectSection("SCANNER");
      } else if (key === "2") {
        e.preventDefault();
        handleSelectSection("SIGNALS");
      } else if (key === "3") {
        e.preventDefault();
        handleSelectSection("EVIDENCE");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    autoVoiceEnabled,
    handleSelectSection,
    language,
    setAutoVoiceEnabled,
    setLanguage,
    showA11yModal,
    showAuthModal,
    speak,
    speakCurrentPage,
    stop,
  ]);

  async function handleLogout() {
    try {
      await api.logout();
    } catch {
      // Clear local session regardless of transient network failure
    } finally {
      setStoredToken(null);
      setUser(null);
    }
  }

  function handleInspectSignals(instrumentId: string) {
    setSelectedInstrumentId(instrumentId);
    handleSelectSection("SIGNALS");
  }

  function handleInspectEvidence(instrumentId: string) {
    setSelectedInstrumentId(instrumentId);
    handleSelectSection("EVIDENCE");
  }

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        {t.header.skipToMain}
      </a>

      <div className="sr-only" aria-live={livePriority} aria-atomic="true">
        {liveAnnouncement}
      </div>

      <Header
        activeSection={activeSection}
        onSelectSection={handleSelectSection}
        user={user}
        onOpenAuth={() => setShowAuthModal(true)}
        onLogout={() => void handleLogout()}
        health={health}
        reliability={reliability}
        healthError={bootstrapError}
        language={language}
        onChangeLanguage={setLanguage}
        onSpeakPage={() => speakCurrentPage(language)}
        onOpenAccessibility={() => setShowA11yModal(true)}
      />

      <main id="main-content" className="main-content" tabIndex={-1}>
        {bootstrapError ? (
          <ErrorBanner
            title={
              language === "hi" ? "बैकएंड कनेक्शन उपलब्ध नहीं" : "Backend Connection Unavailable"
            }
            message={bootstrapError}
            onRetry={() => void loadBootstrap()}
          />
        ) : null}

        {activeSection === "SCANNER" ? (
          <div id="panel-scanner" role="tabpanel" aria-labelledby="tab-scanner">
            <SectionScanner
              instruments={instruments}
              onInspectSignals={handleInspectSignals}
              onInspectEvidence={handleInspectEvidence}
              language={language}
            />
          </div>
        ) : null}

        {activeSection === "SIGNALS" ? (
          <div id="panel-signals" role="tabpanel" aria-labelledby="tab-signals">
            <SectionSignals
              instruments={instruments}
              selectedInstrumentId={selectedInstrumentId}
              onSelectInstrument={setSelectedInstrumentId}
              onInspectEvidence={handleInspectEvidence}
              user={user}
              onOpenAuth={() => setShowAuthModal(true)}
              reliability={reliability}
              language={language}
            />
          </div>
        ) : null}

        {activeSection === "EVIDENCE" ? (
          <div id="panel-evidence" role="tabpanel" aria-labelledby="tab-evidence">
            <SectionEvidence
              instruments={instruments}
              selectedInstrumentId={selectedInstrumentId}
              onSelectInstrument={setSelectedInstrumentId}
              user={user}
              onOpenAuth={() => setShowAuthModal(true)}
              reliability={reliability}
              onRefreshReliability={() => {
                void api.getReliability().then(setReliability).catch(() => {});
              }}
              language={language}
            />
          </div>
        ) : null}
      </main>

      <footer className="footer-bar">
        <div className="footer-inner">
          <span>{NAV_LABELS[language].footer}</span>
        </div>
      </footer>

      {showAuthModal ? (
        <AuthModal
          onClose={() => setShowAuthModal(false)}
          onAuthenticated={(u) => setUser(u)}
        />
      ) : null}

      {showA11yModal ? <AccessibilityModal onClose={() => setShowA11yModal(false)} /> : null}
    </div>
  );
}

export function App() {
  return (
    <LanguageProvider>
      <VoiceProvider>
        <AppContent />
      </VoiceProvider>
    </LanguageProvider>
  );
}

export default App;
