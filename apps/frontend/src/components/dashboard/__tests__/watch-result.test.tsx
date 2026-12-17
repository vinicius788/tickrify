import { act, cleanup, render as rtlRender, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AnalysisResult from '@/components/dashboard/AnalysisResult';
import { composerView, type ReadShareData } from '@/lib/share-card';
import { formatAssetDistance, formatAssetPrice } from '@/lib/trading-ui';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import type { AIAnalysisResponse, WatchPlan, WatchSummary } from '@/lib/api';
import { openTechnicalPanel } from './technical-panel';
// No trade e Watch abrem pelo topo curto (16/12/2026): estes testes leem a analise completa.
const render = (...args: Parameters<typeof rtlRender>) => {
  const out = rtlRender(...args);
  const toggle = screen.queryByTestId('full-analysis-toggle');
  if (toggle) fireEvent.click(toggle);
  return out;
};


let calEvents: Array<Record<string, unknown>> = [];
vi.mock('@/hooks/useEconomicCalendar', () => ({ useEconomicCalendar: () => ({ events: calEvents, loading: false, unreliable: false }) }));
// O registro de entrada do trader tem teste proprio (watch-entry.test.tsx).
vi.mock('@/components/dashboard/WatchEntryLog', () => ({ WatchEntryLog: () => null }));
// Notificacao no celular tem teste proprio (push-invite.test.tsx): aqui fica desligada.
vi.mock('@/lib/push', () => ({
  usePush: () => ({
    support: 'unsupported', available: false, known: true, subscribed: false, denied: false, sync: async () => undefined,
    enable: { mutate: () => undefined, isPending: false }, disable: { mutate: () => undefined, isPending: false }, test: { mutate: () => undefined, isPending: false },
  }),
}));
vi.mock('@/hooks/useMarketContext', () => ({ useMarketContext: () => ({ data: undefined, isLoading: false }) }));

let options: Record<string, unknown>;
let alertItems: Array<Record<string, unknown>> = [];
vi.mock('@/lib/setups', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/setups')>()),
  useAlertOptions: () => ({ isLoading: false, isError: false, data: options }),
  useSetupForAnalysis: () => ({ data: { setup: null } }),
  useSetupAlerts: () => ({ data: { items: alertItems } }),
  useSetupActions: () => ({ follow: { mutate: vi.fn(), isPending: false }, setStatus: { mutate: vi.fn(), isPending: false } }),
  useAlertActions: () => ({ create: { mutate: vi.fn(), isPending: false }, cancel: { mutate: vi.fn(), isPending: false }, seen: { mutate: vi.fn() } }),
}));

const long: WatchPlan = {
  direction: 'long', triggerType: 'zone_reaction', zoneLow: 27710, zoneHigh: 27730, invalidation: 27650,
  target1: 27880, target2: 27910, validForCandles: 16,
  trigger: 'Watch 27710-27730 for a bullish reaction; enter only if no candle closes below 27650.',
};
const short: WatchPlan = { ...long, direction: 'short', zoneLow: 27930, zoneHigh: 27950, invalidation: 28010, target1: 27780, target2: 27740, trigger: 'Reject 27930.' };
const levels = { entry: 27720, stopLoss: 27644, takeProfit1: 27880, takeProfit2: 27910, tp1R: 2.1, riskAtr: 1.2 };
const created = '2026-11-09T18:03:34Z';
const summary: WatchSummary = {
  direction: 'long', level: 27730, invalidation: 27650, validForCandles: 16, expiresAt: '2026-11-09T19:23:34Z',
  outcome: 'pending', afterReach: null, alertAvailable: true, setupId: null, plan: null,
};
const executiveSummary = 'Bullish but moderate on M5 and the rally is late.';

function result(watchPlan: WatchPlan, extra: Record<string, unknown> = {}, watch: WatchSummary | null = summary, symbol = 'NAS100'): AIAnalysisResponse {
  return {
    id: 'a1', status: 'completed', createdAt: created, updatedAt: created, recommendation: 'WAIT', bias: 'bullish', confidence: 40, watch,
    fullResponse: {
      recommendation: 'WAIT', signalState: 'WATCH', watchPlan, bias: 'bullish', confidence: 40, reasoning: executiveSummary,
      analysis: {
        symbol, timeframe: 'M5', currentPrice: watchPlan.direction === 'long' ? 27832 : 27832, executiveSummary, reasoning: executiveSummary, technicalAnalysis: executiveSummary,
        alternativeScenario: 'A close below 27650 invalidates the continuation idea. A clean close above 27910 would reopen upside continuation after a hold.',
        riskFactors: 'H1/H4 bearish alignment; M5 move is late; 27880-27910 resistance is nearby.',
        structureValidation: 'C1 PASS: a. C2 PASS: b. C3 PASS: c. C4 PASS: d. C5 PASS: e. C6 PASS: f. C7 FAIL: market entry has limited room to 27880. 6/7, WATCH.',
      },
      ...extra,
    } as unknown as AIAnalysisResponse['fullResponse'],
  };
}

const show = (data: AIAnalysisResponse, alertsEnabled = true) => render(
  <LanguageProvider><MemoryRouter><AnalysisResult analysisData={data} uploadedImage={null} alertsEnabled={alertsEnabled} /></MemoryRouter></LanguageProvider>,
);
const text = (id: string) => screen.getByTestId(id).textContent ?? '';

describe('resultado do WATCH', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-11-09T18:03:34Z'), toFake: ['Date'] });
    calEvents = [];
    options = { available: true, suggestions: [{ label: 'entry', level: 27730 }], alerts: [], watchAlert: null, setupId: null, emailEnabled: true, limits: { maxSetups: 10, perSetup: 3 } };
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); alertItems = []; });

  it('etiqueta em portugues: direcao, zona, o que fazer e o status', () => {
    window.localStorage.setItem('tickrify-language', 'pt');
    try {
      show(result(short, { watchLevels: { ...levels, entry: 27940, stopLoss: 28016, takeProfit1: 27780, takeProfit2: null }, dataMode: 'real_data' }, { ...summary, direction: 'short', level: 27930 }));
      expect(text('signal-state')).toBe('Venda no recuo');
      expect(text('watch-plan-sub')).toBe('Zona de entrada 27.930 a 27.950Espere o preço chegar na zonaEsperando o preço');
    } finally { window.localStorage.removeItem('tickrify-language'); }
  });

  it('alerta do nivel disparou com a janela aberta: Plano ativo, sem mandar esperar', () => {
    alertItems = [{ id: 'al', analysisId: 'a1', setupId: 's1', status: 'triggered', level: 27730 }];
    show(result(long, { watchLevels: levels, dataMode: 'real_data' }));
    expect(text('signal-state')).toBe('Buy on pullback');
    expect(text('watch-plan-status')).toBe('Plan active');
    expect(screen.queryByTestId('watch-plan-wait')).toBeNull();
    cleanup();
    // Sem conta com alertas (exemplo, /try): nao consulta alertas, fica esperando.
    show(result(long, { watchLevels: levels, dataMode: 'real_data' }), false);
    expect(text('watch-plan-status')).toBe('Waiting for price');
  });

  it('motor recusou os niveis (watchLevels null): so Wait, aberto ou encerrado', () => {
    show(result(long, { watchLevels: null, dataMode: 'real_data' }));
    expect(text('signal-state')).toBe('Wait');
    expect(screen.queryByTestId('watch-plan-sub')).toBeNull();
    cleanup();
    vi.setSystemTime(Date.parse('2026-11-09T20:00:00Z'));
    show(result(long, { watchLevels: null, dataMode: 'real_data' }, { ...summary, outcome: 'expired', trackOutcome: 'NO_LEVELS' }));
    expect(text('signal-state')).toBe('Wait');
    expect(screen.queryByTestId('watch-plan-sub')).toBeNull();
  });

  it('rompimento: Buy on breakout', () => {
    show(result({ ...long, triggerType: 'breakout_close' }, { watchLevels: levels, dataMode: 'real_data' }));
    expect(text('signal-state')).toBe('Buy on breakout');
  });

  it('compra com watchLevels: chip, linha, quatro numeros, condicao, distancia e validade', () => {
    show(result(long, { watchLevels: levels, dataMode: 'real_data' }));
    expect(text('signal-state')).toBe('Buy on pullback');
    expect(screen.getByTestId('watch-headline-label').style.color).toBe('var(--on-panel-buy-soft)');
    expect(text('watch-plan-sub')).toBe('Entry zone 27,710 to 27,730Wait for price to reach the zoneWaiting for price');
    expect(screen.getByTestId('watch-plan-status').dataset.status).toBe('waiting');
    expect(document.body.textContent).not.toContain('Scenario:');
    expect(text('watch-headline')).toBe('No entry at 27,832. Wait for a pullback to 27,710 to 27,730.');
    const card = text('watch-plan');
    expect(card).toContain('Plan if price reaches 27,710 to 27,730');
    expect(text('watch-not-signal')).toBe('Not a signal. The plan only counts if price gets there.');
    expect(text('watch-numbers')).toBe('Buy at27,720Stop27,644Target 127,880(2.1R)Target 227,910');
    expect(text('watch-condition')).toBe('Enter only if no candle closes below 27650.');
    expect(text('watch-timing')).toBe('Price is 102 points above the zone · Valid until 19:23 UTC (1h 20m)');
    expect(card).not.toContain('$');
    expect(card).not.toContain('candles');
    expect(card).not.toContain('--signal-buy');
  });

  it('Key levels do Watch: preco atual, quatro precos com copiar e Position size com entrada e stop do plano', () => {
    show(result(long, { watchLevels: levels, dataMode: 'real_data' }));
    expect(text('watch-current')).toContain('27,832');
    const copies = [...screen.getByTestId('watch-plan').querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(copies).toEqual(['Copy price: 27,832', 'Copy price: 27,720', 'Copy price: 27,644', 'Copy price: 27,880', 'Copy price: 27,910']);
    // Topo curto (16/12/2026): a calculadora detalha, entao mora na analise completa.
    expect(screen.getByTestId('full-analysis').textContent).toContain('Position calculator');
    expect(screen.getByTestId('result-aside').textContent).not.toContain('Position calculator');
  });

  it('venda: chip, linha e rotulos de venda', () => {
    show(result(short, { watchLevels: { ...levels, entry: 27940, stopLoss: 28016, takeProfit1: 27780, takeProfit2: null }, dataMode: 'real_data' }, { ...summary, direction: 'short', level: 27930 }));
    expect(text('signal-state')).toBe('Sell on pullback');
    expect(screen.getByTestId('watch-headline-label').style.color).toBe('var(--on-panel-sell-soft)');
    expect(text('watch-plan-zone')).toBe('Entry zone 27,930 to 27,950');
    expect(text('watch-headline')).toBe('No entry at 27,832. Wait for a rally to 27,930 to 27,950.');
    expect(text('watch-numbers')).toContain('Sell at27,940');
    expect(text('watch-timing')).toContain('Price is 98 points below the zone');
    expect(text('watch-changes')).toContain('Cancelled if:a M5 candle closes above 28,010');
    expect(text('watch-actions')).toContain('Alert me at 27,930');
  });

  it('watchLevels null: so zona e invalidacao, sem numero inventado', () => {
    show(result(long, { watchLevels: null, dataMode: 'real_data' }));
    expect(text('targets-rejected')).toBe('The targets did not pass the risk check, so none are shown.');
    expect(text('watch-numbers')).toBe('Buy zone27,710 to 27,730Invalidation27,650');
    expect(text('watch-plan')).not.toContain('Target');
    expect(text('watch-plan')).not.toMatch(/\dR/);
  });

  it('print sem watchLevels: zona, invalidacao e alvos do plano, sem stop nem R', () => {
    show(result(long, { watchLevels: null, dataMode: 'print' }));
    expect(screen.queryByTestId('targets-rejected')).toBeNull();
    expect(text('levels-estimated')).toBe('Levels estimated from the screenshot');
    expect(text('watch-numbers')).toBe('Buy zone27,710 to 27,730Invalidation27,650Target 127,880Target 227,910');
    expect(text('watch-plan')).not.toMatch(/\dR/);
  });

  it('ativo sem fonte de preco: alerta na corretora e seguir', () => {
    options = { ...options, available: false };
    show(result(long));
    expect(text('watch-broker')).toBe('Set an alert at 27,730 on your broker, then re-check here.');
    expect(screen.getAllByRole('button', { name: 'Follow setup' })).toHaveLength(1);
    expect(screen.getByTestId('watch-actions').textContent).not.toContain('Follow setup');
    expect(screen.queryByRole('button', { name: /Alert me/ })).toBeNull();
  });

  it('alerta automatico ligado e botoes', () => {
    show(result(long));
    expect(screen.getByRole('button', { name: 'Alert me at 27,730' })).toBeTruthy();
    cleanup();
    options = { ...options, watchAlert: { id: 'al', level: 27730, status: 'active' } };
    show(result(long));
    expect(text('watch-alert-on')).toBe("Alert on at 27,730 · we'll email you");
    expect(screen.queryByRole('button', { name: /Alert me/ })).toBeNull();
  });

  describe('print antigo (historico)', () => {
    const stale = { version: 1, additionalChartsDelivered: 0, candleFeedAttached: false, marketContextAttached: false, calendar: 'not_attached', stalePrint: { imagePrice: 4268, livePrice: 3862 } };
    const dataRisk = { analysis: { ...result(long).fullResponse!.analysis, riskFactors: 'Live data withheld; screenshot is outdated; H1/H4 bearish alignment' } };

    it('analise com tratamento de historico: aviso no topo, sem titulo de compra e sem alerta nem seguir', () => {
      show(result(long, { dataMode: 'print', evidence: { ...stale, historicalPrintUi: true } }));
      expect(text('historical-print')).toBe('This screenshot looks older than the live market (image: 4,268, live: 3,862). Upload a current screenshot to get a trade plan.');
      expect(text('signal-state')).toBe('Historical chart');
      expect(document.body.textContent).not.toContain('Watch for a buy');
      expect(screen.queryByRole('button', { name: /Alert me/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /Follow setup/ })).toBeNull();
    });

    it('sem precos gravados: aviso sem os numeros', () => {
      show(result(long, { dataMode: 'print', evidence: { ...stale, stalePrint: { imagePrice: null, livePrice: null }, historicalPrintUi: true } }));
      expect(text('historical-print')).toBe('This screenshot looks older than the live market. Upload a current screenshot to get a trade plan.');
    });

    it('analise anterior ao tratamento de historico: tela como antes', () => {
      show(result(long, { dataMode: 'print', evidence: stale }));
      expect(screen.queryByTestId('historical-print')).toBeNull();
      expect(text('signal-state')).toBe('Buy on pullback');
      expect(screen.getByRole('button', { name: 'Alert me at 27,730' })).toBeTruthy();
    });

    it('motivos do mercado antes da qualidade dos dados so com o tratamento de historico', () => {
      show(result(long, { ...dataRisk, evidence: { ...stale, historicalPrintUi: true } }));
      expect([...screen.getByTestId('watch-why').querySelectorAll('li')].map((li) => li.textContent)).toEqual([
        'From 27,832 there is little room to 27,880.', 'H1/H4 bearish alignment', 'Live data withheld',
      ]);
      cleanup();
      show(result(long, dataRisk));
      expect([...screen.getByTestId('watch-why').querySelectorAll('li')].map((li) => li.textContent)).toEqual([
        'From 27,832 there is little room to 27,880.', 'Live data withheld', 'Screenshot is outdated',
      ]);
    });
  });

  describe('janela encerrada', () => {
    const closedAt = () => vi.setSystemTime(Date.parse('2026-11-09T20:00:00Z'));
    const plan = { watchLevels: levels, dataMode: 'real_data' };

    it('relogio passou da validade: titulo, nivel e sem plano, alerta nem espera', () => {
      closedAt();
      show(result(long, plan));
      const card = text('watch-plan-closed');
      expect(text('watch-closed-level')).toBe('Buy level 27,730');
      expect(card).toContain('Window closed at 19:23 UTC');
      expect(card).toContain('Buy level 27,730');
      expect(card).toContain('What the market did');
      expect(card).toContain('Checking the result');
      expect(text('watch-plan-dir')).toBe('Buy on pullback');
      expect(screen.queryByTestId('watch-plan-wait')).toBeNull();
      expect(screen.queryByTestId('watch-plan-status')).toBeNull();
      expect(screen.getByTestId('signal-state').className).not.toContain('--signal-hold');
      expect(screen.getByTestId('signal-state').getAttribute('data-closed')).toBe('true');
      expect(card).not.toContain('Plan if price reaches');
      expect(card).not.toContain('Not a signal');
      expect(screen.queryByTestId('watch-numbers')).toBeNull();
      expect(screen.queryByTestId('watch-ladder')).toBeNull();
      expect(screen.queryByRole('button', { name: /Alert me/ })).toBeNull();
      expect(screen.queryByTestId('watch-headline')).toBeNull();
      expect(screen.queryByTestId('watch-why-changes')).toBeNull();
      expect(screen.queryByTestId('watch-actions')).toBeNull();
      expect(screen.queryByRole('button', { name: /Alert me/ })).toBeNull();
      // Seguir fica na fileira de acoes tambem com a janela encerrada (Analysis.dc.html), uma vez so.
      expect(screen.getAllByRole('button', { name: 'Follow setup' })).toHaveLength(1);
      expect(document.body.textContent).not.toMatch(/Plan if price reaches|Wait for a pullback|Not a signal/);
      expect(text('signal-state')).toBe('Checking the result');
    });

    it.each([
      ['reached', 'target', 2.1, 'WIN', 'Triggered and hit the target', 'Triggered and hit the target (+2.1 R)', '--signal-buy'],
      ['reached', 'invalidation', null, 'LOSS', 'Triggered and hit the stop', 'Triggered and hit the stop', '--signal-sell'],
      ['reached', 'neither', null, 'TIMEOUT', 'Closed on time', 'Closed on time', '--border-subtle'],
      ['invalidated', null, null, 'INVALIDATED', 'Plan cancelled', 'Plan cancelled', '--border-subtle'],
      ['expired', null, null, 'MISSED', 'Price did not reach the zone', 'Price did not reach the zone', '--border-subtle'],
      ['reached', null, null, 'MISSED', 'Price touched the zone but not the entry', 'Price touched the zone but not the entry', '--border-subtle'],
      ['expired', null, null, 'EXPIRED', 'Expired', 'Expired', '--border-subtle'],
    ] as const)('desfecho %s/%s (%s): o resultado do rastreador no lugar de "Watch closed"', (outcome, afterReach, targetR, trackOutcome, label, cardLabel, token) => {
      closedAt();
      show(result(long, plan, { ...summary, outcome, afterReach, targetR, trackOutcome }));
      expect(text('signal-state')).toBe(label);
      expect(text('watch-plan-dir')).toBe('Buy on pullback');
      expect(text('watch-plan-zone')).toBe('Entry zone 27,710 to 27,730');
      expect(screen.getByTestId('watch-plan-closed').querySelector('[data-testid="watch-outcome"]')!.lastElementChild!.className).toContain(token);
      expect(text('watch-plan-closed')).toContain(`What the market did${cardLabel}`);
      expect(document.body.textContent).not.toContain('Watch closed');
      // Selo cinza: ponto neutro no cartao escuro, nunca a cor de espera.
      const dot = screen.getByTestId('signal-state').querySelector('span[aria-hidden="true"]') as HTMLElement;
      expect(screen.getByTestId('signal-state').getAttribute('data-closed')).toBe('true');
      expect(dot.style.background).toBe('var(--panel-muted)');
    });

    it('rastreador ja fechou antes do relogio: tambem encerra', () => {
      show(result(long, plan, { ...summary, outcome: 'invalidated' }));
      expect(text('watch-plan-closed')).toContain('Window closed at 19:23 UTC');
    });

    it('sem linha no rastreador, mesmo com alerta disparado: Checking the result', () => {
      closedAt();
      options = { ...options, alerts: [{ id: 'a', status: 'triggered', level: 27730, triggeredAt: '2026-11-09T18:40:00Z' }] };
      show(result(long, plan));
      expect(text('signal-state')).toBe('Checking the result');
    });

    it('ativo sem fonte de preco e alerta ligado: nenhum botao; venda usa o nivel de venda', () => {
      closedAt();
      options = { ...options, available: false };
      show(result(short, plan, { ...summary, direction: 'short', level: 27930, outcome: 'expired' }));
      expect(screen.queryByTestId('watch-broker')).toBeNull();
      expect(text('watch-closed-level')).toBe('Sell level 27,930');
      expect(screen.getAllByRole('button', { name: 'Follow setup' })).toHaveLength(1);
      cleanup();
      options = { ...options, available: true, watchAlert: { id: 'al', level: 27730, status: 'active' } };
      show(result(long, plan));
      expect(screen.queryByTestId('watch-alert-on')).toBeNull();
    });

    it('sem conta com alertas o desfecho aparece igual', () => {
      closedAt();
      show(result(long, plan, { ...summary, outcome: 'expired', trackOutcome: 'EXPIRED' }), false);
      expect(text('signal-state')).toBe('Expired');
      expect(screen.queryByTestId('watch-actions')).toBeNull();
    });

    it('expira com a tela aberta: troca sozinha', () => {
      vi.useRealTimers();
      vi.useFakeTimers({ now: Date.parse('2026-11-09T19:23:33Z'), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      show(result(long, plan));
      expect(text('watch-plan')).toContain('Plan if price reaches');
      act(() => { vi.advanceTimersByTime(2_000); });
      expect(text('watch-plan-closed')).toContain('Window closed at 19:23 UTC');
    });
  });

  it('why wait em 3 bullets, o que muda o plano uma vez e o resumo sem repetir', () => {
    show(result(long, { watchLevels: levels, dataMode: 'real_data' }));
    expect([...screen.getByTestId('watch-why').querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'From 27,832 there is little room to 27,880.', 'H1/H4 bearish alignment', 'M5 move is late',
    ]);
    expect(text('watch-changes')).toBe('What would change itCancelled if:a M5 candle closes below 27,650Opposite case:a clean close above 27910 would reopen upside continuation after a hold');
    const body = document.body.textContent ?? '';
    expect(body.split(executiveSummary)).toHaveLength(2);
    expect(body).not.toContain('Why this read');
    expect(body).not.toContain('Risk or invalidation');
    expect(body).not.toContain('No entry yet. Here is the plan');
    expect(screen.queryByTestId('read-mode')).toBeNull();
  });

  it('painel tecnico sem Plan B repetido e sem por que nao o oposto vazio', () => {
    show(result(long));
    openTechnicalPanel();
    expect(screen.queryByRole('button', { name: 'Plan B' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Why not the opposite' })).toBeNull();
  });

  it('evento so destaca se cai dentro da validade do plano', () => {
    calEvents = [{ title: 'CPI', country: 'USD', impact: 'High', minutesUntil: 19 * 60, time: '08:30' }];
    show(result(long));
    openTechnicalPanel();
    expect(document.body.textContent).toContain('CPI');
    expect(document.body.textContent).not.toContain('May affect this analysis');
    cleanup();
    calEvents = [{ title: 'CPI', country: 'USD', impact: 'High', minutesUntil: 40, time: '08:30' }];
    show(result(long));
    openTechnicalPanel();
    expect(document.body.textContent).toContain('May affect this analysis');
  });
});

describe('unidade do ativo', () => {
  it.each([
    ['NAS100', 27832, '27,832'],
    ['US30', 45210.5, '45,210.5'],
    ['EURUSD', 1.1605, '1.16050'],
    ['USDJPY', 149.85, '149.850'],
    ['EURUSDm', 1.1605, '1.16050'],
    ['XAUUSD', 4133.7, '$4,133.70'],
    ['BTCUSDT', 78310, '$78,310.00'],
    ['EURUSDT', 1.16, '$1.1600'],
  ])('%s', (symbol, value, expected) => {
    expect(formatAssetPrice(value, symbol, 'en-US')).toBe(expected);
  });

  it('distancia: pontos, pips e preco', () => {
    const units = { points: '{n} points', pips: '{n} pips' };
    expect(formatAssetDistance(102, 'NAS100', 'en-US', units)).toBe('102 points');
    expect(formatAssetDistance(0.0035, 'EURUSD', 'en-US', units)).toBe('35 pips');
    expect(formatAssetDistance(12.4, 'XAUUSD', 'en-US', units)).toBe('$12.40');
  });
});

describe('card de compartilhar do WATCH', () => {
  const base = { symbol: 'NAS100', timeframe: 'M5', scenario: 'BULLISH', action: 'WAIT', state: 'WATCH' as const, read: '', readIsEnglish: true, trendStrength: 'moderate' as const, date: new Date(created) };

  const read = 'Buyers keep control of the session. Entry near 27,720 with a stop at 27,644.';
  const view = (watchPlan: ReadShareData['watchPlan']) => composerView({ mode: 'read', trades: [], headline: 'My chart read', showHeadline: true, showCode: false, hideAmount: false, referralCode: null, background: 'mist', dim: 0, read: { ...base, read, watchPlan } });

  it.each([['buy_pullback', 'Buy on pullback'], ['sell_pullback', 'Sell on pullback']] as const)('%s aberto: direcao e status, sem nenhum preco', (label, text) => {
    const v = view({ label, status: 'waiting' });
    expect(v.chips.map((c) => c.label).slice(0, 2)).toEqual([text, 'Waiting for price']);
    expect(v.sentence).toBe('Buyers keep control of the session.');
    expect(JSON.stringify(v)).not.toMatch(/27,?\d{3}|\bstop\b|\btarget\b/i);
  });

  it('plano encerrado: o resultado do rastreador; sem niveis, so Wait', () => {
    expect(view({ label: 'sell_pullback', status: 'target' }).chips.map((c) => c.label).slice(0, 2)).toEqual(['Sell on pullback', 'Triggered and hit the target']);
    expect(view({ label: 'buy_pullback', status: 'missed' }).chips[1].label).toBe('Price did not reach the zone');
    // Frase montada pelos dados: "Price is not at the level yet." so enquanto espera.
    const data = { ...base, read: '', readIsEnglish: false };
    const closedView = composerView({ mode: 'read', trades: [], headline: '', showHeadline: false, showCode: false, hideAmount: false, referralCode: null, background: 'mist', dim: 0, read: { ...data, watchPlan: { label: 'sell_pullback', status: 'target' } } });
    expect(closedView.sentence).toBe('Moderate trend.');
    const openView = composerView({ mode: 'read', trades: [], headline: '', showHeadline: false, showCode: false, hideAmount: false, referralCode: null, background: 'mist', dim: 0, read: { ...data, watchPlan: { label: 'sell_pullback', status: 'waiting' } } });
    expect(openView.sentence).toBe('Moderate trend. Price is not at the level yet.');
    const wait = view({ label: 'wait', status: 'expired' });
    expect(wait.chips[0].label).toBe('Wait');
    expect(wait.chips.map((c) => c.label)).not.toContain('Expired');
    expect(JSON.stringify(wait)).not.toMatch(/27,?\d{3}/);
  });

  it('sem plano: o status da leitura de antes', () => {
    const v = view(null);
    expect(v.chips[0].label).toBe('Area marked to watch');
  });
});

describe('topo curto do Watch e do No trade com alerta de um toque', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-11-09T18:03:34Z'), toFake: ['Date'] });
    options = { available: true, suggestions: [{ label: 'entry', level: 27730 }], alerts: [], watchAlert: null, setupId: null, emailEnabled: true, limits: { maxSetups: 10, perSetup: 3 } };
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('Watch: a linha do plano, onde olhar de novo e o alerta do plano so no topo', () => {
    rtlRender(<LanguageProvider><MemoryRouter><AnalysisResult analysisData={result(long, { watchLevels: levels })} uploadedImage={null} alertsEnabled /></MemoryRouter></LanguageProvider>);
    const top = screen.getByTestId('quick-top');
    expect(text('watch-headline')).toBe('No entry at 27,832. Wait for a pullback to 27,710 to 27,730.');
    expect(text('quick-next')).toBe('Look again when price reaches 27,730, the start of the zone. Entry 27,720.');
    // Nenhum numero contradiz outro: a entrada do topo e a mesma da faixa do grafico.
    expect(screen.getByTestId('plan-strip').textContent).toContain('27,720');
    expect(top.contains(screen.getByRole('button', { name: 'Alert me at 27,730' }))).toBe(true);
    expect(screen.queryByTestId('summary-card')).toBeNull();
  });

  it('Watch com o alerta automatico ja ligado: o topo mostra ligado', () => {
    options = { ...options, watchAlert: { id: 'w1', status: 'active', level: 27730 } };
    rtlRender(<LanguageProvider><MemoryRouter><AnalysisResult analysisData={result(long, { watchLevels: levels })} uploadedImage={null} alertsEnabled /></MemoryRouter></LanguageProvider>);
    expect(screen.getByTestId('quick-top').textContent).toContain("Alert on at 27,730 · we'll email you");
  });

  it('No trade com os niveis do motor: um botao de alerta por nivel', () => {
    const data = result(long, {
      signalState: 'NO_TRADE',
      codeSummary: { action: 'wait', waitReason: 'no_geometry', entry: null, stopLoss: null, takeProfit1: null, takeProfit2: null, level: null, turnsBuyAbove: 27900, turnsSellBelow: 27700, flippedFromPrior: false },
    });
    rtlRender(<LanguageProvider><MemoryRouter><AnalysisResult analysisData={data} uploadedImage={null} alertsEnabled /></MemoryRouter></LanguageProvider>);
    expect(text('quick-next')).toBe('Look again if a candle closes above 27,900 or below 27,700.');
    const buttons = screen.getByTestId('quick-alerts').querySelectorAll('button');
    expect([...buttons].map((b) => b.textContent)).toEqual(['Alert me at 27,900', 'Alert me at 27,700']);
  });

  it('analise completa fechada: sem coluna lateral; os niveis do Watch ficam logo abaixo do topo e o detalhe dentro da analise completa', () => {
    rtlRender(<LanguageProvider><MemoryRouter><AnalysisResult analysisData={result(long, { watchLevels: levels })} uploadedImage={null} alertsEnabled /></MemoryRouter></LanguageProvider>);
    expect(screen.getByTestId('result-aside').textContent).toBe('');
    const side = screen.getByTestId('quick-side');
    expect(side.contains(screen.getByTestId('watch-plan'))).toBe(true);
    expect(screen.queryByTestId('watch-changes')).toBeNull();
    expect(screen.queryByText('Position calculator')).toBeNull();
    fireEvent.click(screen.getByTestId('full-analysis-toggle'));
    expect(screen.queryByTestId('quick-side')).toBeNull();
    expect(screen.getByTestId('result-aside').contains(screen.getByTestId('watch-plan'))).toBe(true);
    const full = screen.getByTestId('full-analysis');
    expect(full.contains(screen.getByTestId('watch-changes'))).toBe(true);
    expect(full.textContent).toContain('Position calculator');
  });

  it('No trade: leitores, dados usados, o que mudaria e o mapa so na analise completa', () => {
    const data = result(long, {
      signalState: 'NO_TRADE',
      codeSummary: { action: 'wait', waitReason: 'no_geometry', entry: null, stopLoss: null, takeProfit1: null, takeProfit2: null, level: null, turnsBuyAbove: 27900, turnsSellBelow: 27700, flippedFromPrior: false },
    });
    rtlRender(<LanguageProvider><MemoryRouter><AnalysisResult analysisData={data} uploadedImage={null} alertsEnabled aside={<div data-testid="panel-aside">Alerts for this setup</div>} /></MemoryRouter></LanguageProvider>);
    expect(screen.getByTestId('result-aside').textContent).toBe('');
    expect(screen.queryByTestId('side-change')).toBeNull();
    // O alerta do painel volta so com a analise aberta: fechado, o alerta de um toque do topo basta.
    expect(screen.queryByTestId('panel-aside')).toBeNull();
    fireEvent.click(screen.getByTestId('full-analysis-toggle'));
    expect(screen.getByTestId('result-aside').contains(screen.getByTestId('panel-aside'))).toBe(true);
    const full = screen.getByTestId('full-analysis');
    expect(full.contains(screen.getByTestId('side-change'))).toBe(true);
    expect(screen.getByTestId('result-aside').querySelector('[data-testid=side-change]')).toBeNull();
  });

  it('celular: o topo curto fica logo abaixo do veredito, antes do grafico', () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === '(max-width: 767px)', media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    try {
      rtlRender(<LanguageProvider><MemoryRouter><AnalysisResult analysisData={result(long, { watchLevels: levels })} uploadedImage={null} alertsEnabled /></MemoryRouter></LanguageProvider>);
      const hero = screen.getByTestId('result-hero');
      const phone = screen.getByTestId('quick-top-phone');
      expect(hero.contains(phone)).toBe(true);
      expect(screen.getAllByTestId('quick-top')).toHaveLength(1);
      const verdict = screen.getByTestId('signal-state');
      expect(verdict.compareDocumentPosition(phone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      window.matchMedia = original;
    }
  });

  it('No trade sem nivel: so o motivo, sem botao', () => {
    const data = result(long, {
      signalState: 'NO_TRADE',
      codeSummary: { action: 'wait', waitReason: 'news_event', entry: null, stopLoss: null, takeProfit1: null, takeProfit2: null, level: null, turnsBuyAbove: null, turnsSellBelow: null, flippedFromPrior: false },
    });
    rtlRender(<LanguageProvider><MemoryRouter><AnalysisResult analysisData={data} uploadedImage={null} alertsEnabled /></MemoryRouter></LanguageProvider>);
    expect(text('quick-reason')).toBe('A high-impact news event is close.');
    expect(screen.queryByTestId('quick-next')).toBeNull();
    expect(screen.queryByTestId('quick-alerts')).toBeNull();
  });
});
