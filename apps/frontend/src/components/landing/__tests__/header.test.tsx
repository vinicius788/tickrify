import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import Header from '@/components/landing/Header';
import { PricingCards } from '@/components/pricing/PricingCards';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';

vi.mock('@clerk/clerk-react', () => ({
  useUser: () => ({ isLoaded: true, user: null }),
  SignedOut: ({ children }: { children: ReactNode }) => <>{children}</>,
  SignedIn: () => null,
  SignInButton: ({ children }: { children: ReactNode }) => <>{children}</>,
  useAuth: () => ({ isLoaded: true, isSignedIn: false, getToken: async () => null }),
}));

vi.mock('@/hooks/useFoundingOffer', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/hooks/useFoundingOffer')>();
  return {
    ...mod,
    useLocalPrices: (language: Parameters<typeof mod.localPricesFrom>[1]) => mod.localPricesFrom(null, language),
    useFounderOffer: () => null,
  };
});
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  warmupPaymentsApi: vi.fn(),
}));

function renderSite(node: ReactNode) {
  window.localStorage.setItem('tickrify-language', 'en');
  return render(
    <LanguageProvider>
      <MemoryRouter>{node}</MemoryRouter>
    </LanguageProvider>,
  );
}

describe('cabecalho do site (Main.dc.html)', () => {
  afterEach(() => cleanup());

  it('"Log in" fica num invólucro que some no celular; "Start free" leva a analise gratis', () => {
    renderSite(<Header />);
    const login = screen.getByRole('button', { name: 'Log in' });
    expect(login.closest('.site-header-login')).not.toBeNull();
    const cta = screen.getByRole('link', { name: 'Start free' });
    expect(cta.getAttribute('href')).toBe('/try');
  });

  it('o menu do celular abre em lista logo abaixo do cabecalho, com os links e o login', async () => {
    const user = userEvent.setup();
    renderSite(<Header />);
    expect(document.getElementById('site-menu')).toBeNull();
    const burger = screen.getByRole('button', { name: 'Main menu' });
    await user.click(burger);
    expect(burger.getAttribute('aria-expanded')).toBe('true');
    const menu = within(document.getElementById('site-menu') as HTMLElement);
    expect(menu.getByRole('link', { name: 'How it works' }).getAttribute('href')).toBe('/#how');
    expect(menu.getByRole('link', { name: 'Pricing' }).getAttribute('href')).toBe('/pricing');
    expect(menu.getByRole('link', { name: 'Log in' }).getAttribute('href')).toBe('/sign-in');
  });
});

describe('cartao de preco sem oferta de lancamento (EARLY35 saiu em 23/11/2026)', () => {
  afterEach(() => cleanup());

  it('$29 sem risco, sem preco de 1o mes', () => {
    const { container } = renderSite(<PricingCards />);
    expect(container.querySelector('s')).toBeNull();
    expect(container.querySelector('[data-plan="monthly"] .site-price b')?.textContent).toBe('$29');
    expect(container.textContent).not.toMatch(/EARLY\d|35\s?%/);
  });
});
