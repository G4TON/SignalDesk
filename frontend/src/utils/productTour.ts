import type { Alignment, DriveStep, Side } from "driver.js";
import type { NavDestination } from "../components/SidebarNav";
import type { AppLanguage } from "./beginnerGuide";
import type { UiDictionary } from "./i18n";

export const TOUR_STORAGE_KEY = "signaldesk_tour_v1_completed";
export const TOUR_PAGES_STORAGE_KEY = "signaldesk_tour_v2_seen_pages";

function getSafeLocalStorage(): Storage | null {
  try {
    if (
      typeof window !== "undefined" &&
      window.localStorage &&
      typeof window.localStorage.getItem === "function"
    ) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted browser contexts
  }
  return null;
}

function readSeenPagesMap(): Record<string, boolean> {
  const storage = getSafeLocalStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(TOUR_PAGES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

export function hasSeenProductTour(): boolean {
  const storage = getSafeLocalStorage();
  if (!storage) return false;
  try {
    return storage.getItem(TOUR_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function hasSeenPageTour(
  page: NavDestination,
  language: AppLanguage = "en",
): boolean {
  const map = readSeenPagesMap();
  const langKey = `${language}:${page}`;
  if (typeof map[langKey] === "boolean") {
    return Boolean(map[langKey]);
  }
  // Backward compatibility for bare page keys stored before per-language tracking
  return Boolean(map[page]);
}

export function markProductTourSeen(): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    storage.setItem(TOUR_STORAGE_KEY, "1");
  } catch {
    // Ignore storage errors
  }
}

export function markPageTourSeen(
  page: NavDestination,
  language: AppLanguage = "en",
): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    const map = readSeenPagesMap();
    map[`${language}:${page}`] = true;
    storage.setItem(TOUR_PAGES_STORAGE_KEY, JSON.stringify(map));
    if (page === "SCANNER") {
      storage.setItem(TOUR_STORAGE_KEY, "1");
    }
  } catch {
    // Ignore storage errors
  }
}

export function resetProductTour(): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(TOUR_STORAGE_KEY);
    storage.removeItem(TOUR_PAGES_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Waits briefly for a dynamically mounted target selector after route/tab changes.
 * Resolves to null instead of throwing if the element never appears.
 */
export function waitForTourElement(selector: string, timeoutMs = 1500): Promise<Element | null> {
  if (typeof document === "undefined") {
    return Promise.resolve(null);
  }
  const immediate = document.querySelector(selector);
  if (immediate) {
    return Promise.resolve(immediate);
  }

  return new Promise((resolve) => {
    const start = Date.now();
    const interval = window.setInterval(() => {
      const el = document.querySelector(selector);
      if (el) {
        window.clearInterval(interval);
        resolve(el);
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        window.clearInterval(interval);
        resolve(null);
      }
    }, 35);
  });
}

type TourStepKey = keyof UiDictionary["tour"]["steps"];

interface TourStepBlueprint {
  key: TourStepKey;
  route: NavDestination;
  selector: string;
  side: Side;
  align: Alignment;
}

const MAIN_TOUR_BLUEPRINTS: TourStepBlueprint[] = [
  {
    key: "sidebar",
    route: "SCANNER",
    selector: '[data-tour="sidebar-nav"]',
    side: "right",
    align: "start",
  },
  {
    key: "utilities",
    route: "SCANNER",
    selector: '[data-tour="header-utilities"]',
    side: "bottom",
    align: "end",
  },
  {
    key: "scannerControls",
    route: "SCANNER",
    selector: '[data-tour="scanner-controls"]',
    side: "bottom",
    align: "start",
  },
  {
    key: "scannerCta",
    route: "SCANNER",
    selector: '[data-tour="scanner-cta"]',
    side: "top",
    align: "center",
  },
  {
    key: "signals",
    route: "SIGNALS",
    selector: '[data-tour="signals-controls"]',
    side: "bottom",
    align: "start",
  },
  {
    key: "paperTrading",
    route: "PAPER_TRADING",
    selector: '[data-tour="paper-workspace"]',
    side: "bottom",
    align: "start",
  },
  {
    key: "evidence",
    route: "EVIDENCE",
    selector: '[data-tour="evidence-header"]',
    side: "bottom",
    align: "start",
  },
  {
    key: "researchTabs",
    route: "EVIDENCE",
    selector: '[data-tour="sidebar-research-links"]',
    side: "right",
    align: "center",
  },
];

export interface TourNavigationHandlers {
  navigateAndWait: (route: NavDestination, selector: string) => Promise<void>;
  getTransitionLock: () => boolean;
  setTransitionLock: (locked: boolean) => void;
}

/**
 * Builds the 8-step Full App Tour across Scanner, Signals, Paper Trading, and Evidence.
 */
export function buildMainTourSteps(
  dict: UiDictionary,
  handlers: TourNavigationHandlers,
): DriveStep[] {
  return MAIN_TOUR_BLUEPRINTS.map((bp, index) => {
    const copy = dict.tour.steps[bp.key];
    const nextBp = MAIN_TOUR_BLUEPRINTS[index + 1];
    const prevBp = MAIN_TOUR_BLUEPRINTS[index - 1];

    return {
      element: bp.selector,
      skipMissingElement: true,
      waitForElement: 1200,
      popover: {
        title: copy.title,
        description: copy.description,
        side: bp.side,
        align: bp.align,
        onNextClick: nextBp
          ? (_el, _step, opts) => {
              if (handlers.getTransitionLock()) return;
              if (nextBp.route === bp.route && document.querySelector(nextBp.selector)) {
                opts.driver.moveNext();
                return;
              }
              handlers.setTransitionLock(true);
              void handlers
                .navigateAndWait(nextBp.route, nextBp.selector)
                .finally(() => {
                  handlers.setTransitionLock(false);
                  if (opts.driver.isActive()) {
                    opts.driver.moveNext();
                  }
                });
            }
          : undefined,
        onPrevClick: prevBp
          ? (_el, _step, opts) => {
              if (handlers.getTransitionLock()) return;
              if (prevBp.route === bp.route && document.querySelector(prevBp.selector)) {
                opts.driver.movePrevious();
                return;
              }
              handlers.setTransitionLock(true);
              void handlers
                .navigateAndWait(prevBp.route, prevBp.selector)
                .finally(() => {
                  handlers.setTransitionLock(false);
                  if (opts.driver.isActive()) {
                    opts.driver.movePrevious();
                  }
                });
            }
          : undefined,
      },
    };
  });
}

function toStep(
  selector: string,
  copy: { title: string; description: string },
  side: Side = "bottom",
  align: Alignment = "start",
): DriveStep {
  return {
    element: selector,
    skipMissingElement: true,
    waitForElement: 800,
    popover: {
      title: copy.title,
      description: copy.description,
      side,
      align,
    },
  };
}

function hasSelectorInDom(selector: string): boolean {
  return typeof document !== "undefined" && Boolean(document.querySelector(selector));
}

/**
 * Builds dedicated, localized multi-step tutorial steps for any individual application page.
 */
export function buildPageTourSteps(page: NavDestination, dict: UiDictionary): DriveStep[] {
  const s = dict.tour.steps;
  const p = dict.tour.pages;

  switch (page) {
    case "SCANNER":
      return [
        toStep('[data-tour="sidebar-nav"]', s.sidebar, "right", "start"),
        toStep('[data-tour="header-utilities"]', s.utilities, "bottom", "end"),
        toStep('[data-tour="scanner-controls"]', s.scannerControls, "bottom", "start"),
        toStep('[data-tour="scanner-cta"]', s.scannerCta, "top", "center"),
      ];

    case "SIGNALS": {
      const steps: DriveStep[] = [
        toStep('[data-tour="signals-controls"]', p.signalsFilter, "bottom", "start"),
      ];
      if (hasSelectorInDom('[data-tour="signals-plan"]')) {
        steps.push(toStep('[data-tour="signals-plan"]', p.signalsPlan, "bottom", "start"));
      }
      if (hasSelectorInDom('[data-tour="signals-chart"]')) {
        steps.push(toStep('[data-tour="signals-chart"]', p.signalsChart, "top", "center"));
      }
      if (hasSelectorInDom('[data-tour="signals-actions"]')) {
        steps.push(toStep('[data-tour="signals-actions"]', p.signalsActions, "bottom", "end"));
      }
      if (steps.length === 1) {
        steps.push(toStep('[data-tour="header-utilities"]', s.utilities, "bottom", "end"));
      }
      return steps;
    }

    case "PAPER_TRADING": {
      const steps: DriveStep[] = [
        toStep('[data-tour="paper-workspace"]', p.paperWorkspace, "bottom", "start"),
      ];
      if (hasSelectorInDom('[data-tour="paper-order-panel"]')) {
        steps.push(toStep('[data-tour="paper-order-panel"]', p.paperOrder, "top", "start"));
      }
      if (hasSelectorInDom('[data-tour="paper-chart-link"]')) {
        steps.push(toStep('[data-tour="paper-chart-link"]', p.paperChartLink, "bottom", "end"));
      }
      if (steps.length === 1) {
        steps.push(toStep('[data-tour="header-utilities"]', s.utilities, "bottom", "end"));
      }
      return steps;
    }

    case "EVIDENCE":
      return [
        toStep('[data-tour="evidence-header"]', p.evidenceHeader, "bottom", "start"),
        toStep('[data-tour="evidence-subtabs"]', p.evidenceSubtabs, "bottom", "start"),
        toStep('[data-tour="submit-claim-panel"]', p.submitClaim, "top", "start"),
        toStep('[data-tour="claims-filters"]', p.claimsFilters, "bottom", "start"),
      ];

    case "EVIDENCE_DEBATE":
      return [
        toStep('[data-tour="evidence-header"]', p.debateHeader, "bottom", "start"),
        toStep('[data-tour="debate-panel"]', p.debatePanel, "top", "start"),
        toStep('[data-tour="debate-actions"]', p.debateActions, "bottom", "end"),
      ];

    case "EVIDENCE_SCENARIOS": {
      const steps: DriveStep[] = [
        toStep('[data-tour="scenario-panel"]', p.scenarioPanel, "bottom", "start"),
      ];
      if (hasSelectorInDom('[data-tour="scenario-compare"]')) {
        steps.push(toStep('[data-tour="scenario-compare"]', p.scenarioCompare, "top", "start"));
      }
      if (hasSelectorInDom('[data-tour="scenario-create"]')) {
        steps.push(toStep('[data-tour="scenario-create"]', p.scenarioCreate, "top", "start"));
      }
      if (steps.length === 1) {
        steps.push(toStep('[data-tour="evidence-subtabs"]', p.evidenceSubtabs, "bottom", "start"));
      }
      return steps;
    }

    case "EVIDENCE_AUDIT":
      return [
        toStep('[data-tour="audit-scorecard"]', p.auditScorecard, "bottom", "start"),
        toStep('[data-tour="audit-log"]', p.auditLog, "top", "start"),
      ];
  }
}
