import { useCallback, useSyncExternalStore } from 'react';
import { buildApiUrl } from './api';

/**
 * Tema da area logada (13/10/2026). Escuro e o padrao para quem nunca
 * escolheu; o claro so vale depois de escolhido em Configuracoes.
 *
 * Onde mora a escolha: no perfil do usuario no banco (vale em outro aparelho
 * e depois de sair e entrar) e no localStorage (para o script do index.html
 * pintar o tema certo ANTES do React, sem piscar o escuro). O servidor ganha
 * quando os dois divergem, porque e onde a pessoa escolheu por ultimo.
 *
 * So o painel muda (/dashboard, /demo, /admin; o painel do afiliado mora em
 * /dashboard/affiliate): a vitrine e o blog continuam escuros, por isso o
 * atributo sai ao navegar para fora. O script do index.html usa a mesma lista.
 */
export type Theme = 'dark' | 'light';

export const THEME_STORAGE_KEY = 'tickrify_theme';
const THEMED_AREA = /^\/(dashboard|demo|admin)(\/|$)/;
const THEME_EVENT = 'tickrify:theme';

export function isTheme(value: unknown): value is Theme {
  return value === 'dark' || value === 'light';
}

export function getStoredTheme(): Theme {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

/**
 * Cor da barra do sistema e da janela do app instalado (meta theme-color,
 * 10/12/2026): fundo do tema claro (--bg do [data-theme='light']) quando o
 * claro esta ligado, senao o escuro do index.html e do manifest. Segue a
 * escolha da pessoa, nunca o sistema. O script do index.html usa os mesmos valores.
 */
export const THEME_COLORS: Record<Theme, string> = { dark: '#050508', light: '#f6f6f7' };

/** Liga ou desliga o tema claro no documento e acerta o theme-color junto. */
export function setDocumentTheme(theme: Theme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (theme === 'light') root.setAttribute('data-theme', 'light');
  else root.removeAttribute('data-theme');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[theme]);
}

/** Liga o tema guardado so na area logada. Chamado a cada troca de rota. */
export function applyThemeForPath(pathname: string): void {
  setDocumentTheme(THEMED_AREA.test(pathname) && getStoredTheme() === 'light' ? 'light' : 'dark');
}

/** Grava a escolha no aparelho e aplica na hora (sem recarregar). */
export function storeTheme(theme: Theme): void {
  try {
    if (theme === 'light') localStorage.setItem(THEME_STORAGE_KEY, 'light');
    else localStorage.removeItem(THEME_STORAGE_KEY);
  } catch {
    /* sem storage: vale para esta aba e o servidor guarda */
  }
  if (typeof window !== 'undefined') {
    applyThemeForPath(window.location.pathname);
    window.dispatchEvent(new Event(THEME_EVENT));
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(THEME_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(THEME_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** Tema atual, atualizado quando muda (inclusive em outra aba). */
export function useTheme(): [Theme, (theme: Theme) => void] {
  const theme = useSyncExternalStore(subscribe, getStoredTheme, () => 'dark' as Theme);
  const set = useCallback((next: Theme) => storeTheme(next), []);
  return [theme, set];
}

const browserTimezone = (): string | null => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
};

/**
 * Depois do login: o tema guardado na conta vence o do aparelho (outro
 * aparelho, ou outra pessoa que usou este navegador). null no servidor =
 * nunca escolheu = escuro. Falha de rede mantem o que o aparelho tem.
 * Tambem grava o fuso do navegador quando a conta tem outro (horario do
 * resumo de domingo e dos niveis do dia).
 */
export async function syncAccountPreferences(token: string): Promise<void> {
  try {
    const res = await fetch(buildApiUrl('/api/auth/preferences'), { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return;
    const data = (await res.json()) as { theme?: unknown; timezone?: unknown };
    const theme: Theme = isTheme(data?.theme) ? data.theme : 'dark';
    if (theme !== getStoredTheme()) storeTheme(theme);
    const timezone = browserTimezone();
    if (timezone && timezone !== data?.timezone) {
      await fetch(buildApiUrl('/api/auth/preferences'), {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ timezone }),
      });
    }
  } catch {
    /* sem resposta: fica o tema do aparelho */
  }
}

/** Grava a escolha na conta (o evento theme_changed sai do servidor). */
export async function saveThemeToServer(token: string, theme: Theme): Promise<boolean> {
  try {
    const res = await fetch(buildApiUrl('/api/auth/preferences'), {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Componentes da Clerk dentro da area logada (menu da conta e "Manage
 * account"). O provider em main.tsx segue o visual claro da vitrine; o tema
 * escuro passa `clerkDarkAppearance` e o claro `clerkLightAppearance`.
 */
export const clerkDarkAppearance = {
  variables: {
    colorPrimary: '#f7f7f5',
    colorBackground: '#0e1012',
    colorText: '#f7f7f5',
    colorTextSecondary: '#8b9099',
    colorTextOnPrimaryBackground: '#08090a',
    colorNeutral: '#ffffff',
    colorInputBackground: '#08090a',
    colorInputText: '#f7f7f5',
    colorDanger: '#e5484d',
    colorSuccess: '#34c77b',
    colorWarning: '#d9a21b',
    borderRadius: '12px',
  },
  elements: {
    card: { border: '1px solid rgba(255,255,255,0.09)', boxShadow: 'none' },
    modalContent: { boxShadow: 'none' },
    headerTitle: { color: '#f7f7f5', fontWeight: 500 },
    headerSubtitle: { color: '#8b9099' },
    socialButtonsBlockButton: {
      border: '1px solid rgba(255,255,255,0.14)',
      backgroundColor: 'rgba(255,255,255,0.03)',
      color: '#f7f7f5',
    },
    socialButtonsBlockButtonText: { color: '#f7f7f5', fontWeight: 500 },
    dividerLine: { backgroundColor: 'rgba(255,255,255,0.12)' },
    dividerText: { color: '#8b9099' },
    formFieldLabel: { color: '#8b9099' },
    formFieldInput: { border: '1px solid rgba(255,255,255,0.12)', color: '#f7f7f5' },
    formFieldInputShowPasswordButton: { color: '#8b9099' },
    formButtonPrimary: {
      backgroundColor: '#f7f7f5',
      color: '#08090a',
      textTransform: 'none' as const,
      fontWeight: 500,
      boxShadow: 'none',
    },
    footerActionText: { color: '#8b9099' },
    footerActionLink: { color: '#f7f7f5', fontWeight: 500 },
    identityPreviewText: { color: '#f7f7f5' },
    identityPreviewEditButton: { color: '#8b9099' },
    formResendCodeLink: { color: '#f7f7f5' },
    otpCodeFieldInput: { border: '1px solid rgba(255,255,255,0.14)', color: '#f7f7f5' },
    badge: { backgroundColor: 'rgba(255,255,255,0.08)', color: '#8b9099' },
    userButtonPopoverCard: { border: '1px solid rgba(255,255,255,0.09)', boxShadow: 'none' },
    userButtonPopoverActionButton: { color: '#f7f7f5' },
    userButtonPopoverActionButtonText: { color: '#f7f7f5' },
    userButtonPopoverFooter: { display: 'none' },
  },
};

export const clerkLightAppearance = {
  variables: {
    colorPrimary: '#0b0d12',
    colorBackground: '#ffffff',
    colorText: '#0b0d12',
    colorTextSecondary: '#5b616b',
    colorTextOnPrimaryBackground: '#ffffff',
    colorNeutral: '#0b0d12',
    colorInputBackground: '#ffffff',
    colorInputText: '#0b0d12',
    colorDanger: '#c62828',
    colorSuccess: '#06844a',
    colorWarning: '#9a6700',
  },
  elements: {
    card: { border: '1px solid rgba(15,17,22,0.1)', boxShadow: 'none' },
    headerTitle: { color: '#0b0d12', fontWeight: 500 },
    headerSubtitle: { color: '#5b616b' },
    socialButtonsBlockButton: {
      border: '1px solid rgba(15,17,22,0.14)',
      backgroundColor: 'rgba(15,17,22,0.02)',
      color: '#0b0d12',
    },
    socialButtonsBlockButtonText: { color: '#0b0d12', fontWeight: 500 },
    dividerLine: { backgroundColor: 'rgba(15,17,22,0.12)' },
    dividerText: { color: '#5b616b' },
    formFieldLabel: { color: '#5b616b' },
    formFieldInput: { border: '1px solid rgba(15,17,22,0.14)', color: '#0b0d12' },
    formFieldInputShowPasswordButton: { color: '#5b616b' },
    formButtonPrimary: {
      backgroundColor: '#0b0d12',
      color: '#ffffff',
      textTransform: 'none' as const,
      fontWeight: 500,
      boxShadow: 'none',
    },
    footerActionText: { color: '#5b616b' },
    footerActionLink: { color: '#0b0d12', fontWeight: 500 },
    identityPreviewText: { color: '#0b0d12' },
    identityPreviewEditButton: { color: '#5b616b' },
    formResendCodeLink: { color: '#0b0d12' },
    otpCodeFieldInput: { border: '1px solid rgba(15,17,22,0.14)', color: '#0b0d12' },
    badge: { backgroundColor: 'rgba(15,17,22,0.06)', color: '#5b616b' },
    userButtonPopoverCard: { border: '1px solid rgba(15,17,22,0.1)', boxShadow: '0 8px 24px rgba(15,17,22,0.08)' },
    userButtonPopoverActionButton: { color: '#0b0d12' },
    userButtonPopoverActionButtonText: { color: '#0b0d12' },
  },
};
