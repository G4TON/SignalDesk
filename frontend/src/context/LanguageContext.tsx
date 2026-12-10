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

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<AppLanguage>("en");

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
