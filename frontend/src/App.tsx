import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { ApiError, getStoredToken, setStoredToken, setUnauthorizedHandler } from "./api/client";
import { api } from "./api/endpoints";
import { AccessibilityModal } from "./components/AccessibilityModal";
import { AuthModal } from "./components/AuthModal";
import { ErrorBanner, LoadingPanel } from "./components/EmptyErrorState";
import { Header, type ActiveSection } from "./components/Header";
import type { EvidenceTab } from "./components/SectionEvidence";
import { SidebarNav, type NavDestination } from "./components/SidebarNav";
import { LanguageProvider, useLanguage } from "./context/LanguageContext";
import { ThemeProvider } from "./context/ThemeContext";
import { VoiceProvider, useVoice } from "./context/VoiceContext";
import { useProductTour } from "./hooks/useProductTour";

const SectionEvidence = lazy(() =>
  import("./components/SectionEvidence").then((m) => ({ default: m.SectionEvidence })),
);
const SectionPaperTrading = lazy(() =>
  import("./components/SectionPaperTrading").then((m) => ({ default: m.SectionPaperTrading })),
);
const SectionScanner = lazy(() =>
  import("./components/SectionScanner").then((m) => ({ default: m.SectionScanner })),
);
const SectionSignals = lazy(() =>
  import("./components/SectionSignals").then((m) => ({ default: m.SectionSignals })),
);
import type {
  HealthResponse,
  InstrumentOut,
  ModelReliabilityResponse,
  UserPublic,
} from "./types/api";
import { NAV_LABELS } from "./utils/beginnerGuide";

function AppContent({ autoTour }: { autoTour: boolean }) {
  const { language, setLanguage, t } = useLanguage();
  const {
    autoVoiceEnabled,
    setAutoVoiceEnabled,
    liveAnnouncement,
    livePriority,
    speak,
    announce,
    stop,
    speakCurrentPage,
  } = useVoice();

  const [activeNav, setActiveNav] = useState<NavDestination>("SCANNER");
  const [evidenceSubTab, setEvidenceSubTab] = useState<EvidenceTab>("CLAIMS");
  const [instruments, setInstruments] = useState<InstrumentOut[]>([]);
  const [selectedInstrumentId, setSelectedInstrumentId] = useState<string>("");

  const [user, setUser] = useState<UserPublic | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showA11yModal, setShowA11yModal] = useState(false);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [reliability, setReliability] = useState<ModelReliabilityResponse | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  const activeSection: ActiveSection =
    activeNav === "SCANNER"
      ? "SCANNER"
      : activeNav === "SIGNALS"
        ? "SIGNALS"
        : activeNav === "PAPER_TRADING"
          ? "PAPER_TRADING"
          : "EVIDENCE";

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

  const handleSelectNav = useCallback(
    (dest: NavDestination) => {
      setActiveNav(dest);
      if (dest === "EVIDENCE") setEvidenceSubTab("CLAIMS");
      else if (dest === "EVIDENCE_DEBATE") setEvidenceSubTab("DEBATE");
      else if (dest === "EVIDENCE_SCENARIOS") setEvidenceSubTab("SCENARIOS");
      else if (dest === "EVIDENCE_AUDIT") setEvidenceSubTab("AUDIT");

      if (autoVoiceEnabled) {
        window.setTimeout(() => {
          speakCurrentPage(language);
        }, 120);
      }
    },
    [autoVoiceEnabled, language, speakCurrentPage],
  );

  function handleEvidenceSubTabChange(tab: EvidenceTab) {
    setEvidenceSubTab(tab);
    if (tab === "CLAIMS") setActiveNav("EVIDENCE");
    else if (tab === "DEBATE") setActiveNav("EVIDENCE_DEBATE");
    else if (tab === "SCENARIOS") setActiveNav("EVIDENCE_SCENARIOS");
    else if (tab === "AUDIT") setActiveNav("EVIDENCE_AUDIT");
  }

  const { startTour, isTourActive, stopTour } = useProductTour({
    autoTour,
    activeNav,
    language,
    dict: t,
    onNavigate: handleSelectNav,
    onChangeLanguage: setLanguage,
    autoVoiceEnabled,
    speak,
    announce,
    stopVoice: stop,
  });

  // Global keyboard shortcuts for blind & low-vision users
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !showAuthModal && !showA11yModal && !isTourActive) {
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
        handleSelectNav("SCANNER");
      } else if (key === "2") {
        e.preventDefault();
        handleSelectNav("SIGNALS");
      } else if (key === "3") {
        e.preventDefault();
        handleSelectNav("EVIDENCE");
      } else if (key === "4") {
        e.preventDefault();
        handleSelectNav("PAPER_TRADING");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    autoVoiceEnabled,
    handleSelectNav,
    isTourActive,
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
    handleSelectNav("SIGNALS");
  }

  function handleInspectEvidence(instrumentId: string) {
    setSelectedInstrumentId(instrumentId);
    handleSelectNav("EVIDENCE");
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
        user={user}
        onOpenAuth={() => {
          stopTour();
          setShowAuthModal(true);
        }}
        onLogout={() => void handleLogout()}
        health={health}
        reliability={reliability}
        healthError={bootstrapError}
        language={language}
        onChangeLanguage={setLanguage}
        onSpeakPage={() => speakCurrentPage(language)}
        onOpenAccessibility={() => {
          stopTour();
          setShowA11yModal(true);
        }}
        onStartTour={startTour}
      />

      <div className="app-workspace">
        <SidebarNav activeNav={activeNav} onSelectNav={handleSelectNav} />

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

          <Suspense fallback={<LoadingPanel label={t.common.loadingLive} />}>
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
                  onOpenPaperTrading={(id) => {
                    setSelectedInstrumentId(id);
                    handleSelectNav("PAPER_TRADING");
                  }}
                  user={user}
                  onOpenAuth={() => setShowAuthModal(true)}
                  reliability={reliability}
                  language={language}
                />
              </div>
            ) : null}

            {activeSection === "PAPER_TRADING" ? (
              <div id="panel-paper" role="tabpanel" aria-labelledby="tab-paper">
                <SectionPaperTrading
                  instruments={instruments}
                  selectedInstrumentId={selectedInstrumentId}
                  onSelectInstrument={setSelectedInstrumentId}
                  onInspectSignals={handleInspectSignals}
                  user={user}
                  onOpenAuth={() => setShowAuthModal(true)}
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
                  activeSubTab={evidenceSubTab}
                  onSubTabChange={handleEvidenceSubTabChange}
                />
              </div>
            ) : null}
          </Suspense>
        </main>
      </div>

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

export function App({ autoTour = import.meta.env.MODE !== "test" }: { autoTour?: boolean } = {}) {
  return (
    <ThemeProvider>
      <LanguageProvider>
        <VoiceProvider>
          <AppContent autoTour={autoTour} />
        </VoiceProvider>
      </LanguageProvider>
    </ThemeProvider>
  );
}

export default App;
