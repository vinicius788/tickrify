import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AgendaPage, { AgendaStrip } from '@/components/dashboard/AgendaPage';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { getTranslations } from '@/lib/i18n';
import { deviceOffsetLabel, formatCountdown, formatEventWhen, livePollMs, nextStrongEvent, strongEventBefore, type AgendaEvent, type AgendaLive, type AgendaWeek } from '@/lib/agenda';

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
  useAgendaLive: () => ({ data: live }),
}));
let live: AgendaLive | undefined;

const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
/**
 * Relogio fixo ao meio-dia local (16/12/2026, quarta): evento de horas atras cai
 * no mesmo dia em qualquer hora em que a suite rode. So o Date e falso; os
 * intervalos seguem reais.
 */
const fixClockAtNoon = () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 16, 12, 0, 0));
};
const ev = (over: Partial<AgendaEvent> = {}): AgendaEvent => ({
  id: 'USD|CPI m/m|x', currency: 'USD', title: 'CPI m/m', impact: 'High', eventAt: inMin(90), allDay: false,
  forecast: '0.3%', previous: '0.2%', minutesUntil: 90, affectedSymbols: ['XAUUSD', 'EURUSD', 'USDJPY', 'GBPUSD', 'BTCUSDT', 'NAS100'],
  family: { id: 'cpi', kind: 'numeric', bank: null },
  scenarios: {
    above: { currency: 'strengthen', assets: [{ symbol: 'XAUUSD', tendency: 'down' }, { symbol: 'EURUSD', tendency: 'down' }, { symbol: 'USDJPY', tendency: 'up' }] },
    below: { currency: 'weaken', assets: [{ symbol: 'XAUUSD', tendency: 'up' }, { symbol: 'EURUSD', tendency: 'up' }, { symbol: 'USDJPY', tendency: 'down' }] },
  },
  reaction: null, history: [], monitorSymbols: [], monitor: [], ...over,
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
  vi.useRealTimers();
  state = {};
  live = undefined;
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
    // Sem relogio fixo, de 00:00 a ~02:00 o evento de 2h atras caia em ontem (dias anteriores recolhidos).
    fixClockAtNoon();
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

describe('Agenda: monitor de noticia', () => {
  const monitored = (minutes: number, monitor: AgendaEvent['monitor']) =>
    ev({ eventAt: inMin(minutes), minutesUntil: minutes, monitorSymbols: ['BTCUSDT', 'NAS100'], monitor });

  it('em monitoramento: selo pulsando, contagem, BUY/SELL com Tendencia/Confirmado e o nivel', () => {
    state = { data: week([monitored(-8, [
      { symbol: 'BTCUSDT', status: 'confirmed_sell', level: 94210.5, openPrice: 95000, confirmedAt: inMin(-1), leaning: 'sell', result1h: null, result1hAt: null },
      { symbol: 'NAS100', status: 'leaning_buy', level: 21500.25, openPrice: 21400, confirmedAt: null, leaning: 'buy', result1h: null, result1hAt: null },
    ])], { myAssets: [] }) };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    expect(screen.getByTestId('agenda-monitoring').textContent).toBe('Monitoring');
    expect(screen.getByTestId('agenda-monitor-countdown').textContent).toMatch(/^ends in 2[12]:\d\d$/);
    const items = screen.getAllByTestId('agenda-monitor-item');
    expect(items.map((i) => i.getAttribute('data-status'))).toEqual(['confirmed_sell', 'leaning_buy']);
    expect(items[0].textContent).toContain('SELL');
    expect(items[0].textContent).toContain('Confirmed');
    expect(items[0].textContent).toContain('Confirmed below 94,210.5');
    expect(items[1].textContent).toContain('BUY');
    expect(items[1].textContent).toContain('Leaning');
    expect(items[1].textContent).toContain('Confirms above 21,500.25');
    expect(screen.getByText('Direction of the price reaction, not a forecast. News can cause a false spike.')).toBeTruthy();
  });

  it('antes do horario: contagem para comecar e "esperando a 1a vela"', () => {
    state = { data: week([monitored(6, [])], { myAssets: [] }) };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    expect(screen.getByTestId('agenda-monitor-countdown').textContent).toMatch(/^starts in [56]:\d\d$/);
    expect(screen.getAllByTestId('agenda-monitor-item')[0].textContent).toContain('Waiting for the first 5-min candle');
  });

  it('Sem direcao, Invalidado e Encerrado; leaning depois de T+30 vira Encerrado', () => {
    state = { data: week([
      monitored(-12, [
        { symbol: 'BTCUSDT', status: 'no_direction', level: null, openPrice: 1, confirmedAt: null, leaning: null, result1h: null, result1hAt: null },
        { symbol: 'NAS100', status: 'invalidated', level: 21500, openPrice: 1, confirmedAt: null, leaning: null, result1h: null, result1hAt: null },
      ]),
      ev({ id: 'USD|PPI m/m|x', title: 'PPI m/m', eventAt: inMin(-45), minutesUntil: -45, monitorSymbols: ['BTCUSDT'],
        monitor: [{ symbol: 'BTCUSDT', status: 'leaning_sell', level: 94000, openPrice: 1, confirmedAt: null, leaning: 'sell', result1h: null, result1hAt: null }] }),
    ], { myAssets: [] }) };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    const text = screen.getAllByTestId('agenda-monitor-item').map((i) => i.textContent);
    expect(text.some((t) => t?.includes('No direction'))).toBe(true);
    expect(text.some((t) => t?.includes('Invalidated'))).toBe(true);
    expect(screen.getAllByTestId('agenda-monitor-item').find((i) => i.textContent?.includes('Ended'))?.getAttribute('data-status')).toBe('expired');
    expect(screen.queryAllByTestId('agenda-monitor-side')).toHaveLength(0);
  });

  it('icone de grafico (sem texto, tooltip) abre a analise com o ativo e nao abre o cartao', () => {
    const onStart = vi.fn();
    state = { data: week([monitored(-3, [])], { myAssets: [] }) };
    show(<AgendaPage onStartAnalysis={onStart} />);
    const buttons = screen.getAllByTestId('agenda-monitor-analyze');
    expect(buttons[1].getAttribute('title')).toBe('Analyze chart');
    expect(buttons[1].textContent).toBe('');
    fireEvent.click(buttons[1]);
    expect(onStart).toHaveBeenCalledWith('NAS100');
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('agenda-open')).toBeNull();
  });

  it('estado do /live passa por cima da semana; evento sem monitor nao mostra nada', () => {
    const e = monitored(-7, []);
    state = { data: week([e, ev({ id: 'EUR|CPI|x', currency: 'EUR' })], { myAssets: [] }) };
    live = { generatedAt: new Date().toISOString(), events: [{ id: e.id, currency: 'USD', title: e.title, eventAt: e.eventAt, symbols: ['BTCUSDT'], monitor: [{ symbol: 'BTCUSDT', status: 'leaning_sell', level: 94000, openPrice: 95000, confirmedAt: null, leaning: 'sell', result1h: null, result1hAt: null }] }] };
    show(<AgendaPage onStartAnalysis={vi.fn()} />);
    expect(screen.getAllByTestId('agenda-monitor')).toHaveLength(1);
    expect(screen.getAllByTestId('agenda-monitor-item').map((i) => i.getAttribute('data-status'))).toEqual(['leaning_sell']);
  });
});

describe('Agenda: como a noticia terminou (16/12/2026)', () => {
  beforeEach(fixClockAtNoon);
  const showIn = (language: string, node: React.ReactNode) => {
    window.localStorage.setItem('tickrify-language', language);
    return render(<MemoryRouter><LanguageProvider>{node}</LanguageProvider></MemoryRouter>);
  };
  type Item = AgendaEvent['monitor'][number];
  const item = (symbol: string, over: Partial<Item>): Item => ({ symbol, status: 'expired', leaning: null, level: null, openPrice: 1, confirmedAt: null, result1h: null, result1hAt: null, ...over });
  const ended = (monitor: Item[], minutes = -95) =>
    ev({ eventAt: inMin(minutes), minutesUntil: minutes, monitorSymbols: monitor.map((i) => i.symbol), monitor });
  const states = () => screen.getAllByTestId('agenda-monitor-state').map((n) => n.textContent);
  const detail = (i: number) => screen.getAllByTestId('agenda-monitor-item')[i].querySelector('[data-testid="agenda-monitor-detail"]') as HTMLElement | null;

  it('confirmado com +1h: "SELL confirmado · +1h: +85 pts a favor" em verde; contra em vermelho', () => {
    state = { data: week([ended([
      item('NAS100', { status: 'confirmed_sell', leaning: 'sell', level: 21500, result1h: { points: 85, pct: 0.4, favorable: true } }),
      item('BTCUSDT', { status: 'confirmed_buy', leaning: 'buy', level: 94000, result1h: { points: -120.5, pct: -0.13, favorable: false } }),
    ])], { myAssets: [] }) };
    showIn('pt', <AgendaPage onStartAnalysis={vi.fn()} />);
    const items = screen.getAllByTestId('agenda-monitor-item');
    expect(items[0].querySelector('[data-testid="agenda-monitor-side"]')?.textContent).toBe('SELL');
    expect(states()[0]).toBe('confirmado · +1h: +85 pts a favor');
    expect(detail(0)?.getAttribute('data-tone')).toBe('favor');
    expect(detail(0)?.className).toContain('text-[var(--signal-buy)]');
    expect(states()[1]).toBe('confirmado · +1h: -121 pts contra');
    expect(detail(1)?.getAttribute('data-tone')).toBe('against');
    expect(detail(1)?.className).toContain('text-[var(--signal-sell)]');
  });

  it('confirmado sem +1h ainda: "resultado do +1h sai as HH:MM" com a hora do servidor (evento + 4h e folga), sem cor', () => {
    // O servidor manda evento + 245 min (settleMs da reacao): o +1h so e gravado junto com o +4h.
    const e = ended([item('NAS100', { status: 'confirmed_sell', leaning: 'sell', level: 21500, result1hAt: inMin(-40 + 245) })], -40);
    state = { data: week([e], { myAssets: [] }) };
    showIn('pt', <AgendaPage onStartAnalysis={vi.fn()} />);
    const time = new Intl.DateTimeFormat('pt', { hour: 'numeric', minute: '2-digit' }).format(new Date(Date.parse(e.eventAt) + 245 * 60_000));
    expect(states()[0]).toBe(`confirmado · resultado do +1h sai às ${time}`);
    expect(detail(0)?.getAttribute('data-tone')).toBe('pending');
    expect(detail(0)?.className).toContain('text-[var(--text-secondary)]');
  });

  it('hora do resultado ja passou e nada gravado: "resultado do +1h ainda nao saiu"', () => {
    state = { data: week([ended([item('NAS100', { status: 'confirmed_sell', leaning: 'sell', level: 21500, result1hAt: inMin(-5) })], -250)], { myAssets: [] }) };
    showIn('pt', <AgendaPage onStartAnalysis={vi.fn()} />);
    expect(states()[0]).toBe('confirmado · resultado do +1h ainda não saiu');
    expect(detail(0)?.getAttribute('data-tone')).toBe('late');
  });

  it('Encerrado diz o lado que nao confirmou, ou que faltou a 1a vela; Invalidado diz o lado que virou', () => {
    state = { data: week([ended([
      item('NAS100', { status: 'expired', leaning: 'sell', level: 21500 }),
      item('BTCUSDT', { status: 'expired', leaning: null }),
    ]), ev({ id: 'USD|PPI m/m|x', title: 'PPI m/m', eventAt: inMin(-90), minutesUntil: -90, monitorSymbols: ['NAS100', 'BTCUSDT'], monitor: [
      item('NAS100', { status: 'invalidated', leaning: 'sell', level: 21500 }),
      item('BTCUSDT', { status: 'no_direction' }),
    ] })], { myAssets: [] }) };
    showIn('pt', <AgendaPage onStartAnalysis={vi.fn()} />);
    expect(states()).toEqual(expect.arrayContaining([
      'Encerrado · venda não confirmou',
      'Encerrado · sem dados da 1ª vela',
      'Invalidado · a venda virou',
      'Sem direção',
    ]));
    expect(screen.queryAllByTestId('agenda-monitor-side')).toHaveLength(0);
  });

  it('tendencia que passou de T+30 sem linha gravada no fim usa o lado do status', () => {
    state = { data: week([ended([item('BTCUSDT', { status: 'leaning_buy', leaning: null, level: 94000 })], -45)], { myAssets: [] }) };
    showIn('pt', <AgendaPage onStartAnalysis={vi.fn()} />);
    expect(states()[0]).toBe('Encerrado · compra não confirmou');
  });

  it('ingles: os mesmos estados com o texto do idioma', () => {
    state = { data: week([ended([
      item('NAS100', { status: 'confirmed_sell', leaning: 'sell', level: 21500, result1h: { points: 85, pct: 0.4, favorable: true } }),
      item('BTCUSDT', { status: 'expired', leaning: 'buy' }),
    ])], { myAssets: [] }) };
    showIn('en', <AgendaPage onStartAnalysis={vi.fn()} />);
    expect(states()).toEqual(['confirmed · +1h: +85 pts in favor', 'Ended · buy did not confirm']);
  });

  it('celular: nome e estado na mesma linha em todo ativo; so o texto do estado quebra', () => {
    state = { data: week([ended([], 6)].map((e) => ({ ...e, monitorSymbols: ['BTCUSDT', 'NAS100'] })), { myAssets: [] }) };
    showIn('pt', <AgendaPage onStartAnalysis={vi.fn()} />);
    const lines = screen.getAllByTestId('agenda-monitor-line');
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line.className).not.toContain('flex-wrap');
      const [name, state] = [line.firstElementChild as HTMLElement, line.querySelector('[data-testid="agenda-monitor-state"]') as HTMLElement];
      expect(name.className).toContain('whitespace-nowrap');
      expect(name.className).toContain('shrink-0');
      expect(state.className).toContain('min-w-0');
      expect(state.textContent).toBe('Esperando a 1ª vela de 5 min');
    }
    // As duas linhas com a mesma estrutura: so o nome muda.
    expect(lines[0].className).toBe(lines[1].className);
    expect(lines.map((l) => l.firstElementChild?.textContent)).toEqual(['BTCUSDT', 'NAS100']);
  });

  it('textos novos nos 6 idiomas, sem travessao', () => {
    for (const lang of ['pt', 'en', 'es', 'fr', 'de', 'ja'] as const) {
      const m = getTranslations(lang).agenda.monitor;
      for (const key of ['result1hFavor', 'result1hAgainst', 'result1hAt', 'result1hLate', 'notConfirmedBuy', 'notConfirmedSell', 'flippedBuy', 'flippedSell', 'noFirstBar'] as const) {
        expect(m[key]).toBeTruthy();
        expect(m[key]).not.toMatch(/[—–]/);
      }
      expect(m.result1hFavor).toContain('{points}');
      expect(m.result1hAgainst).toContain('{points}');
      expect(m.result1hAt).toContain('{time}');
    }
  });
});

describe('Agenda: intervalo do /live', () => {
  const now = Date.parse('2026-12-16T13:30:00Z');
  const at = (m: number) => ({ eventAt: new Date(now - m * 60_000).toISOString(), monitorSymbols: ['BTCUSDT'] });
  it('5 s de T+4 a T+31, 10 s no resto de T-10 a T+31, 30 s fora', () => {
    expect(livePollMs([at(4)], now)).toBe(5_000);
    expect(livePollMs([at(31)], now)).toBe(5_000);
    expect(livePollMs([at(3)], now)).toBe(10_000);
    expect(livePollMs([at(-10)], now)).toBe(10_000);
    expect(livePollMs([at(-11)], now)).toBe(30_000);
    expect(livePollMs([at(32)], now)).toBe(30_000);
    expect(livePollMs([], now)).toBe(30_000);
    expect(livePollMs([{ ...at(10), monitorSymbols: [] }], now)).toBe(30_000);
    // Dois eventos: vale o mais rapido.
    expect(livePollMs([at(-5), at(10)], now)).toBe(5_000);
  });
});
