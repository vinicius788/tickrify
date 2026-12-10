import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyThemeForPath, setDocumentTheme, storeTheme, THEME_COLORS, THEME_STORAGE_KEY } from '../theme';

const meta = () => document.querySelector('meta[name="theme-color"]')?.getAttribute('content');

describe('theme-color segue o tema da area logada', () => {
  beforeEach(() => {
    const m = document.createElement('meta');
    m.setAttribute('name', 'theme-color');
    m.setAttribute('content', THEME_COLORS.dark);
    document.head.appendChild(m);
    window.history.replaceState(null, '', '/dashboard');
  });

  afterEach(() => {
    document.querySelector('meta[name="theme-color"]')?.remove();
    document.documentElement.removeAttribute('data-theme');
    localStorage.removeItem(THEME_STORAGE_KEY);
  });

  it('escolher o claro troca para o fundo claro, e o escuro volta', () => {
    storeTheme('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(meta()).toBe(THEME_COLORS.light);
    storeTheme('dark');
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    expect(meta()).toBe(THEME_COLORS.dark);
  });

  it('fora da area logada fica escuro mesmo com o claro escolhido', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    applyThemeForPath('/pricing');
    expect(meta()).toBe(THEME_COLORS.dark);
    applyThemeForPath('/dashboard/agenda');
    expect(meta()).toBe(THEME_COLORS.light);
    setDocumentTheme('dark');
    expect(meta()).toBe(THEME_COLORS.dark);
  });

  it('sem escolha guardada nao segue o sistema: escuro', () => {
    applyThemeForPath('/dashboard');
    expect(meta()).toBe(THEME_COLORS.dark);
  });
});
