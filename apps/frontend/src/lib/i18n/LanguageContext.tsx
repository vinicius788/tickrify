import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { useAuth } from '@clerk/clerk-react';
import { buildApiUrl } from '../api';
import { toast } from '@/hooks/use-toast';
import { isLoggedAreaPath } from '@/lib/utils';
import { Language, Translations, getTranslations, getStoredLanguage, getStoredLanguageAt, setStoredLanguage, isLanguage, STORAGE_KEY, STORAGE_AT_KEY } from './index';

interface LanguageContextValue {
  language: Language;
  t: Translations;
  setLanguage: (lang: Language) => void;
}

/** Exportado so para o inspetor do /admin fixar o inglês na prévia do que a pessoa viu. */
export const LanguageContext = createContext<LanguageContextValue | null>(null);
type AccountConnection = { save: (language: Language) => void; revision: number };
type Choice = React.MutableRefObject<{ language: Language; at: number | null }>;
const AccountContext = createContext<{
  connection: React.MutableRefObject<AccountConnection | null>;
  choice: Choice;
  apply: (language: Language, at: number | null) => void;
} | null>(null);

const parseAt = (value: unknown): number | null => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) && at > 0 ? at : null;
};

/**
 * Idioma: vale a escolha MAIS RECENTE entre o aparelho (`tickrify-language-at`)
 * e a conta (`languageUpdatedAt`). Outra aba so muda este idioma com uma data
 * mais nova e nunca regrava o armazenamento, entao duas abas nao alternam.
 */
export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [language, setLang] = useState<Language>(getStoredLanguage);
  const choice: Choice = useRef({ language, at: getStoredLanguageAt() });
  const connection = useRef<AccountConnection | null>(null);
  const apply = useCallback((lang: Language, at: number | null) => {
    choice.current = { language: lang, at: at ?? choice.current.at };
    setLang(lang);
    setStoredLanguage(lang, at);
  }, []);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  useEffect(() => {
    const receive = (event: StorageEvent) => {
      if (event.key !== STORAGE_AT_KEY) return;
      const at = Number(event.newValue);
      let stored: string | null = null;
      try { stored = localStorage.getItem(STORAGE_KEY); } catch { return; }
      if (!Number.isFinite(at) || at <= 0 || !isLanguage(stored)) return;
      const mine = choice.current;
      if (at > (mine.at ?? 0)) {
        choice.current = { language: stored, at };
        setLang(stored);
      } else if (stored === mine.language) {
        // Mesma escolha, so a data do servidor: alinha sem trocar nada.
        choice.current = { language: stored, at };
      }
    };
    window.addEventListener('storage', receive);
    return () => window.removeEventListener('storage', receive);
  }, []);

  const setLanguage = useCallback((lang: Language) => {
    apply(lang, Math.max(Date.now(), (choice.current.at ?? 0) + 1));
    if (connection.current) {
      connection.current.revision += 1;
      connection.current.save(lang);
    }
  }, [apply]);

  return (
    <LanguageContext.Provider value={{ language, t: getTranslations(language), setLanguage }}>
      <AccountContext.Provider value={{ connection, choice, apply }}>{children}</AccountContext.Provider>
    </LanguageContext.Provider>
  );
}

/**
 * Inside Clerk, outside App: account language is resolved before analysis screens mount.
 * Na area logada mostra `fallback` enquanto o Clerk carrega e enquanto a conta
 * responde (teto de 10 s); na vitrine so segura depois do login, como antes.
 */
export function AccountLanguageSync({ children, fallback = null }: { children: React.ReactNode; fallback?: React.ReactNode }) {
  const { isLoaded, userId, getToken } = useAuth();
  const account = useContext(AccountContext);
  if (!account) throw new Error('AccountLanguageSync must be used inside LanguageProvider');
  const { connection, choice, apply } = account;
  const [resolvedAccount, setResolvedAccount] = useState<string | null>(null);

  useEffect(() => {
    if (!isLoaded || !userId) {
      connection.current = null;
      setResolvedAccount(null);
      return;
    }
    let active = true;
    let writes = Promise.resolve();
    const current: AccountConnection = {
      revision: 0,
      save(language) {
        // Capture this session's token immediately, never send an old account's
        // pending choice with a token obtained after switching accounts.
        const token = getToken().catch(() => null);
        writes = writes.then(async () => {
          if (!active) return;
          try {
            const bearer = await token;
            if (!active) return;
            if (!bearer) throw new Error('Missing session');
            const res = await fetch(buildApiUrl('/api/auth/preferences'), {
              method: 'PATCH',
              headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ language }),
            });
            if (!res.ok) throw new Error('Preference not saved');
            const saved: { languageUpdatedAt?: unknown } = await res.json().catch(() => ({}));
            const at = parseAt(saved.languageUpdatedAt);
            // A data do servidor passa a ser a do aparelho: no proximo login empatam e nada e regravado.
            if (active && at && choice.current.language === language) apply(language, at);
          } catch {
            if (active) toast({ description: getTranslations(language).common.languageSaveError, variant: 'destructive' });
          }
        });
      },
    };
    connection.current = current;
    void (async () => {
      try {
        const token = await getToken();
        if (!token || !active) return;
        const res = await fetch(buildApiUrl('/api/auth/preferences'), {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) return;
        const data: { language?: unknown; languageUpdatedAt?: unknown } = await res.json();
        if (!active || current.revision !== 0) return;
        const local = choice.current;
        const accountLanguage = isLanguage(data.language) ? data.language : null;
        const accountAt = parseAt(data.languageUpdatedAt);
        if (local.at !== null && (accountLanguage === null || local.at > (accountAt ?? 0))) {
          // Escolha do aparelho mais nova: a conta passa a ter ela.
          if (accountLanguage !== local.language) current.save(local.language);
        } else if (accountLanguage) {
          // Conta mais nova, ou aparelho sem escolha datada: vale a conta.
          apply(accountLanguage, accountAt);
        }
        // Conta sem idioma e aparelho sem data: fica a escolha local, sem gravar.
      } catch {
        // Offline: keep the local choice. No write-back on login.
      } finally {
        if (active) setResolvedAccount(userId);
      }
    })();
    return () => {
      active = false;
      if (connection.current === current) connection.current = null;
    };
  }, [isLoaded, userId, getToken, connection, choice, apply]);

  const loggedArea = typeof window !== 'undefined' && isLoggedAreaPath(window.location.pathname);
  if (isLoaded && userId && resolvedAccount !== userId) return <>{loggedArea ? fallback : null}</>;
  if (!isLoaded && loggedArea) return <>{fallback}</>;
  return <>{children}</>;
}

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (!ctx) throw new Error('useLanguage must be used inside LanguageProvider');
  return ctx;
}
