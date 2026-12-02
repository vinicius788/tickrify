import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MirrorSection from '@/components/dashboard/MirrorSection';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import type { TradeMirror } from '@/lib/api';

vi.mock('@clerk/clerk-react', () => ({ useAuth: () => ({ getToken: vi.fn().mockResolvedValue('tok'), isSignedIn: true }) }));
const track = vi.fn();
vi.mock('@/lib/analytics', () => ({ track: (...a: unknown[]) => track(...a) }));

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) });

const empty: TradeMirror = { closed: 2, minSample: 5, bestContext: null, contextMissing: 3, costlyHabit: null, habitMissing: 8 };
const full: TradeMirror = {
  closed: 14,
  minSample: 5,
  bestContext: { symbol: 'BTCUSDT', timeframe: '1h', hourBandUtc: 12, trades: 6, wins: 5, winRate: 5 / 6 },
  contextMissing: 0,
  costlyHabit: { habit: 'watch_entry', trades: 5, wins: 1, winRate: 0.2, othersWinRate: 0.75 },
  habitMissing: 0,
};

function renderSection() {
  window.localStorage.setItem('tickrify-language', 'en');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LanguageProvider>
          <MirrorSection base="/dashboard" />
        </LanguageProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('MirrorSection', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    track.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('estado vazio: diz quantas operacoes faltam e leva ao Diario', async () => {
    fetchMock.mockResolvedValue(json(empty));
    renderSection();
    expect((await screen.findByTestId('mirror-context-empty')).textContent).toContain('Mark the outcome of 3 more trades');
    expect(screen.getByTestId('mirror-habit-empty').textContent).toContain('Mark the outcome of 8 more trades');
    expect(screen.getByTestId('mirror-context').getAttribute('href')).toBe('/dashboard/journal');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/trades/mirror');
    await waitFor(() => expect(track).toHaveBeenCalledWith('mirror_viewed', { cards: [], closed: 2 }));
  });

  it('cheio: mostra contexto, faixa UTC e habito com os numeros do servidor', async () => {
    fetchMock.mockResolvedValue(json(full));
    renderSection();
    const context = await screen.findByTestId('mirror-context');
    expect(context.textContent).toContain('BTCUSDT 1h');
    expect(context.textContent).toContain('12:00 to 18:00 UTC');
    expect(context.textContent).toContain('5 of 6 trades hit target (83%)');
    const habit = screen.getByTestId('mirror-habit');
    expect(habit.textContent).toContain('Entering on a Watch, when the analysis said wait');
    expect(habit.textContent).toContain('1 of 5 trades hit target (20%)');
    expect(habit.textContent).toContain('Your other trades: 75%');
    await waitFor(() => expect(track).toHaveBeenCalledWith('mirror_viewed', { cards: ['context', 'habit'], closed: 14 }));
    await userEvent.click(habit);
    expect(track).toHaveBeenCalledWith('mirror_card_clicked', { card: 'habit' });
  });

  it('amostra suficiente sem habito pior: estado honesto, sem numero', async () => {
    fetchMock.mockResolvedValue(json({ ...full, costlyHabit: null }));
    renderSection();
    expect((await screen.findByTestId('mirror-habit-empty')).textContent).toContain('None of the patterns we measure');
  });

  it('conta travada ou servidor fora: o bloco nao aparece', async () => {
    fetchMock.mockResolvedValue(json({ code: 'free_quota_exhausted' }, 402));
    const { container } = renderSection();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.querySelector('section')).toBeNull();
  });
});
