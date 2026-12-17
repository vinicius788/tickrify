import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WatchingPage, { WatchingLink } from '@/components/dashboard/WatchingPage';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import type { WatchSummary } from '@/lib/api';
import { ReachedAlerts } from '@/components/dashboard/TodaySection';
import { CLOSED_VISIBLE_DAYS, REACHED_TTL_HOURS, checkFrequencyText, formatUtcMoment, freshReachedAlerts, splitWatching, type SetupAlert, type WatchingItem, type WatchJourney } from '@/lib/setups';

vi.mock('@clerk/clerk-react', () => ({ useAuth: () => ({ getToken: vi.fn(), isSignedIn: false }), useUser: () => ({ user: { id: 'u-1' } }) }));
vi.mock('@/hooks/useAnalyses', () => ({ useAnalyses: () => ({ analyses: [] }) }));
vi.mock('@/lib/push', () => ({ usePush: () => ({ devices: 0 }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
const track = vi.fn();
vi.mock('@/lib/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/analytics')>()),
  track: (...a: unknown[]) => track(...a),
}));
let watchingItems: WatchingItem[] = [];
let watchingState: { isLoading?: boolean; isError?: boolean } = {};
const refetch = vi.fn();
const seenMutate = vi.fn();
const followMutate = vi.fn();
const dismissMutate = vi.fn();
const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));
vi.mock('@/lib/setups', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/setups')>()),
  useWatching: () => ({ data: watchingState.isError || watchingState.isLoading ? undefined : { items: watchingItems }, isLoading: Boolean(watchingState.isLoading), isError: Boolean(watchingState.isError), refetch }),
  useAlertActions: () => ({ seen: { mutate: seenMutate } }),
  useSetupActions: () => ({ follow: { mutate: followMutate, isPending: false } }),
  useDismissWatching: () => ({ mutate: dismissMutate, isPending: false }),
  useSetupAlerts: () => ({ isFetched: true, data: { emailEnabled: true } }),
}));
vi.mock('@/components/dashboard/SetupsSection', () => ({
  default: ({ hiddenSetupIds }: { hiddenSetupIds: ReadonlySet<string> }) => <p data-testid="setups-list">{[...hiddenSetupIds].join(',')}</p>,
}));

const FUTURE = '2099-01-01T00:00:00.000Z';
// Datas relativas: Reached vence em 24h e Closed some depois de 3 dias (10/12/2026).
const PAST = new Date(Date.now() - 24 * 3_600_000).toISOString();
const RECENT = new Date(Date.now() - 3_600_000).toISOString();
const noJourney: WatchJourney = { priceReached: false, recheck: null, entered: null, end: null };
const item = (over: Partial<WatchingItem> = {}, w: Partial<WatchSummary> = {}): WatchingItem => ({
  analysisId: 'w1', symbol: 'XAUUSD', timeframe: '15m', createdAt: '2026-11-09T10:00:00Z',
  watch: { direction: 'long', level: 4180, invalidation: 4150, validForCandles: 12, expiresAt: FUTURE, outcome: 'pending', alertAvailable: true, setupId: 's1', ...w },
  lastPrice: 4200, checkedAt: '2026-11-09T13:50:00.000Z', checkIntervalMs: 300_000, marketClosed: false,
  alert: { id: 'al1', setupId: 's1', status: 'active', triggeredAt: null, seenAt: null }, journey: noJourney, ...over,
});
const page = (language = 'en') => {
  window.localStorage.setItem('tickrify-language', language);
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <LanguageProvider>
          <WatchingPage base="/dashboard" eyebrow={null} onStartAnalysis={vi.fn()} />
        </LanguageProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

afterEach(() => {
  cleanup();
  watchingItems = [];
  watchingState = {};
  refetch.mockClear();
  navigate.mockClear();
  seenMutate.mockClear();
  followMutate.mockClear();
  dismissMutate.mockClear();
  track.mockClear();
});

describe('Aba Watching', () => {
  it('carregando e erro (AppStates): nunca a frase de lista vazia; erro tem Try again', () => {
    watchingState = { isLoading: true };
    page();
    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.queryByTestId('watching-empty')).toBeNull();
    cleanup();
    watchingState = { isError: true };
    page();
    expect(screen.queryByTestId('watching-empty')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('This did not load');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('vazia: frase e botao de nova analise', () => {
    page();
    expect(screen.getByTestId('watching-empty').textContent).toContain('Nothing being watched right now');
  });

  it('vigiando: laranja, "Buy on pullback" com a zona, distancia, validade em UTC, alerta, ultimo check e Update with new chart', () => {
    watchingItems = [item()];
    page();
    const group = screen.getByTestId('watching-open');
    const row = within(group).getByTestId('watching-item');
    expect(row.getAttribute('data-state')).toBe('open');
    expect(row.textContent).toContain('XAUUSD 15m');
    expect(within(row).getByTestId('watch-plan-label').textContent).toBe('Buy on pullbackEntry zone $4,180.00Wait for price to reach the zone');
    expect(within(row).getByTestId('watch-status').dataset.status).toBe('waiting');
    expect(row.textContent).toContain('0.48% away ($20.00)');
    expect(row.textContent).toContain('Invalidation $4,150.00');
    expect(row.textContent).toContain(`Valid until ${formatUtcMoment(FUTURE, 'en-US')}`);
    expect(row.textContent).toContain('Alert: watching · Last checked 13:50 UTC · Checked every 5 minutes');
    expect(within(row).getByText('Waiting for price').parentElement?.querySelector('[aria-hidden="true"]')?.className).toContain('--signal-hold');
    expect(within(row).queryByTestId('watch-journey')).toBeNull();
    fireEvent.click(within(row).getByText('Update with new chart'));
    expect(navigate).toHaveBeenCalledWith('/dashboard/new?setup=s1');
    expect(seenMutate).not.toHaveBeenCalled();
  });

  it('preco chegou: no topo, marca visto e abre a reanalise com o alerta', () => {
    watchingItems = [
      item({ analysisId: 'w2' }),
      item({ alert: { id: 'al1', setupId: 's1', status: 'triggered', triggeredAt: RECENT, seenAt: null }, journey: { ...noJourney, priceReached: true } }),
    ];
    page();
    // Abas (09/12): com preco chegou, a aba Reached abre primeiro; Waiting mostra o resto.
    expect(screen.getByTestId('watching-tab-reached').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('watching-tab-reached').textContent).toBe('Reached1');
    expect(screen.getByTestId('watching-tab-waiting').textContent).toBe('Waiting1');
    expect(screen.queryByTestId('watching-open')).toBeNull();
    const row = within(screen.getByTestId('watching-reached')).getByTestId('watching-item');
    expect(row.getAttribute('data-state')).toBe('reached');
    expect(row.textContent).toContain('Alert: triggered');
    expect(within(row).getByTestId('watch-status').textContent).toBe('Plan active');
    expect(row.textContent).not.toContain('Wait for price');
    expect(screen.getByTestId('watching-reached').querySelector('[data-step="reached"]')).toBeTruthy();
    fireEvent.click(within(row).getByText('Update with new chart'));
    expect(seenMutate).toHaveBeenCalledWith('al1');
    expect(navigate).toHaveBeenCalledWith('/dashboard/new?setup=s1&alert=al1');
  });

  it('plano sem niveis gravados: so Wait, sem status nem zona', () => {
    watchingItems = [item({ alert: null }, { plan: null })];
    page();
    const row = screen.getByTestId('watching-item');
    expect(within(row).getByTestId('watch-plan-label').textContent).toBe('Wait');
    expect(within(row).queryByTestId('watch-status')).toBeNull();
    expect(within(row).queryByTestId('watch-outcome')).toBeNull();
  });

  it('venda em portugues: Venda no recuo, zona e Esperando o preco', () => {
    watchingItems = [item({}, { direction: 'short', zone: { low: 4180, high: 4185 } })];
    page('pt');
    const row = screen.getByTestId('watching-item');
    expect(within(row).getByTestId('watch-plan-label').textContent).toBe('Venda no recuoZona de entrada $4.180,00 a $4.185,00Espere o preço chegar na zona');
    expect(within(row).getByTestId('watch-status').textContent).toBe('Esperando o preço');
  });

  it('sem setup ainda: Update with new chart segue o setup e abre a reanalise dele', () => {
    watchingItems = [item({ alert: null }, { setupId: null })];
    page();
    fireEvent.click(screen.getByText('Update with new chart'));
    expect(followMutate).toHaveBeenCalledWith('w1', expect.anything());
    followMutate.mock.calls[0][1].onSuccess({ setup: { id: 's9' } });
    expect(navigate).toHaveBeenCalledWith('/dashboard/new?setup=s9');
  });

  it.each([
    ['reached', 'target', 2.1, 'WIN', 'Triggered and hit the target (+2.1 R)', 'target'],
    ['reached', 'invalidation', null, 'LOSS', 'Triggered and hit the stop', 'stopped'],
    ['reached', 'neither', null, 'TIMEOUT', 'Closed on time', 'neutral'],
    ['invalidated', null, null, 'INVALIDATED', 'Plan cancelled', 'neutral'],
    ['expired', null, null, 'MISSED', 'Price did not reach the zone', 'neutral'],
    ['expired', null, null, 'EXPIRED', 'Expired', 'neutral'],
    ['pending', null, null, null, 'Checking the result', 'checking'],
  ] as const)('encerrado %s/%s (%s): cor e rotulo da regra unica', (outcome, afterReach, targetR, trackOutcome, label, tone) => {
    watchingItems = [item({ alert: null }, { outcome, afterReach, targetR, trackOutcome, expiresAt: PAST })];
    page();
    const row = within(screen.getByTestId('watching-closed')).getByTestId('watching-item');
    expect(row.getAttribute('data-state')).toBe('closed');
    expect(screen.getByTestId('watch-outcome').getAttribute('data-tone')).toBe(tone);
    expect(row.textContent).toContain(label);
    expect(within(row).getByTestId('watch-plan-label').textContent).toBe('Buy on pullbackEntry zone $4,180.00');
    expect(row.textContent).not.toMatch(/\b(win|loss|profit|filled|hit rate|P&L)\b/i);
    expect(row.textContent).not.toContain('away');
    expect(within(row).queryByText('Update with new chart')).toBeNull();
    const pill = screen.getByTestId('watch-outcome').lastElementChild!.className;
    expect(pill).not.toContain('--signal-hold');
    expect(pill.includes('--signal-buy')).toBe(tone === 'target');
    expect(pill.includes('--signal-sell')).toBe(tone === 'stopped');
  });

  it.each([
    ['entered', { priceReached: true, recheck: { analysisId: 'n1', createdAt: '2026-11-09T14:00:00Z', signalState: 'ENTER_NOW' }, entered: { analysisId: 'n1' }, end: 'entered' }, ['watching', 'reached', 'rechecked', 'entered']],
    ['skipped', { priceReached: true, recheck: { analysisId: 'n1', createdAt: '2026-11-09T14:00:00Z', signalState: 'NO_TRADE' }, entered: null, end: 'skipped' }, ['watching', 'reached', 'rechecked', 'skipped']],
    ['invalidated', { ...noJourney, end: 'invalidated' }, ['watching', 'invalidated']],
    ['expired', { ...noJourney, end: 'expired' }, ['watching', 'expired']],
  ] as const)('jornada %s', (_name, journey, steps) => {
    watchingItems = [item({ alert: null, journey: journey as WatchJourney }, { expiresAt: PAST, outcome: 'reached', afterReach: 'target', targetR: 1.5 })];
    page();
    const list = screen.getByTestId('watch-journey');
    expect([...list.querySelectorAll('[data-step]')].map((n) => n.getAttribute('data-step'))).toEqual(steps);
    if (journey.recheck) {
      expect(within(list).getByText('Re-checked').getAttribute('href')).toBe('/dashboard/analysis/n1');
    }
    if (journey.end === 'entered') expect(within(list).getByText('Entered').getAttribute('href')).toBe('/dashboard/trades');
  });

  it('setups seguidos: o que ja aparece num WATCH nao repete', () => {
    watchingItems = [item(), item({ analysisId: 'w2', alert: null }, { setupId: 's2' })];
    page();
    expect(screen.getByTestId('setups-list').textContent).toBe('s1,s2');
  });

  it('frequencia de checagem', () => {
    const a = { everyMinute: 'Checked every minute', everyMinutes: 'Checked every {n} minutes', marketClosed: 'Market closed.' };
    expect(checkFrequencyText(a, { checkIntervalMs: 60_000 })).toBe('Checked every minute');
    expect(checkFrequencyText(a, { checkIntervalMs: null, marketClosed: true })).toBe('Market closed.');
  });

  it('nos 6 idiomas os textos vem traduzidos, sem travessao', () => {
    for (const [language, title, recheck] of [
      ['pt', 'Vigiando', 'Atualizar com novo gráfico'], ['en', 'Watching', 'Update with new chart'], ['es', 'Vigilando', 'Actualizar con nuevo gráfico'],
      ['fr', 'Sous surveillance', 'Mettre à jour avec un nouveau graphique'], ['de', 'Beobachtet', 'Mit neuem Chart aktualisieren'], ['ja', '監視中', '新しいチャートで更新'],
    ]) {
      watchingItems = [item(), item({ analysisId: 'w3', alert: null }, { expiresAt: PAST, outcome: 'expired' })];
      const { container } = page(language);
      expect(container.textContent).toContain(title);
      expect(container.textContent).toContain(recheck);
      expect(container.textContent).not.toMatch(/[—–]/);
      cleanup();
    }
  });
});

describe('WatchingLink (My Trades e Diario)', () => {
  const link = () => render(<MemoryRouter><LanguageProvider><WatchingLink /></LanguageProvider></MemoryRouter>);
  it('conta so o que ainda vale ou pede revisao; sem nada, some', () => {
    window.localStorage.setItem('tickrify-language', 'en');
    watchingItems = [item({ alert: null }, { expiresAt: PAST, outcome: 'expired' })];
    link();
    expect(screen.queryByTestId('watching-link')).toBeNull();
    cleanup();
    watchingItems = [item(), item({ analysisId: 'w2' })];
    link();
    expect(screen.getByTestId('watching-link').textContent).toBe('2 setups being watched');
    expect(screen.getByRole('link').getAttribute('href')).toBe('/dashboard/watching');
    cleanup();
    watchingItems = [item()];
    link();
    expect(screen.getByTestId('watching-link').textContent).toBe('1 setup being watched');
  });
});

describe('Esquecer no Vigiando', () => {
  it('o X de uma linha esquece so ela', () => {
    watchingItems = [item(), item({ analysisId: 'w2' })];
    page();
    fireEvent.click(screen.getAllByRole('button', { name: 'Forget XAUUSD' })[1]);
    expect(dismissMutate).toHaveBeenCalledWith(['w2'], expect.anything());
    expect(track).toHaveBeenCalledWith('watch_dismiss_clicked', { count: 1, surface: 'open' });
  });

  it('Clear all no Preco chegou esquece todas de uma vez; com uma linha so, nao aparece', () => {
    const reached = (id: string) => item({ analysisId: id, alert: { id: `al-${id}`, setupId: 's1', status: 'triggered', triggeredAt: RECENT, seenAt: null } });
    watchingItems = [reached('r1'), reached('r2'), item({ analysisId: 'o1' })];
    page();
    fireEvent.click(screen.getByTestId('watching-reached-clear'));
    expect(dismissMutate).toHaveBeenCalledWith(['r1', 'r2'], expect.anything());
    cleanup();
    watchingItems = [reached('r1')];
    page();
    expect(screen.queryByTestId('watching-reached-clear')).toBeNull();
  });
});

describe('Vigiando sem coisa velha (Reached vence, Closed por 3 dias)', () => {
  const H = 3_600_000;
  const ago = (hours: number) => new Date(Date.now() - hours * H).toISOString();
  const triggered = (id: string, hours: number, w: Partial<WatchSummary> = {}) =>
    item({ analysisId: id, alert: { id: `al-${id}`, setupId: 's1', status: 'triggered', triggeredAt: ago(hours), seenAt: null }, journey: { ...noJourney, priceReached: true } }, w);
  const alertOf = (x: WatchingItem): SetupAlert => ({
    id: x.alert!.id, setupId: 's1', analysisId: x.analysisId, symbol: 'XAUUSD', timeframe: '15m', level: 4180, label: 'entry', side: 'below',
    status: 'triggered', createdAt: ago(30), triggeredAt: x.alert!.triggeredAt, triggerPrice: 4180, seenAt: null, lastPrice: 4181, checkedAt: ago(0),
  });
  const tabs = () => ['waiting', 'reached', 'closed'].map((id) => screen.getByTestId(`watching-tab-${id}`).textContent);

  it('constantes nomeadas', () => {
    expect(REACHED_TTL_HOURS).toBe(24);
    expect(CLOSED_VISIBLE_DAYS).toBe(3);
  });

  it('Reached com 23h aparece e conta; com 25h vai para Closed e nao conta', () => {
    watchingItems = [triggered('r23', 23), triggered('r25', 25)];
    page();
    expect(tabs()).toEqual(['Waiting', 'Reached1', 'Closed1']);
    expect(within(screen.getByTestId('watching-reached')).getAllByTestId('watching-item')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('watching-tab-closed'));
    const row = within(screen.getByTestId('watching-closed')).getByTestId('watching-item');
    expect(row.getAttribute('data-state')).toBe('closed');
    expect(screen.queryByText('Update with new chart')).toBeNull();
  });

  it('Reached com a validade do nivel vencida vai para Closed antes das 24h', () => {
    watchingItems = [triggered('exp', 1, { expiresAt: ago(0.5) })];
    page();
    expect(tabs()).toEqual(['Waiting', 'Reached', 'Closed1']);
  });

  it('Closed com 2 dias aparece; com 4 dias some do Vigiando (sem apagar nada)', () => {
    watchingItems = [
      item({ analysisId: 'c2', alert: null }, { expiresAt: ago(48), outcome: 'expired' }),
      item({ analysisId: 'c4', alert: null }, { expiresAt: ago(96), outcome: 'expired' }),
    ];
    page();
    expect(tabs()).toEqual(['Waiting', 'Reached', 'Closed1']);
    expect(dismissMutate).not.toHaveBeenCalled();
  });

  it('contador, card do inicio e aba Reached batem', () => {
    watchingItems = [triggered('a', 2), triggered('b', 23), triggered('c', 25), triggered('d', 3, { expiresAt: ago(1) })];
    const alerts = watchingItems.map(alertOf);
    const reachedTab = splitWatching(watchingItems).reached.length;
    expect(reachedTab).toBe(2);
    expect(freshReachedAlerts(alerts, watchingItems)).toHaveLength(reachedTab);
    window.localStorage.setItem('tickrify-language', 'en');
    // O card do inicio le a lista do Vigiando pelo mesmo cache (useWatching real dentro de lib/setups).
    const client = new QueryClient();
    client.setQueryData(['setups', 'watching'], { items: watchingItems });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <LanguageProvider>
            <ReachedAlerts base="/dashboard" alerts={{ paused: false, pausedSymbol: null, items: alerts, emailEnabled: false }} />
          </LanguageProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('reached-card').querySelector('h2')?.textContent).toBe('Price reached (2)');
    cleanup();
    page();
    expect(screen.getByTestId('watching-tab-reached').textContent).toBe('Reached2');
  });
});
