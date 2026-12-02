import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RecapSection, { isRecapWindow } from '@/components/dashboard/RecapSection';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { setOwnReferral } from '@/lib/referral';
import { buildRecapCard, buildRecapShareText, type RecapShareData } from '@/lib/share-card';
import type { MonthlyRecap } from '@/lib/api';

vi.mock('@clerk/clerk-react', () => ({ useAuth: () => ({ getToken: vi.fn().mockResolvedValue('tok'), isSignedIn: true }) }));
const track = vi.fn();
vi.mock('@/lib/analytics', () => ({ track: (...a: unknown[]) => track(...a) }));

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) });

const counts: MonthlyRecap = {
  month: '2026-11', analyses: 12, setupsFollowed: 3, closed: 4, wins: 3, winRate: null, minClosedForRate: 5,
  topSymbol: { symbol: 'BTCUSDT', analyses: 7 }, bestTrade: { symbol: 'XAUUSD', r: 2.5 },
};
const withRate: MonthlyRecap = { ...counts, closed: 8, wins: 5, winRate: 5 / 8 };

function renderSection(now: Date) {
  window.localStorage.setItem('tickrify-language', 'en');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LanguageProvider>
          <RecapSection now={now} />
        </LanguageProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('RecapSection', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    track.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    setOwnReferral(null);
  });

  it('so nos 7 primeiros dias do mes (UTC)', () => {
    expect(isRecapWindow(new Date('2026-12-01T00:00:00Z'))).toBe(true);
    expect(isRecapWindow(new Date('2026-12-07T23:59:00Z'))).toBe(true);
    expect(isRecapWindow(new Date('2026-12-08T00:00:00Z'))).toBe(false);
  });

  it('depois do dia 7 nem consulta o servidor', async () => {
    fetchMock.mockResolvedValue(json({ recap: counts }));
    renderSection(new Date('2026-12-12T12:00:00Z'));
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('recap')).toBeNull();
  });

  it('abaixo de 5 fechadas: contagens sem taxa', async () => {
    fetchMock.mockResolvedValue(json({ recap: counts }));
    renderSection(new Date('2026-12-02T12:00:00Z'));
    expect((await screen.findByTestId('recap')).textContent).toContain('Your November on Tickrify');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/trades/recap');
    expect(screen.getByTestId('recap-analyses').textContent).toContain('12');
    expect(screen.queryByTestId('recap-rate')).toBeNull();
    expect(screen.getByTestId('recap-rate-hidden').textContent).toContain('5 or more');
    expect(screen.getByTestId('recap-best').textContent).toContain('+2.50R');
    await waitFor(() => expect(track).toHaveBeenCalledWith('recap_viewed', { month: '2026-11', analyses: 12, closed: 4, rate: false }));
  });

  it('com 5 ou mais fechadas mostra a taxa', async () => {
    fetchMock.mockResolvedValue(json({ recap: withRate }));
    renderSection(new Date('2026-12-07T12:00:00Z'));
    expect((await screen.findByTestId('recap-rate')).textContent).toContain('63%');
    expect(screen.queryByTestId('recap-rate-hidden')).toBeNull();
  });

  it('mes sem analise: nada aparece', async () => {
    fetchMock.mockResolvedValue(json({ recap: null }));
    renderSection(new Date('2026-12-02T12:00:00Z'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId('recap')).toBeNull();
  });
});

describe('buildRecapCard', () => {
  const data: RecapShareData = {
    month: '2026-11', analyses: 12, setupsFollowed: 3, closed: 8, wins: 5, winRate: 5 / 8,
    topSymbol: 'BTCUSDT', bestTrade: { symbol: 'XAUUSD', r: 2.5 },
  };

  it('rodape com o link de indicacao da pessoa, tambem no texto do post', () => {
    const model = buildRecapCard(data, 'ana2026');
    expect(model.footerUrl).toBe('tickrify.com/?ref=ANA2026');
    expect(buildRecapShareText(data, 'ana2026')).toContain('https://tickrify.com/?ref=ANA2026&utm_source=x');
    expect(buildRecapCard(data, null).footerUrl).toBe('tickrify.com');
  });

  it('sem dinheiro, sem travessao, sem emoji; taxa so quando o servidor manda', () => {
    const model = buildRecapCard(data, 'ana2026');
    const text = JSON.stringify(model) + buildRecapShareText(data, 'ana2026');
    expect(text).not.toMatch(/[$€£¥]|[—–]|\p{Extended_Pictographic}/u);
    expect(model.date).toBe('NOVEMBER 2026');
    expect(model.hero).toBe('12 ANALYSES');
    expect(model.status).toBe('Target first: 5 of 8 closed (63%)');
    expect(model.secondary).toBe('Best trade: +2.50R on XAUUSD');
    const noRate = buildRecapCard({ ...data, closed: 4, wins: 3, winRate: null }, null);
    expect(noRate.status).toBe('4 closed trades marked');
    expect(JSON.stringify(noRate)).not.toContain('%');
  });
});
