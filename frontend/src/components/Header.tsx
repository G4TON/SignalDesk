import {
  Activity,
  BarChart3,
  FileSearch,
  LogIn,
  LogOut,
  Radar,
  ShieldAlert,
  UserCheck,
} from "lucide-react";
import type { HealthResponse, ModelReliabilityResponse, UserPublic } from "../types/api";
import { NAV_LABELS, type AppLanguage } from "../utils/beginnerGuide";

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
}

/**
 * Sticky institutional header with drift guard status, language toggle, auth, and 3-section navigation.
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
  language = "en",
  onChangeLanguage,
}: HeaderProps) {
  const signalsSuspended = Boolean(health?.signals_suspended || reliability?.signals_suspended);
  const navCopy = NAV_LABELS[language];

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
              Backend Offline
            </span>
          ) : null}

          {signalsSuspended ? (
            <span className="badge badge-warning" role="status">
              <ShieldAlert size={12} aria-hidden="true" />
              Signals Suspended (Drift Guard)
            </span>
          ) : null}

          {onChangeLanguage ? (
            <div className="lang-switch" role="group" aria-label="Language">
              <button
                type="button"
                className={`lang-btn ${language === "en" ? "active" : ""}`}
                aria-pressed={language === "en"}
                onClick={() => onChangeLanguage("en")}
              >
                EN
              </button>
              <button
                type="button"
                className={`lang-btn ${language === "hi" ? "active" : ""}`}
                aria-pressed={language === "hi"}
                onClick={() => onChangeLanguage("hi")}
              >
                हिं
              </button>
            </div>
          ) : null}

          {user ? (
            <div className="row-wrap">
              <span className="badge badge-info">
                <UserCheck size={12} aria-hidden="true" />
                {user.full_name}
              </span>
              <button type="button" className="btn btn-sm" onClick={onLogout}>
                <LogOut size={13} aria-hidden="true" />
                Sign Out
              </button>
            </div>
          ) : (
            <button type="button" className="btn btn-sm" onClick={onOpenAuth}>
              <LogIn size={13} aria-hidden="true" />
              Sign In / Register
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
          <span>{navCopy.scanner}</span>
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
          <span>{navCopy.signals}</span>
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
          <span>{navCopy.evidence}</span>
        </button>
      </nav>
    </header>
  );
}
