import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { AppLanguage } from "../utils/beginnerGuide";
import { DICTIONARY, type UiDictionary } from "../utils/i18n";

interface LanguageContextValue {
  language: AppLanguage;
  setLanguage: (lang: AppLanguage) => void;
  t: UiDictionary;
}

const defaultLanguageValue: LanguageContextValue = {
  language: "en",
  setLanguage: () => {},
  t: DICTIONARY.en,
};

const LanguageContext = createContext<LanguageContextValue>(defaultLanguageValue);

const LANG_STORAGE_KEY = "signaldesk_lang";

function readInitialLanguage(): AppLanguage {
  if (typeof window === "undefined") return "en";
  try {
    const saved = window.localStorage.getItem(LANG_STORAGE_KEY);
    return saved === "hi" ? "hi" : "en";
  } catch {
    return "en";
  }
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<AppLanguage>(readInitialLanguage);

  const setLanguage = (next: AppLanguage) => {
    setLanguageState(next);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(LANG_STORAGE_KEY, next);
      } catch {
        // Ignore storage quota or private browsing errors
      }
    }
  };

  useEffect(() => {
    document.documentElement.lang = language === "hi" ? "hi" : "en";
    document.title =
      language === "hi"
        ? "SignalDesk AI — भारतीय शेयर शोध एवं पेपर ट्रेडिंग"
        : "SignalDesk AI — Indian Equity Research & Paper Trading Intelligence";
  }, [language]);

  const value = useMemo<LanguageContextValue>(
    () => ({
      language,
      setLanguage,
      t: DICTIONARY[language],
    }),
    [language],
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}
