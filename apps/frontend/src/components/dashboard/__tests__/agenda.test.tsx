import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AgendaPage, { AgendaStrip } from '@/components/dashboard/AgendaPage';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { formatCountdown, nextStrongEvent, strongEventBefore, type AgendaEvent, type AgendaWeek } from '@/lib/agenda';

const track = vi.fn();
vi.mock('@/lib/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/analytics')>()),
  track: (...a: unknown[]) => track(...a),
}));
let state: { data?: AgendaWeek; isLoading?: boolean; isError?: boolean } = {};
const refetch = vi.fn();
vi.mock('@/lib/agenda', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agenda')>()),
  useAgendaWeek: () => ({ data: state.data, isLoading: Boolean(state.isLoading), isError: Boolean(state.isError), refetch }),
}));

const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const ev = (over: Partial<AgendaEvent> = {}): AgendaEvent => ({
  id: 'USD|CPI m/m|x', currency: 'USD', title: 'CPI m/m', impact: 'High', eventAt: inMin(90), allDay: false,
  forecast: '0.3%', previous: '0.2%', minutesUntil: 90, affectedSymbols: ['XAUUSD', 'EURUSD', 'USDJPY', 'GBPUSD', 'BTCUSDT', 'NAS100'],
  family: { id: 'cpi', kind: 'numeric' },
  scenarios: {
    above: { currency: 'strengthen', assets: [{ symbol: 'XAUUSD', tendency: 'down' }, { symbol: 'EURUSD', tendency: 'down' }, { symbol: 'USDJPY', tendency: 'up' }] },
    below: { currency: 'weaken', assets: [{ symbol: 'XAUUSD', tendency: 'up' }, { symbol: 'EURUSD', tendency: 'up' }, { symbol: 'USDJPY', tendency: 'down' }] },
  },
  reaction: null, history: [], ...over,
});
const week = (events: AgendaEvent[], over: Partial<AgendaWeek> = {}): AgendaWeek => ({
  degraded: false, generatedAt: new Date().toISOString(), myAssets: ['XAUUSD'], currencies: { XAUUSD: ['USD'] }, events, ...over,
});

const show = (node: React.ReactNode) => {
  window.localStorage.setItem('tickrify-language', 'en');
  return render(<MemoryRouter><LanguageProvider>{node}</LanguageProvider></MemoryRouter>);
};

afterEach(() => {
  cleanup();
  state = {};
  track.mockClear();
});

describe('Agenda', () => {
  it('fonte degradada: avisa que nao confirmou, nunca "sem eventos"', () => {
    state = { data: week([], { degraded: true }) };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    expect(screen.getByTestId('agenda-degraded').textContent).toContain('Could not confirm the calendar right now');
    expect(screen.queryByTestId('agenda-empty')).toBeNull();
    expect(document.body.textContent).not.toContain('No high-impact events');
  });

  it('erro de rede tambem e "nao confirmado"', () => {
    state = { isError: true };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    expect(screen.getByTestId('agenda-degraded')).toBeTruthy();
  });

  it('vazio verdadeiro com o filtro dos meus ativos', () => {
    state = { data: week([ev({ currency: 'JPY', id: 'JPY|x' })]) };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    expect(screen.getByTestId('agenda-empty').textContent).toContain('No high-impact events for your assets this week');
    fireEvent.click(screen.getByTestId('agenda-all'));
    expect(screen.getAllByTestId('agenda-event')).toHaveLength(1);
    expect(track).toHaveBeenCalledWith('agenda_filter_changed', { filter: 'mine', value: false });
  });

  it('cenarios condicionais, aviso de risco e evento de abrir sem preco', () => {
    state = { data: week([ev()]) };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    expect(track).toHaveBeenCalledWith('agenda_viewed', { source: 'nav' });
    expect(screen.getByTestId('agenda-countdown').textContent).toBe('in 1h 30m');
    fireEvent.click(screen.getByTestId('agenda-expand'));
    const text = screen.getByTestId('agenda-scenarios').textContent ?? '';
    expect(text).toContain('Above the forecast, the USD tends to strengthen');
    expect(text).toContain('Tend to fall: XAUUSD, EURUSD');
    expect(text).toContain('Tend to rise: USDJPY');
    expect(text).toContain('Avoid opening a position from 2 minutes before to 5 minutes after');
    expect(text).not.toMatch(/will (fall|rise|drop)/i);
    expect(track).toHaveBeenCalledWith('agenda_event_expanded', { currency: 'USD', impact: 'High', family: 'cpi' });
  });

  it('impacto medio so com o filtro "alto e medio"', () => {
    state = { data: week([ev({ impact: 'Medium' })]) };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    expect(screen.queryAllByTestId('agenda-event')).toHaveLength(0);
    fireEvent.click(screen.getByTestId('agenda-impact-all'));
    expect(screen.getAllByTestId('agenda-event')).toHaveLength(1);
  });

  it('evento passado mostra o que aconteceu; historico so quando o servidor manda', () => {
    state = {
      data: week([
        ev({ id: 'past', eventAt: inMin(-120), minutesUntil: -120, reaction: { status: 'measured', items: [{ symbol: 'BTCUSDT', move5m: 10, move1h: -420, move4h: 30, pct1h: -0.42 }] } }),
        ev({ id: 'next', history: [{ symbol: 'BTCUSDT', n: 4, avgAbs1h: 310, maxAbs1h: 800 }] }),
      ]),
    };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    expect(screen.getAllByTestId('agenda-happened')[0].textContent).toContain('BTCUSDT: -420 pts in the first hour');
    expect(screen.getByTestId('agenda-history').textContent).toContain('The last 4 times, BTCUSDT moved 310 pts on average');
  });
});

describe('Agenda: faixa do inicio e selo do Vigiando', () => {
  it('faixa com o proximo evento forte dos meus ativos', () => {
    state = { data: week([ev()]) };
    show(<AgendaStrip base="/dashboard" />);
    const strip = screen.getByTestId('agenda-strip');
    expect(strip.textContent).toContain('Next strong event: USD CPI m/m');
    expect(strip.getAttribute('href')).toBe('/dashboard/agenda?from=home');
  });

  it('sem evento forte em 24h (ou fonte degradada): nada', () => {
    state = { data: week([ev({ eventAt: inMin(30 * 60) })]) };
    show(<AgendaStrip base="/dashboard" />);
    expect(screen.queryByTestId('agenda-strip')).toBeNull();
    expect(nextStrongEvent(week([ev()], { degraded: true }), Date.now())).toBeNull();
  });

  it('selo so com evento High antes do fim da validade', () => {
    const w = week([ev()], { currencies: { XAUUSD: ['USD'], EURGBP: ['EUR', 'GBP'] } });
    const now = Date.now();
    expect(strongEventBefore(w, 'XAUUSD', now + 2 * 3_600_000, now)?.title).toBe('CPI m/m');
    expect(strongEventBefore(w, 'XAUUSD', now + 30 * 60_000, now)).toBeNull();
    expect(strongEventBefore(w, 'EURGBP', now + 2 * 3_600_000, now)).toBeNull();
    expect(formatCountdown(40, { hm: '{h}h {m}m', min: '{m} min' })).toBe('40 min');
  });
});
