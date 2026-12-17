import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AnalysisCounter from '@/components/dashboard/AnalysisCounter';
import Paywall from '@/components/dashboard/Paywall';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import type { FreePlanUsage, TrialUsage } from '@/lib/api';
import { track } from '@/lib/analytics';

vi.mock('@/lib/analytics', () => ({ track: vi.fn() }));
vi.mock('@clerk/clerk-react', () => ({ useAuth: () => ({ getToken: async () => null }) }));
vi.mock('@/hooks/useTicks', () => ({ useTicks: () => ({ balance: 0 }) }));
vi.mock('@/hooks/useFoundingOffer', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/hooks/useFoundingOffer')>();
  return {
    ...mod,
    useLocalPrices: (language: Parameters<typeof mod.localPricesFrom>[1]) => mod.localPricesFrom(null, language),
    // Sem oferta de Natal no ar: o paywall fica sem o card dela.
    useFounderOffer: () => null,
  };
});
vi.mock('@/lib/ratings', () => ({ useTestimonials: () => [] }));
vi.mock('@/components/dashboard/UpgradeVideo', () => ({ default: () => null }));

let trial: TrialUsage | null = null;
let freePlan: FreePlanUsage | null = null;
vi.mock('@/hooks/useAnalysisLimit', async (importOriginal) => ({
  freePlanNoticeText: (await importOriginal<typeof import('@/hooks/useAnalysisLimit')>()).freePlanNoticeText,
  useAnalysisLimit: () => ({
    isUnlimited: false,
    plan: 'free',
    total: trial?.limitToday ?? 3,
    used: trial?.usedToday ?? 0,
    remaining: trial?.remainingToday ?? 3,
    totalUsed: 0,
    totalLimit: 7,
    trial,
    freePlan,
    isLoading: false,
  }),
}));

const day = (over: Partial<TrialUsage>): TrialUsage => ({
  dayIndex: 1,
  daysTotal: 3,
  usedToday: 0,
  limitToday: 3,
  remainingToday: 3,
  daysUsed: 0,
  status: 'active',
  paywall: null,
  windowEndsAt: '2026-10-27T12:00:00.000Z',
  ...over,
});

const renderCounter = () =>
  render(
    <MemoryRouter>
      <LanguageProvider>
        <AnalysisCounter />
      </LanguageProvider>
    </MemoryRouter>,
  );

describe('trial de 3 dias no painel', () => {
  afterEach(cleanup);

  it('dia 1: 3 analises; dia 2: 2', () => {
    trial = day({});
    renderCounter();
    expect(screen.getByText('Day 1 of 3')).toBeTruthy();
    expect(screen.getByText('3 of 3 analyses left today')).toBeTruthy();
    cleanup();
    trial = day({ dayIndex: 2, limitToday: 2, usedToday: 1, remainingToday: 1, daysUsed: 1 });
    renderCounter();
    expect(screen.getByText('Day 2 of 3')).toBeTruthy();
    expect(screen.getByText('1 of 2 analyses left today')).toBeTruthy();
  });

  it('cota do dia esgotada: volte amanha ou assine', () => {
    trial = day({ usedToday: 3, remainingToday: 0, paywall: 'daily_limit' });
    renderCounter();
    expect(screen.getByText("Today's free analyses are used up. Your trial continues on your next day of use, within 7 days of starting, or subscribe to keep analyzing now.")).toBeTruthy();
  });

  it('trial encerrado: modo leitura', () => {
    trial = day({ status: 'ended', dayIndex: 3, limitToday: 0, remainingToday: 0, paywall: 'day3_quota', daysUsed: 3 });
    renderCounter();
    expect(screen.getByText('Your free trial has ended. Your analyses stay open to read.')).toBeTruthy();
  });

  it('mostra janela e a proxima cota no fuso da conta', () => {
    trial = day({ usedToday: 3, remainingToday: 0, paywall: 'daily_limit', timezone: 'America/Sao_Paulo', nextAvailableAt: '2026-10-21T03:00:00Z' });
    renderCounter();
    expect(screen.getByText(/Next analyses:.*Oct 21, 2026.*12:00 AM.*America\/Sao_Paulo/)).toBeTruthy();
    expect(screen.getByText(/Trial window ends:.*America\/Sao_Paulo/)).toBeTruthy();
    expect(screen.getByText(/WAIT counts/)).toBeTruthy();
  });

  it('nao promete voltar amanha se nao ha proxima cota dentro da janela', () => {
    trial = day({ usedToday: 3, remainingToday: 0, paywall: 'daily_limit', nextAvailableAt: null });
    renderCounter();
    expect(screen.getByText('The trial window ends before another daily allowance becomes available.')).toBeTruthy();
    expect(screen.queryByText(/Come back tomorrow/)).toBeNull();
  });

  it('paywall: tres cartoes na ordem semanal, mensal, anual; mensal com Recommended e o botao principal', () => {
    render(
      <MemoryRouter>
        <LanguageProvider>
          <Paywall surface="new_analysis" variant="daily_limit" onCheckout={vi.fn()} plansHref="/dashboard/plans" />
        </LanguageProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText("You have used today's analyses")).toBeTruthy();
    expect(screen.getByText("Today's free analyses are used up. Your trial continues on your next day of use, within 7 days of starting, or subscribe to keep analyzing now.")).toBeTruthy();
    const cards = [...document.querySelectorAll('[data-plan]')];
    expect(cards.map((card) => card.getAttribute('data-plan'))).toEqual(['free', 'weekly', 'monthly', 'yearly']);
    const [free, weekly, monthly, yearly] = cards as HTMLElement[];
    expect(within(free).queryByText(/Recommended|Best value/)).toBeNull();
    // "Start free" no Paywall: sem login, cadastro e volta no Market chat.
    expect(within(free).getByRole('link', { name: 'Start free' }).getAttribute('href')).toBe('/sign-up?redirect_url=%2Fdashboard%2Fmarket');
    expect(screen.getByTestId('plan-compare')).toBeTruthy();
    expect(within(monthly).getByText('Recommended')).toBeTruthy();
    expect(within(yearly).getByText('Best value')).toBeTruthy();
    expect(within(weekly).queryByText(/Recommended|Best value|Most popular/)).toBeNull();
    // Botao principal = o preenchido (panel-fg), so no mensal.
    expect(within(monthly).getByRole('button', { name: 'Get monthly' }).className).toContain('bg-[var(--panel-fg)]');
    expect(within(weekly).getByRole('button', { name: 'Start weekly' }).className).not.toContain('bg-[var(--panel-fg)]');
    expect(within(yearly).getByRole('button', { name: 'Get yearly' }).className).not.toContain('bg-[var(--panel-fg)]');
    expect(document.body.textContent).not.toMatch(/most popular/i);
    expect(document.querySelector('s')).toBeNull();
  });

  it('paywall: preco por dia, Ticks e economia saem dos precos do codigo', () => {
    render(
      <MemoryRouter>
        <LanguageProvider>
          <Paywall surface="new_analysis" onCheckout={vi.fn()} plansHref="/dashboard/plans" />
        </LanguageProvider>
      </MemoryRouter>,
    );
    const [, weekly, monthly, yearly] = [...document.querySelectorAll('[data-plan]')] as HTMLElement[];
    // 7,99 / 7 = 1,141; 29 / (365/12) = 0,953; 290 / 365 = 0,795.
    expect(within(weekly).getByText('$1.14/day')).toBeTruthy();
    expect(within(monthly).getByText('$0.95/day')).toBeTruthy();
    expect(within(yearly).getByText('$0.79/day')).toBeTruthy();
    // 1 - 29 / (4 x 7,99) = 9,3%; 1 - 290 / (12 x 29) = 16,7% (sempre para baixo).
    expect(within(monthly).getByText('Save 9% vs 4 weekly payments')).toBeTruthy();
    expect(within(yearly).getByText('Save 16% vs paying monthly')).toBeTruthy();
    expect(within(weekly).getByText('25 Ticks every week')).toBeTruthy();
    expect(within(weekly).getByText('25 Market chat questions or 25 quick chart analyses')).toBeTruthy();
    expect(within(monthly).getByText('200 Ticks every month')).toBeTruthy();
    expect(within(monthly).getByText('200 Market chat questions or 200 quick chart analyses')).toBeTruthy();
    expect(screen.getByText(/^What is a Tick\?/)).toBeTruthy();
    expect(screen.getByText('Cancel anytime · Secure payment by Stripe')).toBeTruthy();
  });

  it('paywall: clique no cartao manda o ciclo ao checkout e o evento pricing_plan_clicked com plan e source', async () => {
    const onCheckout = vi.fn();
    vi.mocked(track).mockClear();
    render(
      <MemoryRouter>
        <LanguageProvider>
          <Paywall surface="journal" onCheckout={onCheckout} plansHref="/dashboard/plans" />
        </LanguageProvider>
      </MemoryRouter>,
    );
    screen.getByRole('button', { name: 'Get monthly' }).click();
    screen.getByRole('button', { name: 'Get yearly' }).click();
    screen.getByRole('button', { name: 'Start weekly' }).click();
    expect(onCheckout.mock.calls.map(([cycle]) => cycle)).toEqual(['monthly', 'yearly', 'weekly']);
    expect(track).toHaveBeenCalledWith('pricing_plan_clicked', { plan: 'monthly', source: 'paywall', surface: 'journal' });
    expect(track).toHaveBeenCalledWith('pricing_plan_clicked', { plan: 'annual', source: 'paywall', surface: 'journal' });
    expect(track).toHaveBeenCalledWith('pricing_plan_clicked', { plan: 'weekly', source: 'paywall', surface: 'journal' });
  });

  it('paywall sem oferta de lancamento: nenhum preco riscado nem 1o mes (EARLY35 saiu em 23/11/2026)', () => {
    render(
      <MemoryRouter>
        <LanguageProvider>
          <Paywall surface="new_analysis" onCheckout={vi.fn()} plansHref="/dashboard/plans" />
        </LanguageProvider>
      </MemoryRouter>,
    );
    expect(document.querySelector('s')).toBeNull();
    expect(document.body.textContent).not.toMatch(/EARLY\d|35\s?%/);
    expect(screen.getByRole('button', { name: 'Get monthly' })).toBeTruthy();
  });
});

describe('contador da barra lateral no plano Free', () => {
  afterEach(() => {
    cleanup();
    trial = null;
    freePlan = null;
  });

  it('mostra a analise da semana (livre ou em quantos dias libera), nunca "0/3" nem "trial encerrado"', () => {
    trial = day({ status: 'ended', paywall: 'expired', remainingToday: 0 });
    freePlan = { available: false, nextAnalysisAt: new Date(Date.now() + 2 * 86_400_000 - 60_000).toISOString(), everyDays: 7 };
    renderCounter();
    expect(screen.getByTestId('counter-free-plan').textContent).toBe('1 free analysis per week. The next one unlocks in 2 days.');
    expect(screen.queryByText(/\/3/)).toBeNull();
    cleanup();
    freePlan = { available: true, nextAnalysisAt: null, everyDays: 7 };
    renderCounter();
    expect(screen.getByTestId('counter-free-plan').textContent).toBe("1 free analysis per week. This week's is ready to use.");
  });
});
