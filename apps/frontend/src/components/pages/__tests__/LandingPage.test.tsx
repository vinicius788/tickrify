import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import LandingPage from '@/components/pages/LandingPage';
import { track } from '@/lib/analytics';
import { marketChatTargetFromAuthSearch } from '@/lib/checkoutIntent';
import { getTranslations, type Language } from '@/lib/i18n';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';

const auth = { isSignedIn: false };

vi.mock('@clerk/clerk-react', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: auth.isSignedIn, getToken: async () => null }),
  useUser: () => ({ isLoaded: true, user: null }),
  SignedOut: ({ children }: { children: ReactNode }) => <>{children}</>,
  SignedIn: () => null,
  SignInButton: ({ children }: { children: ReactNode }) => <>{children}</>,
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
vi.mock('@/lib/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/analytics')>()),
  track: vi.fn(),
}));

function Where() {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{`${pathname}${search}`}</p>;
}

function renderLanding(language: Language = 'en') {
  window.localStorage.setItem('tickrify-language', language);
  return render(
    <LanguageProvider>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </LanguageProvider>,
  );
}

/**
 * Promessa de acerto, lucro ou sinal, por idioma (17/12/2026: o motor nao tem
 * vantagem comprovada como gerador de sinal). O aviso legal fica de fora: ele
 * existe justamente para dizer que NAO ha sinal.
 */
const FORBIDDEN: Record<Language, RegExp[]> = {
  en: [/\bsignals?\b/i, /win rate/i, /hit rate/i, /guarantee/i, /\bprofit/i],
  pt: [/\bsina(l|is)\b/i, /taxa de acerto/i, /garantid/i, /\blucro/i],
  es: [/\bseñal/i, /tasa de acierto/i, /garantizad/i, /\bganancia/i, /\bbeneficio/i],
  fr: [/\bsigna(l|ux)\b/i, /taux de réussite/i, /garanti/i, /\bprofits?\b/i, /bénéfice/i], // "profitez de 12" (preco anual) e aproveitar, nao lucro
  de: [/signal/i, /trefferquote/i, /gewinnrate/i, /garantiert/i, /\bgewinn/i],
  ja: [/シグナル/, /勝率/, /保証/, /利益/],
};

function landingText(language: Language): string {
  const main = document.querySelector('main')?.cloneNode(true) as HTMLElement;
  main.querySelectorAll('[data-disclaimer]').forEach((node) => node.remove());
  let text = main.textContent ?? '';
  // Nome de plataforma ("Profit", da Nelogica) e marca, nao promessa.
  for (const [name] of getTranslations(language).landing.platforms.items) text = text.split(name).join('');
  return text;
}

describe('landing: leitura rapida e controle de risco, sem promessa de sinal', () => {
  beforeEach(() => {
    auth.isSignedIn = false;
    vi.mocked(track).mockClear();
  });
  afterEach(() => cleanup());

  it.each(Object.keys(FORBIDDEN) as Language[])('nenhuma promessa de sinal, acerto, garantia ou lucro (%s)', (language) => {
    renderLanding(language);
    const text = landingText(language);
    expect(text).toContain(getTranslations(language).landing.hero.titleTop);
    for (const pattern of FORBIDDEN[language]) expect(text).not.toMatch(pattern);
  });

  it('aviso visivel perto do botao principal', () => {
    renderLanding();
    const note = screen.getByText('Tickrify does not give financial advice or trade signals. Trading involves risk.');
    const cta = screen.getAllByRole('link', { name: 'Ask the market for free' })[0];
    expect(note.closest('.site-hero-copy')).toBe(cta.closest('.site-hero-copy'));
  });

  it('botao principal leva ao cadastro com destino /dashboard/market e grava o evento', async () => {
    const user = userEvent.setup();
    renderLanding();
    const cta = screen.getAllByRole('link', { name: 'Ask the market for free' })[0];
    expect(cta.getAttribute('href')).toBe('/sign-up?redirect_url=%2Fdashboard%2Fmarket');

    await user.click(cta);
    expect(screen.getByTestId('where').textContent).toBe('/sign-up?redirect_url=%2Fdashboard%2Fmarket');
    expect(track).toHaveBeenCalledWith('landing_cta_clicked', { cta: 'market_chat' });
    // O cadastro (e o One Tap da tela de cadastro) devolve a pessoa no Market chat.
    expect(marketChatTargetFromAuthSearch('?redirect_url=%2Fdashboard%2Fmarket', 'https://tickrify.com')).toBe('/dashboard/market');
    expect(marketChatTargetFromAuthSearch('', 'https://tickrify.com', '#/?redirect_url=https%3A%2F%2Ftickrify.com%2Fdashboard%2Fmarket')).toBe('/dashboard/market');
    expect(marketChatTargetFromAuthSearch('?redirect_url=https%3A%2F%2Fevil.com%2Fdashboard%2Fmarket', 'https://tickrify.com')).toBeNull();
  });

  it('quem ja tem conta vai direto ao Market chat', () => {
    auth.isSignedIn = true;
    renderLanding();
    expect(screen.getAllByRole('link', { name: 'Ask the market for free' })[0].getAttribute('href')).toBe('/dashboard/market');
  });

  it('botao secundario abre a analise de print e grava o evento', async () => {
    const user = userEvent.setup();
    renderLanding();
    const secondary = screen.getAllByRole('link', { name: 'Analyze a chart' })[0];
    expect(secondary.getAttribute('href')).toBe('/try');
    await user.click(secondary);
    expect(track).toHaveBeenCalledWith('landing_cta_clicked', { cta: 'print_analysis' });
    expect(track).not.toHaveBeenCalledWith('landing_cta_clicked', { cta: 'market_chat' });
  });
});
