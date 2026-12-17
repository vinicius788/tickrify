import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AnalysisResult from '@/components/dashboard/AnalysisResult';
import TodaySection from '@/components/dashboard/TodaySection';
import { LevelMapCard, WatchPending } from '@/components/dashboard/PendingLevels';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { APIError, type AIAnalysisResponse, type LevelMap, type WatchSummary } from '@/lib/api';
import { formatTimeLeft, type SetupAlert } from '@/lib/setups';

vi.mock('@/hooks/useEconomicCalendar', () => ({ useEconomicCalendar: () => ({ events: [], loading: false, unreliable: false }) }));
vi.mock('@/hooks/useMarketContext', () => ({ useMarketContext: () => ({ data: undefined, isLoading: false }) }));
const toast = vi.fn();
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
const track = vi.fn();
vi.mock('@/lib/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/analytics')>()),
  track: (...a: unknown[]) => track(...a),
}));
const mutate = vi.fn();
let priceAvailable = true;
let alertItems: SetupAlert[] = [];
const seenMutate = vi.fn();
const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));
vi.mock('@/lib/setups', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/setups')>()),
  useAlertOptions: () => ({ data: { available: priceAvailable, setupId: 's1' } }),
  useSetupForAnalysis: () => ({ data: { setup: null }, isLoading: false }),
  useSetupActions: () => ({ follow: { mutate: vi.fn(), isPending: false }, setStatus: { mutate: vi.fn(), isPending: false } }),
  useSetupAlerts: () => ({ data: { paused: false, pausedSymbol: null, items: alertItems, emailEnabled: false } }),
  useAlertActions: () => ({ create: { mutate, isPending: false }, cancel: { mutate: vi.fn() }, seen: { mutate: seenMutate } }),
}));

const NOW = Date.parse('2026-11-03T12:00:00Z');
const watch = (over: Partial<WatchSummary> = {}): WatchSummary => ({
  direction: 'short', level: 77800, invalidation: 78400, validForCandles: 12,
  expiresAt: '2026-11-03T14:00:00.000Z', outcome: 'pending', alertAvailable: true, ...over,
});
const wrap = (node: React.ReactNode, language = 'en') => {
  window.localStorage.setItem('tickrify-language', language);
  const out = render(<MemoryRouter><LanguageProvider>{node}</LanguageProvider></MemoryRouter>);
  // Resultado com topo curto: o mapa dos niveis mora na analise completa (16/12/2026).
  const toggle = screen.queryByTestId('full-analysis-toggle');
  if (toggle) fireEvent.click(toggle);
  return out;
};
const alert = (over: Partial<SetupAlert> = {}): SetupAlert => ({
  id: 'al1', setupId: 's1', analysisId: 'w1', symbol: 'BTCUSDT', timeframe: '15m', level: 77800, label: 'entry', side: 'above',
  status: 'active', createdAt: '2026-11-03T11:00:00Z', triggeredAt: null, triggerPrice: null, seenAt: null, lastPrice: null, checkedAt: null,
  ...over,
});

// Os precos viram botoes de copiar; so o botao de alerta interessa a estes testes.
const alertButtons = () => screen.queryAllByRole('button').filter((b) => !(b.getAttribute('aria-label') ?? '').startsWith('Copy price'));

describe('WATCH pendente', () => {
  beforeEach(() => { alertItems = []; });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('plano condicional com geometria valida; sem niveis gravados so "Wait" e o alerta de preco', () => {
    wrap(<WatchPending analysisId="w1" watch={watch({ plan: { entry: 77800, stopLoss: 78500, takeProfit1: 76000, tp1R: 2.57 } })} surface="today" now={NOW} />);
    expect(screen.getByTestId('conditional-plan').textContent).toBe('Plan if price reaches 77,800: sell at 77,800, stop 78,500, target 76,000 (2.6R).');
    cleanup();
    wrap(<WatchPending analysisId="w1" watch={watch({ plan: null })} surface="today" now={NOW} />);
    expect(screen.queryByTestId('conditional-plan')).toBeNull();
    expect(screen.getByTestId('watch-plan-label').dataset.label).toBe('wait');
    expect(screen.getByTestId('watch-pending').textContent).toBe('WaitAlert me at 77,800');
    cleanup();
    wrap(<WatchPending analysisId="w1" watch={watch({ plan: { entry: 77800, stopLoss: 78500, takeProfit1: 76000, tp1R: 2.57 } })} surface="today" now={Date.parse('2026-11-03T15:00:00Z')} />);
    expect(screen.queryByTestId('conditional-plan')).toBeNull();
  });

  it('aviso de proximidade: selo e linha so com near, sem near nada muda', () => {
    alertItems = [alert()];
    wrap(<WatchPending analysisId="w1" watch={watch()} surface="today" now={NOW} />);
    expect(screen.queryByTestId('alert-near')).toBeNull();
    expect(screen.getByText('Alert active at 77,800')).toBeTruthy();
    cleanup();
    alertItems = [alert({ near: true })];
    wrap(<WatchPending analysisId="w1" watch={watch()} surface="today" now={NOW} />);
    expect(screen.getByTestId('alert-near').textContent).toBe('Price is closeNot an entry signal. Re-check the chart when price reaches the level.');
    cleanup();
    wrap(<WatchPending analysisId="w1" watch={watch()} surface="today" now={NOW} />, 'pt');
    expect(screen.getByTestId('alert-near').textContent).toContain('Preço está perto');
  });

  it('nivel da IA: so promete o aviso quando o alerta existe', () => {
    const aiLevel = { price: 77800, direction: 'long' as const, invalidation: 77000, validForCandles: 12, reason: 'no_valid_geometry' };
    wrap(<LevelMapCard levelMap={null} aiLevel={aiLevel} analysisId="w1" alerts formatPrice={(v) => String(v)} />);
    expect(screen.getByTestId('ai-level').textContent).toContain('The AI saw a possible buy at 77800, but the stop does not fit our risk rules.');
    expect(screen.queryByTestId('ai-level-alert')).toBeNull();
    cleanup();
    alertItems = [alert({ level: 77800 })];
    wrap(<LevelMapCard levelMap={null} aiLevel={aiLevel} analysisId="w1" alerts formatPrice={(v) => String(v)} />);
    expect(screen.getByTestId('ai-level-alert').textContent).toContain("We'll alert you if price gets there.");
  });

  it('pendente: direcao e nivel, invalidacao, validade com o tempo que falta e o botao de alerta', () => {
    wrap(<WatchPending analysisId="w1" watch={watch()} surface="today" now={NOW} />);
    const card = screen.getByTestId('watch-pending');
    expect(screen.getByTestId('watch-plan-label').textContent).toBe('Sell on pullbackEntry zone 77,800Wait for price to reach the zone');
    expect(screen.getByTestId('watch-outcome').textContent).toBe('Waiting for price');
    expect(card.textContent).toContain('Invalidation 78,400 · Valid for 12 candles, 2h left');
    expect(card.textContent).not.toMatch(/win|P&L|%/i);
    fireEvent.click(screen.getByRole('button', { name: 'Alert me at 77,800' }));
    expect(mutate).toHaveBeenCalledWith({ analysisId: 'w1', label: 'entry', level: 77800 }, expect.anything());
    expect(track).toHaveBeenCalledWith('pending_alert_clicked', { surface: 'today', kind: 'watch' });
  });

  it('fecha no instante da validade sem nova resposta do servidor', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW);
      wrap(<WatchPending analysisId="w1" watch={watch({ expiresAt: new Date(NOW + 5000).toISOString() })} surface="result" />);
      expect(alertButtons().length).toBe(1);
      act(() => vi.advanceTimersByTime(5000));
      expect(alertButtons().length).toBe(0);
      expect(screen.getByText('Checking the result')).toBeTruthy();
      expect(screen.queryByText(/Re-check the chart/)).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('compra no recuo com a zona do servidor; tempo grafico desconhecido mostra so as velas', () => {
    wrap(<WatchPending analysisId="w1" watch={watch({ direction: 'long', level: 2345, zone: { low: 2340, high: 2345 }, expiresAt: null })} surface="result" now={NOW} />);
    expect(screen.getByTestId('watch-plan-label').textContent).toContain('Buy on pullbackEntry zone 2,340 to 2,345');
    expect(screen.getByTestId('watch-pending').textContent).toContain('Valid for 12 candles');
    expect(alertButtons().length).toBe(0);
  });

  it.each([
    ['WIN', 'reached', 'Triggered and hit the target', 'target'],
    ['LOSS', 'reached', 'Triggered and hit the stop', 'stopped'],
    ['MISSED', 'expired', 'Price did not reach the zone', 'neutral'],
    ['MISSED', 'reached', 'Price touched the zone but not the entry', 'neutral'],
    ['INVALIDATED', 'invalidated', 'Plan cancelled', 'neutral'],
    ['EXPIRED', 'expired', 'Expired', 'neutral'],
    ['TIMEOUT', 'reached', 'Closed on time', 'neutral'],
    ['NO_CANDLES', 'unavailable', 'Outcome not tracked', 'neutral'],
  ] as const)('fim do plano %s (%s): a direcao e o que o rastreador gravou, sem instrucao nem botao', (trackOutcome, outcome, text, tone) => {
    wrap(<WatchPending analysisId="w1" watch={watch({ outcome, trackOutcome, expiresAt: '2026-11-01T00:00:00.000Z' })} surface="today" now={NOW} />);
    const card = screen.getByTestId('watch-pending');
    expect(card.dataset.outcome).toBe(outcome);
    expect(screen.getByTestId('watch-plan-label').textContent).toBe('Sell on pullbackEntry zone 77,800');
    expect(screen.getByTestId('watch-outcome').dataset.tone).toBe(tone);
    expect(screen.getByTestId('watch-outcome').textContent).toBe(`What the market did${text}`);
    expect(card.textContent).not.toContain('Invalidation');
    expect(card.textContent).not.toContain('Wait for price');
    expect(card.textContent).not.toMatch(/\bwin\b|P&L/i);
    expect(alertButtons().length).toBe(0);
  });

  it('alvo com o R medido pelo rastreador', () => {
    wrap(<WatchPending analysisId="w1" watch={watch({ outcome: 'reached', afterReach: 'target', targetR: 1.5, trackOutcome: 'WIN', expiresAt: '2026-11-01T00:00:00.000Z' })} surface="today" now={NOW} />);
    expect(screen.getByTestId('watch-outcome').textContent).toBe('What the market didTriggered and hit the target (+1.5 R)');
  });

  it('resposta antiga sem trackOutcome: o que o resumo distingue', () => {
    wrap(<WatchPending analysisId="w1" watch={watch({ direction: 'long', level: 3982.5, outcome: 'reached', afterReach: 'invalidation', expiresAt: '2026-11-01T00:00:00.000Z' })} surface="today" now={NOW} />);
    expect(screen.getByTestId('watch-plan-label').textContent).toBe('Buy on pullbackEntry zone 3,982.5');
    expect(screen.getByTestId('watch-outcome').textContent).toContain('Triggered and hit the stop');
  });

  it('janela fechada sem linha no rastreador: conferindo, so a direcao, sem botao', () => {
    wrap(<WatchPending analysisId="w1" watch={watch({ expiresAt: '2026-11-03T11:00:00.000Z' })} surface="today" now={NOW} />);
    const text = screen.getByTestId('watch-pending').textContent ?? '';
    expect(text).not.toContain('Invalidation');
    expect(text).toContain('Checking the result');
    expect(text).toContain('Sell on pullback');
    expect(text).not.toContain('Wait for price');
    expect(alertButtons().length).toBe(0);
  });

  it('ativo sem fonte de preco: sem botao (mesma regra do SetupAlertBar)', () => {
    wrap(<WatchPending analysisId="w1" watch={watch({ alertAvailable: false })} surface="today" now={NOW} />);
    expect(alertButtons().length).toBe(0);
  });

  it('alerta ja ativo no nivel: mostra o estado em vez do botao', () => {
    alertItems = [alert({ analysisId: 'outra-versao' })];
    wrap(<WatchPending analysisId="w1" watch={watch({ setupId: 's1' })} surface="today" now={NOW} />);
    expect(screen.getByText('Alert active at 77,800')).toBeTruthy();
    expect(alertButtons().length).toBe(0);
  });

  it('conta travada: o servidor responde 402 e a tela diz para assinar', () => {
    mutate.mockImplementation((_input, opts) => opts.onError(new APIError('locked', 402, 'free_quota_exhausted')));
    wrap(<WatchPending analysisId="w1" watch={watch()} surface="today" now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: 'Alert me at 77,800' }));
    expect(toast).toHaveBeenCalledWith({ title: 'Subscribe to set price alerts.' });
  });

  it('formata o tempo que falta', () => {
    expect(formatTimeLeft(90 * 60_000, 'en-US')).toBe('1h 30m');
    expect(formatTimeLeft(26 * 3_600_000, 'en-US')).toBe('1d 2h');
    expect(formatTimeLeft(5 * 60_000, 'en-US')).toBe('5m');
  });
});

describe('Today: WATCH pendente mesmo sem alerta', () => {
  beforeEach(() => { alertItems = []; });
  afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

  const row = (id: string, w: WatchSummary | null): AIAnalysisResponse => ({
    id, status: 'completed', recommendation: 'WAIT', signalState: 'WATCH', symbol: 'BTCUSDT', timeframe: '15m',
    createdAt: '2026-11-03T11:00:00Z', updatedAt: '2026-11-03T11:00:00Z', watch: w,
  } as AIAnalysisResponse);

  it('aparece com o botao; some quando ja tem alerta ativo ou a janela fechou', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const analyses = [row('w1', watch()), row('w2', watch({ expiresAt: '2026-11-03T11:30:00.000Z' })), row('w3', null)];
    const { unmount } = wrap(<TodaySection base="/dashboard" alerts={undefined} openTrades={[]} analyses={analyses} />);
    expect(screen.getByText('Pending levels')).toBeTruthy();
    expect(screen.getAllByTestId('watch-pending')).toHaveLength(2);
    expect(screen.getAllByTestId('today-resolved')).toHaveLength(1);
    expect(screen.getByTestId('today-resolved').textContent).toContain('Checking the result');
    expect(screen.getByRole('button', { name: 'Alert me at 77,800' })).toBeTruthy();
    expect(screen.queryByText(/Run an analysis and set an alert/)).toBeNull();
    unmount();
    const sameAnalysisOtherLevel = [alert({ level: 78400, label: 'invalidation' })];
    const other = wrap(<TodaySection base="/dashboard" alerts={{ paused: false, pausedSymbol: null, items: sameAnalysisOtherLevel, emailEnabled: false }} openTrades={[]} analyses={analyses} />);
    expect(screen.getByText('Pending levels')).toBeTruthy();
    other.unmount();

    alertItems = [alert()];
    wrap(<TodaySection base="/dashboard" alerts={{ paused: false, pausedSymbol: null, items: alertItems, emailEnabled: false }} openTrades={[]} analyses={analyses} />);
    expect(screen.queryByText('Pending levels')).toBeNull();
  });
});

describe('NO_TRADE: mapa dos dois lados', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  const levelMap: LevelMap = {
    price: 100, atr: 2,
    above: { level: 104, atr: 2, next: 108, nextAtr: 4 },
    below: { level: 97, atr: 1.5, next: null, nextAtr: null },
  };
  const noTrade = (extra: Record<string, unknown>): AIAnalysisResponse => ({
    id: 'n1', status: 'completed', recommendation: 'WAIT', bias: 'neutral', confidence: 30,
    createdAt: '2026-11-03T11:00:00Z', updatedAt: '2026-11-03T11:00:00Z',
    fullResponse: {
      recommendation: 'WAIT', signalState: 'NO_TRADE', watchPlan: null, bias: 'neutral', confidence: 30, reasoning: 'x',
      analysis: { symbol: 'BTCUSDT', timeframe: '1h', currentPrice: 100, executiveSummary: 'No clean setup.' },
      ...extra,
    } as unknown as AIAnalysisResponse['fullResponse'],
  });

  it.each(['pt', 'de', 'fr', 'es'])('formats the ATR distance using the %s decimal separator', (language) => {
    const map = { ...levelMap, above: { level: 101, atr: 0.5, next: 103, nextAtr: 1.5 } };
    wrap(<LevelMapCard levelMap={map} analysisId={null} alerts={false} formatPrice={String} />, language);
    expect(screen.getByTestId('level-map').textContent).toContain('1,5 ATR');
  });

  it('com velas reais: os dois lados, a frase fixa e o alerta nos dois niveis', () => {
    wrap(<AnalysisResult analysisData={noTrade({ dataMode: 'real_data', levelMap })} uploadedImage={null} alertsEnabled />);
    const card = screen.getByTestId('level-map');
    expect(card.textContent).toContain('Levels to watch');
    // Mesmo formato de preco do "Where price is" da tela do resultado.
    expect(card.textContent).toMatch(/Above \$104\.0+: next level \$108\.0+ \(4\.0 ATR away\)/);
    expect(card.textContent).toMatch(/Below \$97\.0+: no lower level in the recent candles/);
    expect(card.textContent).toContain('These are levels to watch, not signals. Run a new analysis if price gets there.');
    fireEvent.click(screen.getByRole('button', { name: /^Alert me at \$97\.0+$/ }));
    expect(mutate).toHaveBeenCalledWith({ analysisId: 'n1', label: 'custom', level: 97 }, expect.anything());
    expect(screen.getByRole('button', { name: /^Alert me at \$104\.0+$/ })).toBeTruthy();
  });

  it('PETR4 com mapa real mas sem fonte no SetupAlert mostra os dois niveis sem botoes', () => {
    priceAvailable = false;
    try {
      wrap(<AnalysisResult analysisData={noTrade({ dataMode: 'real_data', levelMap, analysis: { symbol: 'PETR4', currentPrice: 100 } })} uploadedImage={null} alertsEnabled />);
      expect(screen.getByTestId('level-map')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Alert me at/ })).toBeNull();
    } finally { priceAvailable = true; }
  });

  it('sem conta que possa criar alerta (demo, travada): so o mapa', () => {
    wrap(<AnalysisResult analysisData={noTrade({ dataMode: 'real_data', levelMap })} uploadedImage={null} />);
    expect(screen.getByTestId('level-map')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Alert me at/ })).toBeNull();
  });

  it('modo print ou analise antiga sem o campo: sem bloco', () => {
    wrap(<AnalysisResult analysisData={noTrade({ dataMode: 'print', levelMap: null })} uploadedImage={null} alertsEnabled />);
    expect(screen.queryByTestId('level-map')).toBeNull();
    cleanup();
    wrap(<AnalysisResult analysisData={noTrade({ dataMode: 'real_data' })} uploadedImage={null} alertsEnabled />);
    expect(screen.queryByTestId('level-map')).toBeNull();
  });

  it('LevelMapCard sem nenhum lado acima: so o de baixo', () => {
    wrap(<LevelMapCard levelMap={{ ...levelMap, above: null }} analysisId={null} alerts={false} formatPrice={(v) => String(v)} />);
    expect(screen.getByTestId('level-map').textContent).not.toContain('Above');
  });
});
