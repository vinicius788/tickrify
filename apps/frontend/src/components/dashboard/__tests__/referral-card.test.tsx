import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ReferralCard from '@/components/dashboard/ReferralCard';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { setOwnReferral, type OwnReferral } from '@/lib/referral';
import { buildComposerShareText, buildReadShareText, composerView, type ComposerModel, type ReadShareData } from '@/lib/share-card';

vi.mock('@/lib/api', () => ({ buildApiUrl: (p: string) => `https://api.test${p}` }));
const track = vi.fn();
vi.mock('@/lib/analytics', () => ({ track: (...a: unknown[]) => track(...a) }));
vi.mock('@/hooks/useAffiliates', () => ({
  useAffiliateDashboard: () => ({
    query: {
      isError: false,
      data: { affiliate: { status: 'ACTIVE', joinedAt: '2026-11-23', referralCode: 'TRADERJOE', couponCode: 'TRADERJOE' }, stats: { clicks: 42, signups: 6, paidCustomers: 2, revenueCents: 5800 } },
    },
  }),
}));

const RULES = { holdDays: 14, minAnalysisDays: 5, maxRewardsPerYear: 12 };
const mine = (over: Partial<OwnReferral> = {}): OwnReferral => ({
  affiliate: false,
  code: 'ALICE234',
  stats: { subscribed: 3, waiting: 1, monthsEarned: 2, monthsHeld: 1 },
  rules: RULES,
  ...over,
});

function mount(body: OwnReferral | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => (body ? { ok: true, json: async () => body } : { ok: false, json: async () => ({}) })),
  );
  return render(
    <MemoryRouter>
      <LanguageProvider>
        <ReferralCard getToken={async () => 'tok'} className="" />
      </LanguageProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  setOwnReferral(null);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  track.mockClear();
});

describe('Indique e ganhe nas Configuracoes', () => {
  it('mostra o link, o placar e as regras lidas do servidor', async () => {
    mount(mine());
    expect(await screen.findByDisplayValue('tickrify.com/?ref=ALICE234')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText(/14/)).toBeTruthy();
    expect(screen.getByText(/1 on hold|1 guardado|1 en espera|1 en attente|1 zur|1件/)).toBeTruthy();
  });

  it('copiar leva o link com https e manda referral_link_copied', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mount(mine());
    await screen.findByDisplayValue('tickrify.com/?ref=ALICE234');
    await userEvent.click(screen.getByRole('button'));
    expect(writeText).toHaveBeenCalledWith('https://tickrify.com/?ref=ALICE234');
    expect(track).toHaveBeenCalledWith('referral_link_copied', { surface: 'settings' });
  });

  it('afiliado aprovado ve o link de afiliado, os 3 numeros e o atalho do programa, sem o indique e ganhe', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mount(mine({ affiliate: true, code: null, stats: null }));
    await waitFor(() => expect(screen.getByTestId('settings-affiliate')).toBeTruthy());
    expect(screen.getByRole('heading', { name: 'Your affiliate link' })).toBeTruthy();
    expect(screen.getByDisplayValue('tickrify.com/?ref=TRADERJOE')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    expect(screen.getByText('6')).toBeTruthy();
    expect(screen.getByText('Subscribers')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open affiliate program/ }).getAttribute('href')).toBe('/dashboard/affiliate');
    expect(screen.queryByText('Refer and earn')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith('https://tickrify.com/?ref=TRADERJOE');
    expect(track).not.toHaveBeenCalledWith('referral_link_copied', expect.anything());
  });
});

describe('cards de compartilhar com o link do usuario', () => {
  const read: ReadShareData = {
    symbol: 'BTCUSDT', timeframe: '1H', scenario: 'BULLISH', action: 'BUY', state: 'ENTER_NOW',
    read: 'Buyers held the level.', readIsEnglish: true, trendStrength: 'strong', date: new Date('2026-12-02T10:00:00Z'),
  };
  const composer = (referralCode: string | null): ComposerModel => ({
    mode: 'single',
    trades: [{ id: 'a', symbol: 'BTCUSDT', side: 'buy', verdict: 'TP1', pnlAmount: 120, pnlPercent: 1.2, createdAt: new Date('2026-12-02T10:00:00Z') }],
    headline: 'Trade closed', showHeadline: true, showCode: true, hideAmount: false, referralCode, background: 'mist', dim: 35,
  });

  const readModel = (referralCode: string | null): ComposerModel => ({ ...composer(referralCode), mode: 'read', trades: [], read });

  it('com codigo, o rodape e o texto levam ?ref', () => {
    // Leitura: o rodape do cartao fica na /accuracy; o codigo vai no bloco de baixo e no texto.
    expect(composerView(readModel('ALICE234')).footerUrl).toBe('tickrify.com/accuracy');
    expect(composerView(readModel('ALICE234')).code?.url).toBe('tickrify.com/?ref=alice234');
    expect(buildComposerShareText(readModel('ALICE234'))).toContain('https://tickrify.com/accuracy?ref=ALICE234&utm_source=x');
    expect(buildReadShareText(read, 'ALICE234')).toContain('https://tickrify.com/accuracy?ref=ALICE234&utm_source=x');
    expect(composerView(composer('ALICE234')).code?.url).toBe('tickrify.com/?ref=alice234');
    expect(buildComposerShareText(composer('ALICE234'))).toContain('https://tickrify.com/?ref=ALICE234&utm_source=x');
  });

  it('sem codigo, fica o link de antes', () => {
    expect(composerView(readModel(null)).code?.url).toBe('tickrify.com');
    expect(composerView(composer(null)).code?.url).toBe('tickrify.com');
    expect(buildReadShareText(read)).not.toContain('ref=');
  });
});
