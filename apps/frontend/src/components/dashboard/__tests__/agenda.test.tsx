import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AgendaPage, { AgendaStrip } from '@/components/dashboard/AgendaPage';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { getTranslations } from '@/lib/i18n';
import { deviceOffsetLabel, formatCountdown, formatEventWhen, nextStrongEvent, strongEventBefore, type AgendaEvent, type AgendaWeek } from '@/lib/agenda';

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
  family: { id: 'cpi', kind: 'numeric', bank: null },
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

  it('cenarios em 3 linhas com seta, "What it is", aviso de risco e evento de abrir sem preco', () => {
    state = { data: week([ev()]) };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    expect(track).toHaveBeenCalledWith('agenda_viewed', { source: 'nav' });
    expect(screen.getByTestId('agenda-countdown').textContent).toBe('in 1h 30m');
    expect(screen.queryByText('Scenarios and risk')).toBeNull();
    fireEvent.click(screen.getByTestId('agenda-card'));
    const open = screen.getByTestId('agenda-open');
    expect(open.textContent).toMatch(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} · \d{1,2}:\d{2} [AP]M · /);
    expect(open.textContent).toContain('· USD · High impact: CPI m/m');
    expect(screen.getByTestId('agenda-numbers').textContent).toBe('Forecast 0.3% · Previous 0.2%');
    expect(screen.getByTestId('agenda-what').textContent).toContain('Consumer inflation; a higher number tends to support the dollar');
    const lines = [...screen.getByTestId('agenda-scenarios').querySelectorAll('li')].map((li) => li.textContent);
    expect(lines).toEqual([
      'Below forecast → USD tends to weaken → XAUUSD ↑, EURUSD ↑, USDJPY ↓',
      'In line → the first move tends to fade quickly',
      'Above forecast → USD tends to strengthen → XAUUSD ↓, EURUSD ↓, USDJPY ↑',
    ]);
    expect(open.textContent).toContain('Avoid opening a position from 2 minutes before to 5 minutes after');
    expect(open.textContent).not.toMatch(/will (fall|rise|drop)/i);
    expect(track).toHaveBeenCalledWith('agenda_event_expanded', { currency: 'USD', impact: 'High', family: 'cpi' });
    expect(JSON.stringify(track.mock.calls)).not.toMatch(/0\.3|0\.2/);
  });

  it('no maximo 3 ativos por linha, os da pessoa primeiro, e "+N"', () => {
    const assets = ['EURUSD', 'GBPUSD', 'AUDUSD', 'XAUUSD'].map((symbol) => ({ symbol, tendency: 'down' as const }));
    const up = assets.map((a) => ({ ...a, tendency: 'up' as const }));
    state = { data: week([ev({ scenarios: { above: { currency: 'strengthen', assets }, below: { currency: 'weaken', assets: up } } })]) };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    fireEvent.click(screen.getByTestId('agenda-card'));
    const lines = [...screen.getByTestId('agenda-scenarios').querySelectorAll('li')].map((li) => li.textContent);
    expect(lines[2]).toBe('Above forecast → USD tends to strengthen → XAUUSD ↓, EURUSD ↓, GBPUSD ↓ +1');
  });

  it('cartao abre e fecha com clique e com teclado (Enter e espaco)', () => {
    state = { data: week([ev()]) };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    const cardEl = screen.getByTestId('agenda-card');
    expect(cardEl.getAttribute('role')).toBe('button');
    expect(cardEl.getAttribute('tabindex')).toBe('0');
    fireEvent.click(cardEl);
    expect(cardEl.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(cardEl);
    expect(screen.queryByTestId('agenda-open')).toBeNull();
    fireEvent.keyDown(cardEl, { key: 'Enter' });
    expect(screen.getByTestId('agenda-open')).toBeTruthy();
    fireEvent.keyDown(cardEl, { key: ' ' });
    expect(screen.queryByTestId('agenda-open')).toBeNull();
    expect(track).toHaveBeenCalledTimes(3);
  });

  it('decisao do SNB: frase do banco e linha "em linha" da decisao', () => {
    state = {
      data: week([ev({
        id: 'snb', currency: 'CHF', title: 'SNB Policy Rate', forecast: '0.25%', previous: '0.50%', affectedSymbols: ['USDCHF'],
        family: { id: 'rate_decision', kind: 'numeric', bank: 'snb' },
        scenarios: { above: { currency: 'strengthen', assets: [{ symbol: 'USDCHF', tendency: 'down' }] }, below: { currency: 'weaken', assets: [{ symbol: 'USDCHF', tendency: 'up' }] } },
      })], { myAssets: [] }),
    };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    fireEvent.click(screen.getByTestId('agenda-card'));
    expect(screen.getByTestId('agenda-what').textContent).toContain('The Swiss National Bank sets its policy rate; a surprise moves the franc fast.');
    const lines = [...screen.getByTestId('agenda-scenarios').querySelectorAll('li')].map((li) => li.textContent);
    expect(lines).toEqual([
      'Below forecast → CHF tends to weaken → USDCHF ↑',
      'In line → the effect usually comes from the speech after the decision',
      'Above forecast → CHF tends to strengthen → USDCHF ↓',
    ]);
  });

  it('evento sem familia abre sem cenario, com a frase generica e o aviso de risco', () => {
    state = { data: week([ev({ id: 'x', title: 'Bank Holiday', family: null, scenarios: null, forecast: null, previous: null })]) };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    fireEvent.click(screen.getByTestId('agenda-card'));
    expect(screen.getByTestId('agenda-what').textContent).toContain('A scheduled release for USD; volatility can rise around it.');
    expect(screen.queryByTestId('agenda-scenarios')).toBeNull();
    expect(screen.queryByTestId('agenda-numbers')).toBeNull();
    expect(screen.getByTestId('agenda-open').textContent).toContain('Avoid opening a position');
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

describe('Agenda: dia, data e hora no fuso do aparelho', () => {
  const originalTz = process.env.TZ;
  afterEach(() => { process.env.TZ = originalTz; });
  // 12/12/2026 08:30 UTC (sabado).
  const at = { eventAt: '2026-12-12T08:30:00.000Z', allDay: false };

  it.each([
    ['America/Sao_Paulo', 'Sat, Dec 12 · 5:30 AM', 'GMT-3'],
    ['Asia/Jerusalem', 'Sat, Dec 12 · 10:30 AM', 'GMT+2'],
    ['Europe/Rome', 'Sat, Dec 12 · 9:30 AM', 'GMT+1'],
  ])('%s', (tz, when, offset) => {
    process.env.TZ = tz;
    expect(formatEventWhen(at, 'en-US', 'All day')).toBe(when);
    expect(deviceOffsetLabel(Date.parse(at.eventAt))).toBe(offset);
  });

  it('formato de cada idioma: 24h fora do ingles, e dia todo', () => {
    process.env.TZ = 'America/Sao_Paulo';
    expect(formatEventWhen(at, 'pt-BR', 'Dia todo')).toMatch(/^sáb\.?, 12 de dez\.? · 0?5:30$/);
    expect(formatEventWhen(at, 'de-DE', 'Ganztägig')).toMatch(/ · 0?5:30$/);
    expect(formatEventWhen(at, 'ja-JP', '終日')).toMatch(/12月12日.*[^\d]0?5:30$/);
    expect(formatEventWhen({ ...at, allDay: true }, 'en-US', 'All day')).toBe('Sat, Dec 12 · All day');
  });

  it('cartao mostra data e hora, grupo com a data e a linha do fuso', () => {
    state = { data: week([ev()]) };
    show(<AgendaPage onStartAnalysis={() => {}} />);
    expect(screen.getAllByTestId('agenda-when')[0].textContent).toMatch(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} · \d{1,2}:\d{2} [AP]M$/);
    expect(screen.getByTestId('agenda-timezone').textContent).toMatch(/^Times in your time zone \(GMT/);
    expect(screen.getAllByRole('heading', { level: 2 })[0].textContent).toMatch(/^(Today|Tomorrow) · [A-Z][a-z]{2} \d{1,2}$/);
  });
});

describe('textos da Agenda nos 6 idiomas', () => {
  it('frase "What it is" de toda familia, os 8 bancos e as 8 moedas, sem travessao e sem direcao certa', () => {
    const families = ['rate_decision', 'press_conference', 'minutes', 'policy_statement', 'cb_speech', 'core_cpi', 'cpi', 'pce', 'ppi', 'nfp', 'jobless_claims', 'unemployment', 'employment', 'gdp', 'retail_sales', 'pmi', 'generic'];
    for (const language of ['pt', 'en', 'es', 'fr', 'de', 'ja'] as const) {
      const g = getTranslations(language).agenda;
      const texts: string[] = [g.timeZoneNote, g.whatIt, g.below, g.above, g.inLine, g.tendStrong, g.tendWeak, g.inlineRate, g.inlineOther];
      for (const f of families) texts.push((g.whatIs as Record<string, string>)[f]);
      for (const b of ['fed', 'ecb', 'boe', 'boj', 'snb', 'rba', 'rbnz', 'boc'] as const) texts.push(g.banks[b].subj, g.banks[b].of);
      for (const c of ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD']) texts.push((g.money as Record<string, string>)[c]);
      for (const text of texts) {
        expect(text).toBeTruthy();
        expect(text).not.toMatch(/[—–]/);
      }
      expect(g.tendStrong).toContain('{currency}');
      expect(g.whatIs.generic).toContain('{currency}');
    }
    expect(Object.values(getTranslations('en').agenda.whatIs).join(' ')).not.toMatch(/\bwill\b/i);
  });
});
