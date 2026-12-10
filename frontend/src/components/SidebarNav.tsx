import { useRef } from "react";
import {
  BarChart3,
  Bot,
  Briefcase,
  ClipboardCheck,
  FileSearch,
  Radar,
  Sparkles,
} from "lucide-react";
import { useLanguage } from "../context/LanguageContext";

export type NavDestination =
  | "SCANNER"
  | "SIGNALS"
  | "PAPER_TRADING"
  | "EVIDENCE"
  | "EVIDENCE_DEBATE"
  | "EVIDENCE_SCENARIOS"
  | "EVIDENCE_AUDIT";

interface SidebarNavProps {
  activeNav: NavDestination;
  onSelectNav: (dest: NavDestination) => void;
}

const NAV_ORDER: NavDestination[] = [
  "SCANNER",
  "SIGNALS",
  "PAPER_TRADING",
  "EVIDENCE",
  "EVIDENCE_DEBATE",
  "EVIDENCE_SCENARIOS",
  "EVIDENCE_AUDIT",
];

/**
 * Vertical left-hand Liquid Glass navigation rail giving every core workflow
 * and research view its own clean 1-click tab.
 */
export function SidebarNav({ activeNav, onSelectNav }: SidebarNavProps) {
  const { t } = useLanguage();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function handleKeyDown(e: React.KeyboardEvent, idx: number) {
    let nextIdx: number | null = null;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      nextIdx = (idx + 1) % NAV_ORDER.length;
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      nextIdx = (idx - 1 + NAV_ORDER.length) % NAV_ORDER.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = NAV_ORDER.length - 1;
    }
    if (nextIdx === null) return;
    e.preventDefault();
    const target = NAV_ORDER[nextIdx];
    if (target) {
      onSelectNav(target);
      tabRefs.current[nextIdx]?.focus();
    }
  }

  return (
    <aside
      className="sidebar-nav glass-surface"
      aria-label="Primary Navigation"
      data-tour="sidebar-nav"
    >
      <nav role="tablist" aria-orientation="vertical" aria-label="Workspace Sections" className="sidebar-list">
        <div className="sidebar-group-label">{t.header.navGroupMain}</div>

        <button
          ref={(el) => {
            tabRefs.current[0] = el;
          }}
          id="tab-scanner"
          type="button"
          role="tab"
          className="sidebar-tab"
          tabIndex={activeNav === "SCANNER" ? 0 : -1}
          aria-selected={activeNav === "SCANNER"}
          aria-controls="panel-scanner"
          onClick={() => onSelectNav("SCANNER")}
          onKeyDown={(e) => handleKeyDown(e, 0)}
        >
          <Radar size={16} aria-hidden="true" />
          <span>{t.header.tabs.scanner}</span>
        </button>

        <button
          ref={(el) => {
            tabRefs.current[1] = el;
          }}
          id="tab-signals"
          type="button"
          role="tab"
          className="sidebar-tab"
          tabIndex={activeNav === "SIGNALS" ? 0 : -1}
          aria-selected={activeNav === "SIGNALS"}
          aria-controls="panel-signals"
          onClick={() => onSelectNav("SIGNALS")}
          onKeyDown={(e) => handleKeyDown(e, 1)}
        >
          <BarChart3 size={16} aria-hidden="true" />
          <span>{t.header.tabs.signals}</span>
        </button>

        <button
          ref={(el) => {
            tabRefs.current[2] = el;
          }}
          id="tab-paper"
          type="button"
          role="tab"
          className="sidebar-tab"
          tabIndex={activeNav === "PAPER_TRADING" ? 0 : -1}
          aria-selected={activeNav === "PAPER_TRADING"}
          aria-controls="panel-paper"
          onClick={() => onSelectNav("PAPER_TRADING")}
          onKeyDown={(e) => handleKeyDown(e, 2)}
        >
          <Briefcase size={16} aria-hidden="true" />
          <span>{t.header.tabs.paperTrading}</span>
        </button>

        <div className="sidebar-divider" aria-hidden="true" />
        <div className="sidebar-group-label">{t.header.navGroupResearch}</div>

        <button
          ref={(el) => {
            tabRefs.current[3] = el;
          }}
          id="tab-evidence"
          type="button"
          role="tab"
          className="sidebar-tab"
          tabIndex={activeNav === "EVIDENCE" ? 0 : -1}
          aria-selected={activeNav === "EVIDENCE"}
          aria-controls="panel-evidence"
          onClick={() => onSelectNav("EVIDENCE")}
          onKeyDown={(e) => handleKeyDown(e, 3)}
        >
          <FileSearch size={16} aria-hidden="true" />
          <span>{t.header.tabs.evidence}</span>
        </button>

        <button
          ref={(el) => {
            tabRefs.current[4] = el;
          }}
          id="tab-nav-debate"
          data-tour="sidebar-research-links"
          type="button"
          role="tab"
          className="sidebar-tab sidebar-tab-sub"
          tabIndex={activeNav === "EVIDENCE_DEBATE" ? 0 : -1}
          aria-selected={activeNav === "EVIDENCE_DEBATE"}
          aria-controls="panel-evidence"
          onClick={() => onSelectNav("EVIDENCE_DEBATE")}
          onKeyDown={(e) => handleKeyDown(e, 4)}
        >
          <Bot size={15} aria-hidden="true" />
          <span>{t.header.tabs.debate}</span>
        </button>

        <button
          ref={(el) => {
            tabRefs.current[5] = el;
          }}
          id="tab-nav-scenarios"
          type="button"
          role="tab"
          className="sidebar-tab sidebar-tab-sub"
          tabIndex={activeNav === "EVIDENCE_SCENARIOS" ? 0 : -1}
          aria-selected={activeNav === "EVIDENCE_SCENARIOS"}
          aria-controls="panel-evidence"
          onClick={() => onSelectNav("EVIDENCE_SCENARIOS")}
          onKeyDown={(e) => handleKeyDown(e, 5)}
        >
          <Sparkles size={15} aria-hidden="true" />
          <span>{t.header.tabs.scenarios}</span>
        </button>

        <button
          ref={(el) => {
            tabRefs.current[6] = el;
          }}
          id="tab-nav-audit"
          type="button"
          role="tab"
          className="sidebar-tab sidebar-tab-sub"
          tabIndex={activeNav === "EVIDENCE_AUDIT" ? 0 : -1}
          aria-selected={activeNav === "EVIDENCE_AUDIT"}
          aria-controls="panel-evidence"
          onClick={() => onSelectNav("EVIDENCE_AUDIT")}
          onKeyDown={(e) => handleKeyDown(e, 6)}
        >
          <ClipboardCheck size={15} aria-hidden="true" />
          <span>{t.header.tabs.audit}</span>
        </button>
      </nav>
    </aside>
  );
}
