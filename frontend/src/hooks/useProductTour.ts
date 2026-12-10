import { useCallback, useEffect, useRef, useState } from "react";
import { driver, type Driver, type DriveStep, type HookOpts, type PopoverDOM } from "driver.js";
import "driver.js/dist/driver.css";
import type { NavDestination } from "../components/SidebarNav";
import type { AppLanguage } from "../utils/beginnerGuide";
import type { UiDictionary } from "../utils/i18n";
import {
  buildMainTourSteps,
  buildPageTourSteps,
  hasSeenPageTour,
  markPageTourSeen,
  markProductTourSeen,
  waitForTourElement,
} from "../utils/productTour";

export type TourMode = "PAGE" | "FULL";

const PAGE_FIRST_SELECTOR: Record<NavDestination, string> = {
  SCANNER: '[data-tour="sidebar-nav"]',
  SIGNALS: '[data-tour="signals-controls"]',
  PAPER_TRADING: '[data-tour="paper-workspace"]',
  EVIDENCE: '[data-tour="evidence-header"]',
  EVIDENCE_DEBATE: '[data-tour="debate-panel"]',
  EVIDENCE_SCENARIOS: '[data-tour="scenario-panel"]',
  EVIDENCE_AUDIT: '[data-tour="audit-scorecard"]',
};

interface UseProductTourOptions {
  autoTour: boolean;
  activeNav: NavDestination;
  language: AppLanguage;
  dict: UiDictionary;
  onNavigate: (dest: NavDestination) => void;
  onChangeLanguage?: (lang: AppLanguage) => void;
  autoVoiceEnabled: boolean;
  speak: (text: string, opts?: { id?: string; language?: AppLanguage }) => void;
  announce: (text: string, priority?: "polite" | "assertive") => void;
  stopVoice: () => void;
}

/**
 * Manages the Driver.js interactive guided product tour across all application pages,
 * supporting per-page onboarding, Full App walkthrough, live EN/Hindi toggling,
 * persistence, accessibility announcements, and cleanup.
 */
export function useProductTour({
  autoTour,
  activeNav,
  language,
  dict,
  onNavigate,
  onChangeLanguage,
  autoVoiceEnabled,
  speak,
  announce,
  stopVoice,
}: UseProductTourOptions) {
  const driverRef = useRef<Driver | null>(null);
  const transitionLockRef = useRef(false);
  const rebuildingForLangRef = useRef(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const tourModeRef = useRef<TourMode>("PAGE");
  const tourPageRef = useRef<NavDestination>(activeNav);
  const activeNavRef = useRef<NavDestination>(activeNav);
  activeNavRef.current = activeNav;

  const [isTourActive, setIsTourActive] = useState(false);

  const dictRef = useRef(dict);
  dictRef.current = dict;
  const langRef = useRef(language);
  langRef.current = language;
  const voiceRef = useRef({ autoVoiceEnabled, speak, announce, stopVoice });
  voiceRef.current = { autoVoiceEnabled, speak, announce, stopVoice };
  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;
  const changeLangRef = useRef(onChangeLanguage);
  changeLangRef.current = onChangeLanguage;

  const navigateAndWait = useCallback(async (route: NavDestination, selector: string) => {
    navigateRef.current(route);
    await waitForTourElement(selector, 1500);
  }, []);

  const attachPopoverExtras = useCallback((popover: PopoverDOM, opts: HookOpts) => {
    const activeDict = dictRef.current;
    popover.closeButton.setAttribute("aria-label", activeDict.tour.closeLabel);
    popover.wrapper.setAttribute("aria-label", popover.title.textContent || "Product Tour");

    // Inline EN | हिंदी segmented toggle directly inside the popover header
    const existingLangSwitch = popover.wrapper.querySelector(".signaldesk-tour-lang-switch");
    if (existingLangSwitch) {
      existingLangSwitch.remove();
    }
    if (changeLangRef.current) {
      const wrap = document.createElement("div");
      wrap.className = "signaldesk-tour-lang-switch";
      wrap.setAttribute("role", "group");
      wrap.setAttribute("aria-label", activeDict.header.languageGroupLabel);

      const currentLang = langRef.current;

      const enBtn = document.createElement("button");
      enBtn.type = "button";
      enBtn.className = `signaldesk-tour-lang-pill ${currentLang === "en" ? "active" : ""}`;
      enBtn.textContent = "EN";
      enBtn.setAttribute("aria-pressed", String(currentLang === "en"));
      if (currentLang !== "en") {
        enBtn.setAttribute("data-testid", "tour-lang-toggle-btn");
        enBtn.setAttribute("aria-label", activeDict.tour.switchLangLabel);
      }
      enBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (langRef.current !== "en") {
          changeLangRef.current?.("en");
        }
      });

      const hiBtn = document.createElement("button");
      hiBtn.type = "button";
      hiBtn.className = `signaldesk-tour-lang-pill ${currentLang === "hi" ? "active" : ""}`;
      hiBtn.textContent = "हिंदी";
      hiBtn.setAttribute("aria-pressed", String(currentLang === "hi"));
      if (currentLang !== "hi") {
        hiBtn.setAttribute("data-testid", "tour-lang-toggle-btn");
        hiBtn.setAttribute("aria-label", activeDict.tour.switchLangLabel);
      }
      hiBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (langRef.current !== "hi") {
          changeLangRef.current?.("hi");
        }
      });

      wrap.appendChild(enBtn);
      wrap.appendChild(hiBtn);
      popover.wrapper.insertBefore(wrap, popover.title);
    }

    // Add visible Skip Tour button in footer alongside Back / Next / Finish
    const existingSkip = popover.footerButtons.querySelector(".signaldesk-tour-skip-btn");
    if (existingSkip) {
      existingSkip.remove();
    }
    if (!opts.driver.isLastStep()) {
      const skipBtn = document.createElement("button");
      skipBtn.type = "button";
      skipBtn.className = "signaldesk-tour-skip-btn";
      skipBtn.setAttribute("data-testid", "tour-skip-btn");
      skipBtn.textContent = activeDict.tour.skipBtn;
      skipBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        markPageTourSeen(tourPageRef.current, langRef.current);
        if (tourModeRef.current === "FULL") {
          markProductTourSeen();
        }
        opts.driver.destroy();
      });
      popover.footerButtons.insertBefore(skipBtn, popover.footerButtons.firstChild);
    }
  }, []);

  const buildConfigForSteps = useCallback(
    (steps: DriveStep[], currentDict: UiDictionary, instant = false) => ({
      steps,
      animate:
        instant
          ? false
          : typeof window !== "undefined" &&
              typeof window.matchMedia === "function" &&
              window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? false
            : true,
      smoothScroll: true,
      allowClose: true,
      allowedElements: ".lang-switch",
      overlayClickBehavior: "none" as const,
      overlayOpacity: 0.68,
      stagePadding: 8,
      stageRadius: 12,
      popoverOffset: 12,
      popoverClass: "signaldesk-tour-popover",
      showProgress: true,
      progressText: currentDict.tour.progressText,
      nextBtnText: currentDict.tour.nextBtn,
      prevBtnText: currentDict.tour.prevBtn,
      doneBtnText: currentDict.tour.doneBtn,
      closeBtnLabel: currentDict.tour.closeLabel,
      showButtons: ["previous", "next", "close"] as Array<"previous" | "next" | "close">,
      skipMissingElement: true,
      waitForElement: 1200,
      onPopoverRender: attachPopoverExtras,
      onHighlighted: (
        _el: Element | undefined,
        step: { popover?: { title?: string; description?: string } },
      ) => {
        const title = step.popover?.title ?? "";
        const desc = step.popover?.description ?? "";
        const spoken = [title, desc].filter(Boolean).join(". ");
        if (spoken) {
          voiceRef.current.announce(spoken, "polite");
          if (voiceRef.current.autoVoiceEnabled) {
            voiceRef.current.speak(spoken, {
              id: "product-tour",
              language: langRef.current,
            });
          }
        }
      },
      onDestroyed: (_el: Element | undefined, _step: unknown, opts: HookOpts) => {
        transitionLockRef.current = false;

        if (rebuildingForLangRef.current) {
          return;
        }

        setIsTourActive(false);

        if (
          opts.reason === "done" ||
          opts.reason === "close" ||
          opts.reason === "escape" ||
          opts.reason === "overlay"
        ) {
          markPageTourSeen(tourPageRef.current, langRef.current);
          if (tourModeRef.current === "FULL") {
            markProductTourSeen();
          }
        }

        if (driverRef.current === opts.driver) {
          driverRef.current = null;
        }

        if (opts.reason !== "replaced") {
          const target = previousFocusRef.current;
          previousFocusRef.current = null;
          if (target && target.isConnected) {
            window.setTimeout(() => target.focus(), 0);
          }
        }
      },
    }),
    [attachPopoverExtras],
  );

  const launchSteps = useCallback(
    (steps: DriveStep[], startStepIndex = 0) => {
      if (steps.length === 0) return;

      if (driverRef.current?.isActive()) {
        rebuildingForLangRef.current = true;
        driverRef.current.destroy();
        rebuildingForLangRef.current = false;
      }

      const d = driver(buildConfigForSteps(steps, dictRef.current));
      driverRef.current = d;
      setIsTourActive(true);
      voiceRef.current.announce(dictRef.current.tour.welcomeAnnouncement, "polite");
      const boundedIdx = Math.min(startStepIndex, steps.length - 1);
      d.drive(boundedIdx);
    },
    [buildConfigForSteps],
  );

  const startPageTour = useCallback(
    async (page: NavDestination = activeNavRef.current, startStepIndex = 0) => {
      if (document.activeElement instanceof HTMLElement) {
        previousFocusRef.current = document.activeElement;
      }
      tourModeRef.current = "PAGE";
      tourPageRef.current = page;

      if (activeNavRef.current !== page) {
        navigateRef.current(page);
      }
      await waitForTourElement(PAGE_FIRST_SELECTOR[page], 1200);
      if (page === "SIGNALS") {
        await waitForTourElement('[data-tour="signals-plan"]', 550);
      } else if (page === "PAPER_TRADING") {
        await waitForTourElement('[data-tour="paper-order-panel"]', 550);
      }
      const steps = buildPageTourSteps(page, dictRef.current);
      launchSteps(steps, startStepIndex);
    },
    [launchSteps],
  );

  const startFullTour = useCallback(
    async (startStepIndex = 0) => {
      if (document.activeElement instanceof HTMLElement) {
        previousFocusRef.current = document.activeElement;
      }
      tourModeRef.current = "FULL";
      tourPageRef.current = "SCANNER";

      navigateRef.current("SCANNER");
      await waitForTourElement('[data-tour="sidebar-nav"]', 1000);
      const steps = buildMainTourSteps(dictRef.current, {
        navigateAndWait,
        getTransitionLock: () => transitionLockRef.current,
        setTransitionLock: (locked) => {
          transitionLockRef.current = locked;
        },
      });
      launchSteps(steps, startStepIndex);
    },
    [launchSteps, navigateAndWait],
  );

  const stopTour = useCallback(() => {
    const active = driverRef.current;
    if (active) {
      active.destroy();
      driverRef.current = null;
    }
    setIsTourActive(false);
    transitionLockRef.current = false;
  }, []);

  // Cleanly re-render the exact active step when user switches EN <-> Hindi mid-tour
  useEffect(() => {
    const active = driverRef.current;
    if (!active || !active.isActive()) return;
    const currentIndex = active.getActiveIndex() ?? 0;

    rebuildingForLangRef.current = true;
    active.destroy();
    driverRef.current = null;
    rebuildingForLangRef.current = false;

    const steps =
      tourModeRef.current === "FULL"
        ? buildMainTourSteps(dict, {
            navigateAndWait,
            getTransitionLock: () => transitionLockRef.current,
            setTransitionLock: (locked) => {
              transitionLockRef.current = locked;
            },
          })
        : buildPageTourSteps(tourPageRef.current, dict);

    const rebuilt = driver(buildConfigForSteps(steps, dict, true));
    driverRef.current = rebuilt;
    setIsTourActive(true);
    rebuilt.drive(Math.min(currentIndex, steps.length - 1));
  }, [buildConfigForSteps, dict, navigateAndWait]);

  // Auto-launch the active page's tutorial on a user's first visit to that page in the active language
  useEffect(() => {
    if (!autoTour || isTourActive || hasSeenPageTour(activeNav, language)) {
      return;
    }
    const timer = window.setTimeout(() => {
      void startPageTour(activeNav, 0);
    }, 340);
    return () => window.clearTimeout(timer);
  }, [activeNav, autoTour, isTourActive, language, startPageTour]);

  // Clean teardown on unmount so the overlay can never remain stuck
  useEffect(() => {
    return () => {
      rebuildingForLangRef.current = true;
      if (driverRef.current) {
        driverRef.current.destroy();
        driverRef.current = null;
      }
      rebuildingForLangRef.current = false;
      transitionLockRef.current = false;
    };
  }, []);

  return {
    isTourActive,
    startTour: () => void startPageTour(activeNavRef.current, 0),
    startPageTour: (page?: NavDestination) => void startPageTour(page ?? activeNavRef.current, 0),
    startFullTour: () => void startFullTour(0),
    stopTour,
  };
}
