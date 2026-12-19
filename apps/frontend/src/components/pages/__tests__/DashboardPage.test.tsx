import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { PointerEventsCheckLevel } from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import DashboardPage from '@/components/pages/DashboardPage';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { getTranslations, LANGUAGES } from '@/lib/i18n';

const mockUseUser = vi.fn();
const mockUseAuth = vi.fn();
const mockUseAPIClient = vi.fn();
const mockUseAnalysisLimit = vi.fn();
const mockUseIncrementAnalysis = vi.fn();
const mockUseTicks = vi.fn();
const mockToast = vi.fn();
const mockTrack = vi.fn();

vi.mock('@clerk/clerk-react', () => ({
  useUser: () => mockUseUser(),
  useAuth: () => mockUseAuth(),
  UserButton: () => <div>UserButton</div>,
}));

vi.mock('@/lib/api', () => ({
  APIError: class MockAPIError extends Error {
    status: number;
    code?: string;
    cause?: unknown;

    constructor(message: string, status: number, code?: string, cause?: unknown) {
      super(message);
      this.name = 'APIError';
      this.status = status;
      this.code = code;
      this.cause = cause;
    }
  },
  useAPIClient: () => mockUseAPIClient(),
  displayAsset: (symbol: string | null | undefined) => String(symbol || '').replace(/^[A-Za-z0-9_]+:/, '') || 'N/A',
  tradeQueryKey: (analysisId: string) => ['trade', analysisId],
  buildApiUrl: (path: string) => `https://api.test${path}`,
  isFreeQuotaExhausted: (error: unknown) =>
    Boolean(error) && (error as { status?: number }).status === 402 && (error as { code?: string }).code === 'free_quota_exhausted',
}));

vi.mock('@/lib/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/analytics')>()),
  track: (...args: unknown[]) => mockTrack(...args),
}));

vi.mock('@/hooks/useAnalysisLimit', async (importOriginal) => ({
  freePlanNoticeText: (await importOriginal<typeof import('@/hooks/useAnalysisLimit')>()).freePlanNoticeText,
  useAnalysisLimit: () => mockUseAnalysisLimit(),
  useIncrementAnalysis: () => mockUseIncrementAnalysis(),
}));

vi.mock('@/hooks/useTicks', () => ({
  useTicks: () => mockUseTicks(),
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

const mockGetSubscription = vi.fn();
const mockOpenBillingPortal = vi.fn();
vi.mock('@/lib/stripe', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/stripe')>()),
  createCheckoutSession: vi.fn(),
  getSubscription: (...args: unknown[]) => mockGetSubscription(...args),
  openBillingPortal: (...args: unknown[]) => mockOpenBillingPortal(...args),
}));

vi.mock('@/components/dashboard/NewAnalysis', () => ({
  default: ({ onStartAnalysis }: { onStartAnalysis: (imageUrl?: string | null, imageFile?: File | null) => Promise<void> }) => (
    <div>
      <button onClick={() => void onStartAnalysis('data:image/png;base64,AAA', null)}>start-with-image</button>
      <button onClick={() => void onStartAnalysis(null, null)}>start-without-image</button>
    </div>
  ),
}));

vi.mock('@/components/dashboard/AnalysisLoading', () => ({
  default: () => <div>Analysis loading</div>,
}));

vi.mock('@/components/dashboard/AnalysisResult', () => ({
  default: ({ sample, favorite, leftFooter }: { sample?: boolean; favorite?: { on: boolean; toggle: () => void } | null; leftFooter?: import('react').ReactNode }) => (
    <div>
      {sample ? 'Analysis result (sample)' : 'Analysis result'}
      {favorite ? <button type="button" data-testid="favorite-button" aria-pressed={favorite.on} onClick={favorite.toggle}>save</button> : null}
      {leftFooter}
    </div>
  ),
}));

// Exemplos minimos: o teste confere o fluxo, nao o texto do motor.
vi.mock('@/lib/sample-analyses', () => {
  const make = (kind: string, recommendation: string, symbol: string) => ({
    kind,
    analysis: {
      id: `sample-${kind}`,
      status: 'completed',
      recommendation,
      createdAt: '2026-09-01T12:00:00.000Z',
      fullResponse: { analysis: { symbol, timeframe: '1H' } },
    },
    after: { headline: `after ${kind}`, detail: 'detail' },
  });
  return {
    SAMPLE_ANALYSES: [make('bullish', 'BUY', 'BTCUSDT'), make('bearish', 'SELL', 'ETHUSDT'), make('neutral', 'WAIT', 'SOLUSDT')],
  };
});

vi.mock('@/components/dashboard/MyTrades', () => ({
  default: () => <div>My trades</div>,
}));

vi.mock('@/components/dashboard/JournalCalendar', () => ({
  default: () => <div>Journal</div>,
}));

vi.mock('@/components/dashboard/AnalysisCounter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/dashboard/AnalysisCounter')>()),
  default: () => <div>Analysis counter</div>,
}));

vi.mock('@/components/pricing/PricingCards', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/pricing/PricingCards')>()),
  PricingCards: () => <div>Pricing cards</div>,
}));

/**
 * Fábrica do apiClient falso.
 *
 * Existe porque os testes montavam o objeto na mão em cada caso: quando o
 * DashboardPage passou a chamar `syncUserProfile`, dois testes quebraram com
 * "is not a function" e o motivo não tinha nada a ver com o que eles testam.
 * Método novo no cliente entra AQUI, num lugar só.
 */
function makeApiClient(overrides: Record<string, unknown> = {}) {
  return {
    createAnalysis: vi.fn(),
    getAnalysis: vi.fn(),
    listAnalyses: vi.fn().mockResolvedValue([]),
    getAnalysisUsage: vi.fn(),
    setOutcome: vi.fn().mockResolvedValue(undefined),
    syncUserProfile: vi.fn().mockResolvedValue(undefined),
    getStrategy: vi.fn().mockResolvedValue({ profile: null, paid: false }),
    waitForAnalysisCompletion: vi.fn().mockResolvedValue({ status: 'completed' }),
    // Estado da operacao: sem operacao aberta, o fluxo de sempre.
    listOpenTrades: vi.fn().mockResolvedValue({ trades: [] }),
    matchTrade: vi.fn().mockResolvedValue({ symbol: null, recent: [] }),
    getTrade: vi.fn().mockRejectedValue(new Error('not tracked in this test')),
    // "Ask about this analysis" tem teste proprio; aqui a caixa fica escondida.
    listQuestions: vi.fn().mockRejectedValue(new Error('not tested here')),
    askQuestion: vi.fn(),
    ...overrides,
  };
}

/** Mostra a URL atual e faz o papel do botao voltar do navegador. */
function RouterProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="pathname">{location.pathname}</output>
      <button type="button" onClick={() => navigate(-1)}>browser-back</button>
    </>
  );
}

function renderDashboard(path = '/dashboard') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <LanguageProvider>
        <MemoryRouter initialEntries={[path]}>
          <DashboardPage />
          <RouterProbe />
        </MemoryRouter>
      </LanguageProvider>
    </QueryClientProvider>,
  );
}

const currentPath = () => screen.getByTestId('pathname').textContent;

/**
 * Consultas por papel e nome SO dentro do `<main>`.
 * `*ByRole` com `name` calcula o nome acessivel de cada candidato do escopo, e no
 * jsdom cada calculo chama `getComputedStyle` (~0,5 ms por elemento, contando a
 * folha de estilo padrao do proprio jsdom). Na tela inteira (barra lateral, ilha
 * do celular e conteudo), e repetido a cada mutacao do DOM enquanto um `findBy`
 * espera, isso deixava o arquivo com ~15 s e estourando o prazo com a suite em
 * paralelo. O `<main>` e relido a cada chamada: ele e trocado enquanto o painel monta.
 */
function mainNow() {
  const main = document.querySelector<HTMLElement>('main');
  if (!main) throw new Error('painel ainda nao montou');
  return within(main);
}

/**
 * O jsdom deste arquivo nao carrega CSS (classes do Tailwind nao viram estilo) e o
 * app nao usa `pointer-events` inline: a checagem de `pointer-events` do user-event
 * nunca acharia nada, so chamava `getComputedStyle` no alvo e em cada ancestral a
 * cada clique.
 */
function setupUser() {
  return userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
}

type MainRole = 'button' | 'link';

/** Como `findByRole`, so no `<main>`. */
function findInMain(role: MainRole, name: string | RegExp, timeout?: number) {
  return waitFor(() => mainNow().getByRole(role, { name }), timeout ? { timeout } : undefined);
}

/** Como `findAllByRole(...)[0]`, so no `<main>`. */
function mainButton(name: string) {
  return waitFor(() => mainNow().getAllByRole('button', { name })[0]);
}

describe('DashboardPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Idioma determinístico (pt) para os rótulos de navegação no teste.
    window.localStorage.setItem('tickrify-language', 'pt');
    mockUseUser.mockReturnValue({ user: { id: 'default-user' } });
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free' });
    mockUseIncrementAnalysis.mockReturnValue(vi.fn());
    mockUseTicks.mockReturnValue({
      balance: 0,
      refetch: vi.fn(),
      history: [],
      loadingBalance: false,
    });
    mockUseAuth.mockReturnValue({ getToken: vi.fn().mockResolvedValue('token') });
    mockGetSubscription.mockReset().mockResolvedValue(null);
    mockOpenBillingPortal.mockReset();
    mockUseAPIClient.mockReturnValue(makeApiClient());
    // Setups (12/10/2026) buscam por fetch proprio: fora do ar por padrao,
    // a secao some e o resto do painel e o de sempre.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({}) }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    // Sem config do Vitest (globals: false) a Testing Library NAO desmonta a
    // tela sozinha entre testes: os paineis se empilhavam e o clique em
    // "Nova Analise"[0] caia no painel do teste ANTERIOR.
    cleanup();
    vi.useRealTimers();
  });

  it('renderiza estado de loading durante análise em modo demo', async () => {
    const user = setupUser();

    mockUseUser.mockReturnValue({ user: null });

    renderDashboard();

    // O dashboard abre na home; navega para "Nova Análise" antes de enviar.
    await user.click(await mainButton('Nova Análise'));
    await user.click(screen.getByText('start-with-image'));

    expect(screen.getByText('Analysis loading')).toBeTruthy();
  });

  it('inicio: bloco Today no topo, sem KPIs, quadro semanal nem lista de recentes (27/10/2026)', async () => {
    mockUseUser.mockReturnValue({
      user: { id: 'user-1' },
    });

    const listAnalyses = vi.fn().mockResolvedValue([
      {
        id: 'analysis-1',
        status: 'completed',
        symbol: 'BTCUSD',
        timeframe: '1H',
        recommendation: 'BUY',
        bias: 'bullish',
        createdAt: new Date().toISOString(),
      },
    ]);

    mockUseAPIClient.mockReturnValue(makeApiClient({ listAnalyses }));

    renderDashboard();

    // Este arquivo roda em portugues (idioma do navegador do teste).
    expect(await screen.findByRole('region', { name: 'Hoje' }, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByText('Últimas Análises')).toBeNull();
    expect(screen.queryByText('Planos de trade')).toBeNull();
    expect(screen.queryByText('Insight da semana')).toBeNull();
    expect(screen.queryByText('Ao vivo')).toBeNull();
    expect(listAnalyses).toHaveBeenCalledWith(40, null);
  });

  it('inicio: espelho na coluna da esquerda, Hoje e recap na da direita; esqueleto no lugar e nada acima se move quando chegam (07/12/2026)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-03T12:00:00Z')); // dentro dos 7 dias do recap
    try {
      mockUseUser.mockReturnValue({ user: { id: 'user-1' } });
      let mirror!: (value: unknown) => void;
      let recap!: (value: unknown) => void;
      mockUseAPIClient.mockReturnValue(makeApiClient({
        listAnalyses: vi.fn().mockResolvedValue([{ id: 'analysis-1', status: 'completed', symbol: 'BTCUSD', timeframe: '1H', recommendation: 'BUY', bias: 'bullish', createdAt: new Date().toISOString() }]),
        getTradeMirror: vi.fn(() => new Promise(resolve => { mirror = resolve; })),
        getMonthlyRecap: vi.fn(() => new Promise(resolve => { recap = resolve; })),
      }));
      renderDashboard();
      // Duas colunas (visual de 07/12/2026): esquerda tem o espelho (ou esqueleto),
      // direita tem Hoje e depois o recap (ou esqueleto). No celular a direita vem primeiro (order-first).
      const order = () => [...document.querySelectorAll('section[aria-label="Hoje"], [data-testid^="mirror"], [data-testid^="recap"]')]
        .map(el => (el.getAttribute('aria-label') === 'Hoje' ? 'today' : el.getAttribute('data-testid')!))
        .filter(id => ['today', 'mirror', 'mirror-skeleton', 'recap', 'recap-skeleton'].includes(id));
      await waitFor(() => expect(order()).toEqual(['mirror-skeleton', 'today', 'recap-skeleton']), { timeout: 3000 });

      await act(async () => {
        mirror({ closed: 2, minSample: 5, bestContext: null, contextMissing: 3, costlyHabit: null, habitMissing: 8 });
        recap({ recap: null });
      });
      // Recap sem nada some; o espelho ocupa o lugar do esqueleto, na mesma coluna.
      await waitFor(() => expect(order()).toEqual(['mirror', 'today']));
      const today = screen.getByRole('region', { name: 'Hoje' });
      expect(today.closest('.order-first')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Save: analise antiga ja favorita abre como salva e so desfavorita com clique (08/12/2026)', async () => {
    const user = setupUser();
    const setFavorite = vi.fn().mockResolvedValue({ id: 'old-fav', isFavorite: false });
    mockUseAPIClient.mockReturnValue(makeApiClient({
      // Fora da lista das 40 recentes: o estado vem so da analise aberta.
      listAnalyses: vi.fn().mockResolvedValue([]),
      getAnalysis: vi.fn().mockResolvedValue({ id: 'old-fav', status: 'completed', recommendation: 'BUY', isFavorite: true, createdAt: '2026-08-01T10:00:00Z' }),
      setFavorite,
    }));
    renderDashboard('/dashboard/analysis/old-fav');
    const save = await screen.findByTestId('favorite-button');
    await waitFor(() => expect(save.getAttribute('aria-pressed')).toBe('true'));
    expect(setFavorite).not.toHaveBeenCalled();
    await user.click(save);
    expect(setFavorite).toHaveBeenCalledWith('old-fav', false);
    expect(screen.getByTestId('favorite-button').getAttribute('aria-pressed')).toBe('false');
  });

  it('trata erro de upload quando nenhuma imagem é enviada', async () => {
    const user = setupUser();

    mockUseUser.mockReturnValue({
      user: { id: 'user-1' },
    });

    renderDashboard();

    await user.click(await mainButton('Nova Análise'));
    await user.click(screen.getAllByText('start-without-image')[0]);

    expect(
      await screen.findByText('Por favor, faça upload de uma imagem de gráfico.'),
    ).toBeTruthy();
  });

  it('registra falha de processamento sem code unknown nem mensagem privada', async () => {
    const user = setupUser();
    mockUseAPIClient.mockReturnValue(makeApiClient({
      createAnalysis: vi.fn().mockResolvedValue({ id: 'analysis-failed', status: 'pending' }),
      waitForAnalysisCompletion: vi.fn().mockResolvedValue({
        id: 'analysis-failed',
        status: 'failed',
        errorMessage: 'Detalhe privado da falha',
      }),
    }));

    renderDashboard();
    await user.click(await mainButton('Nova Análise'));
    await user.click(screen.getAllByText('start-with-image')[0]);

    await waitFor(() => {
      expect(mockTrack).toHaveBeenCalledWith('analysis_failed', expect.objectContaining({
        code: 'processing_failed_unclassified',
        stage: 'processing',
      }));
    });
    const event = mockTrack.mock.calls.find(([name]) => name === 'analysis_failed')?.[1];
    expect(JSON.stringify(event)).not.toContain('Detalhe privado');
  });

  it('falha de rede envia código estável sem mensagem privada e mostra mensagem clara na tela', async () => {
    const user = setupUser();
    const { APIError } = await import('@/lib/api');

    mockUseUser.mockReturnValue({ user: { id: 'user-1' } });
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 0, remaining: 3, isUnlimited: false, isLoading: false });
    const createAnalysis = vi.fn().mockRejectedValue(
      new APIError('mensagem tecnica com VITE_API_URL', 0, 'network_error', new TypeError('Failed to fetch')),
    );
    mockUseAPIClient.mockReturnValue(makeApiClient({ createAnalysis }));

    renderDashboard();

    await user.click(await mainButton('Nova Análise'));
    await user.click(screen.getAllByText('start-with-image')[0]);

    expect(
      await screen.findByText('Não foi possível conectar ao Tickrify. Confira sua internet e tente novamente.'),
    ).toBeTruthy();
    expect(screen.queryByText(/VITE_API_URL/)).toBeNull();

    const failed = mockTrack.mock.calls.find(([event]) => event === 'analysis_failed');
    expect(failed?.[1]).toMatchObject({ code: 'network_error', stage: 'request', analysisType: 'quick' });
    expect(failed?.[1].errorMessage).toBeUndefined();
    expect(typeof failed?.[1].durationMs).toBe('number');
  });

  it('falha de token mostra a mensagem de sessão sem enviar o erro bruto à telemetria', async () => {
    const user = setupUser();
    const { APIError } = await import('@/lib/api');

    mockUseUser.mockReturnValue({ user: { id: 'user-1' } });
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 0, remaining: 3, isUnlimited: false, isLoading: false });
    const createAnalysis = vi.fn().mockRejectedValue(
      new APIError('token', 0, 'auth_token_failed', new Error('x'.repeat(500))),
    );
    mockUseAPIClient.mockReturnValue(makeApiClient({ createAnalysis }));

    renderDashboard();

    await user.click(await mainButton('Nova Análise'));
    await user.click(screen.getAllByText('start-with-image')[0]);

    expect(await screen.findByText(/Não conseguimos confirmar sua sessão/)).toBeTruthy();

    const failed = mockTrack.mock.calls.find(([event]) => event === 'analysis_failed');
    expect(failed?.[1]).toMatchObject({ code: 'auth_token_failed', stage: 'request' });
    expect(failed?.[1].errorMessage).toBeUndefined();
  });

  it('atualizar setup: o envio de sempre leva o setupId e conta clique e envio separados', async () => {
    const user = setupUser();
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      String(url).includes('/api/setups/setup-aaaaaaaa')
        ? {
            ok: true,
            status: 200,
            json: async () => ({
              setup: {
                id: 'setup-aaaaaaaa', status: 'tracking', symbol: 'EURUSD', timeframe: '1H', rootAnalysisId: 'analysis00001',
                createdAt: '2026-10-10T10:00:00.000Z', lastAnalysisAt: '2026-10-10T10:00:00.000Z',
              },
              versions: [],
              nextCursor: null,
            }),
          }
        : { ok: false, status: 503, json: async () => ({}) },
    ));
    mockUseUser.mockReturnValue({ user: { id: 'user-1' } });
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 0, remaining: 3, isUnlimited: false, isLoading: false });
    const createAnalysis = vi.fn().mockResolvedValue({ id: 'analysis00002', status: 'pending' });
    mockUseAPIClient.mockReturnValue(
      makeApiClient({ createAnalysis, waitForAnalysisCompletion: vi.fn().mockResolvedValue({ id: 'analysis00002', status: 'completed' }) }),
    );

    renderDashboard('/dashboard/new?setup=setup-aaaaaaaa');
    // O envio so leva o setup depois de confirmar que ele ainda e acompanhado.
    await waitFor(() => expect((fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.some(([u]) => String(u).includes('/api/setups/setup-aaaaaaaa'))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await user.click(screen.getAllByText('start-with-image')[0]);

    await waitFor(() => expect(createAnalysis).toHaveBeenCalledWith(expect.objectContaining({ setupId: 'setup-aaaaaaaa' })));
    expect(mockTrack).toHaveBeenCalledWith('setup_update_submitted', { setupId: 'setup-aaaaaaaa' });
    expect(await screen.findByText('Analysis result')).toBeTruthy();
  });

  it('nova analise sem setup na URL nao manda setupId', async () => {
    const user = setupUser();
    mockUseUser.mockReturnValue({ user: { id: 'user-1' } });
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 0, remaining: 3, isUnlimited: false, isLoading: false });
    const createAnalysis = vi.fn().mockResolvedValue({ id: 'analysis00002', status: 'pending' });
    mockUseAPIClient.mockReturnValue(makeApiClient({ createAnalysis }));

    renderDashboard('/dashboard/new');
    await user.click((await screen.findAllByText('start-with-image'))[0]);

    await waitFor(() => expect(createAnalysis).toHaveBeenCalled());
    expect(createAnalysis.mock.calls[0][0].setupId).toBeUndefined();
    expect(mockTrack.mock.calls.some(([event]) => event === 'setup_update_submitted')).toBe(false);
  });

  // Operacao aberta (19/12/2026): nunca segura a analise; so uma faixa no resultado,
  // e so para operacao do mesmo ativo aberta ha menos de 8 h.
  const HOUR = 60 * 60 * 1000;
  const openTrade = (hoursAgo: number, symbol = 'FX:XAUUSD') => ({
    analysisId: 'analysis-gold', status: 'in_trade', symbol, timeframe: '1H', direction: 'BUY',
    since: new Date(Date.now() - hoursAgo * HOUR).toISOString(), updatedAt: new Date().toISOString(),
  });
  const goldResult = { id: 'analysis-new01', status: 'completed', recommendation: 'SELL', symbol: 'XAUUSD', timeframe: '15m' };

  async function analyzeWithOpenTrade(trade: ReturnType<typeof openTrade>, extra: Record<string, unknown> = {}) {
    const user = setupUser();
    mockUseUser.mockReturnValue({ user: { id: 'user-1' } });
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 0, remaining: 3, isUnlimited: false, isLoading: false });
    const createAnalysis = vi.fn().mockResolvedValue({ id: goldResult.id, status: 'pending' });
    const matchTrade = vi.fn().mockResolvedValue({ symbol: 'XAUUSD', recent: [] });
    const listOpenTrades = vi.fn().mockResolvedValue({ trades: [trade] });
    mockUseAPIClient.mockReturnValue(makeApiClient({
      createAnalysis,
      matchTrade,
      listOpenTrades,
      waitForAnalysisCompletion: vi.fn().mockResolvedValue(goldResult),
      getAnalysis: vi.fn().mockResolvedValue(goldResult),
      ...extra,
    }));
    renderDashboard('/dashboard/new');
    await waitFor(() => expect(listOpenTrades).toHaveBeenCalled());
    await user.click((await screen.findAllByText('start-with-image'))[0]);
    // A analise sai na hora: nenhuma pergunta antes, nenhuma leitura do ativo.
    await waitFor(() => expect(createAnalysis).toHaveBeenCalledTimes(1));
    expect(matchTrade).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    await screen.findByText('Analysis result');
    return { user, createAnalysis };
  }

  it('operacao do mesmo ativo aberta ha menos de 8 h: analisa direto e mostra a faixa no resultado', async () => {
    window.localStorage.removeItem('tickrify_open_trade_banner_dismissed');
    const checkTrade = vi.fn().mockResolvedValue({ result: {}, view: { analysisId: 'analysis-gold' } });
    const { user } = await analyzeWithOpenTrade(openTrade(2), { checkTrade });
    expect(await screen.findByText('Você tem uma operação aberta em XAUUSD.')).toBeTruthy();
    expect(mockTrack).toHaveBeenCalledWith('open_trade_banner_shown', { canCheck: true });
    // Conferir usa o print desta analise no modo gerenciamento da operacao.
    await user.click(await findInMain('button', 'Conferir com este gráfico'));
    await waitFor(() => expect(checkTrade).toHaveBeenCalledWith('analysis-gold', expect.objectContaining({ base64Image: 'data:image/png;base64,AAA', userLanguage: 'pt' })));
  });

  it('operacao do mesmo ativo aberta ha mais de 8 h: nao pergunta nada', async () => {
    await analyzeWithOpenTrade(openTrade(9));
    expect(screen.queryByTestId('open-trade-banner')).toBeNull();
  });

  it('operacao aberta de outro ativo: nao pergunta nada', async () => {
    await analyzeWithOpenTrade(openTrade(1, 'EURUSD'));
    expect(screen.queryByTestId('open-trade-banner')).toBeNull();
  });

  it('faixa fechada nao volta para a mesma operacao', async () => {
    window.localStorage.removeItem('tickrify_open_trade_banner_dismissed');
    const { user } = await analyzeWithOpenTrade(openTrade(1));
    await user.click(await findInMain('button', 'Fechar aviso'));
    await waitFor(() => expect(screen.queryByTestId('open-trade-banner')).toBeNull());
    expect(JSON.parse(window.localStorage.getItem('tickrify_open_trade_banner_dismissed') || '[]')).toEqual(['analysis-gold']);
    expect(mockTrack).toHaveBeenCalledWith('open_trade_banner_choice', { choice: 'dismiss' });
    cleanup();
    await analyzeWithOpenTrade(openTrade(1));
    expect(screen.queryByTestId('open-trade-banner')).toBeNull();
    window.localStorage.removeItem('tickrify_open_trade_banner_dismissed');
  });

  it('"Ja encerrei" grava o fim da operacao sem mexer na analise nova', async () => {
    window.localStorage.removeItem('tickrify_open_trade_banner_dismissed');
    const markTrade = vi.fn().mockResolvedValue({});
    const { user, createAnalysis } = await analyzeWithOpenTrade(openTrade(1), { markTrade });
    await user.click(await findInMain('button', 'Já encerrei'));
    await user.click(await findInMain('button', 'Salvar'));
    await waitFor(() => expect(markTrade).toHaveBeenCalledWith('analysis-gold', { status: 'closed', closeReason: 'manual' }));
    expect(createAnalysis).toHaveBeenCalledTimes(1);
  });

  const recentGold = { analysisId: 'analysis-recent', symbol: 'FX:XAUUSD', timeframe: '15m', createdAt: '2026-12-01T21:52:00.000Z', signalState: 'WATCH' };
  const recentListed = () => ({ id: 'analysis-recent', status: 'completed', symbol: 'XAUUSD', timeframe: '15m', recommendation: 'WAIT', createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString() });

  it('analise do mesmo ativo ha pouco: oferece atualizar e envia como versao nova do setup dela', async () => {
    const user = setupUser();
    mockUseUser.mockReturnValue({ user: { id: 'user-1' } });
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 0, remaining: 3, isUnlimited: false, isLoading: false });
    const createAnalysis = vi.fn().mockResolvedValue({ id: 'analysis00005', status: 'pending' });
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) =>
      String(input).endsWith('/api/setups') && init?.method === 'POST'
        ? { ok: true, status: 200, json: async () => ({ setup: { id: 'setup-recent0001' } }) }
        : { ok: false, status: 503, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    mockUseAPIClient.mockReturnValue(makeApiClient({
      createAnalysis,
      listAnalyses: vi.fn().mockResolvedValue([recentListed()]),
      matchTrade: vi.fn().mockResolvedValue({ symbol: 'XAUUSD', recent: [recentGold] }),
    }));

    renderDashboard('/dashboard/new');
    await user.click((await screen.findAllByText('start-with-image'))[0]);
    expect(await screen.findByText(/^Você analisou XAUUSD 15m às .+\. Este gráfico é continuação\?$/)).toBeTruthy();
    await user.click(mainNow().getByRole('button', { name: 'Atualizar essa análise' }));
    await waitFor(() => expect(createAnalysis).toHaveBeenCalledWith(expect.objectContaining({ setupId: 'setup-recent0001' })));
    const follow = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith('/api/setups') && init?.method === 'POST');
    expect(JSON.parse(String(follow?.[1]?.body))).toEqual({ analysisId: 'analysis-recent' });
  });

  it('analise recente: "Nao, analise nova" segue direto, sem setup', async () => {
    const user = setupUser();
    mockUseUser.mockReturnValue({ user: { id: 'user-1' } });
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 0, remaining: 3, isUnlimited: false, isLoading: false });
    const createAnalysis = vi.fn().mockResolvedValue({ id: 'analysis00006', status: 'pending' });
    mockUseAPIClient.mockReturnValue(makeApiClient({
      createAnalysis,
      listAnalyses: vi.fn().mockResolvedValue([recentListed()]),
      matchTrade: vi.fn().mockResolvedValue({ symbol: 'XAUUSD', recent: [recentGold] }),
    }));
    renderDashboard('/dashboard/new');
    await user.click((await screen.findAllByText('start-with-image'))[0]);
    await user.click(await findInMain('button', 'Não, análise nova'));
    await waitFor(() => expect(createAnalysis).toHaveBeenCalledTimes(1));
    expect(createAnalysis.mock.calls[0][0].setupId).toBeUndefined();
    expect(screen.queryByText(/continua aberta/)).toBeNull();
  });

  it('seguir o setup falhou: avisa e envia como analise nova', async () => {
    const user = setupUser();
    mockUseUser.mockReturnValue({ user: { id: 'user-1' } });
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 0, remaining: 3, isUnlimited: false, isLoading: false });
    const createAnalysis = vi.fn().mockResolvedValue({ id: 'analysis00007', status: 'pending' });
    mockUseAPIClient.mockReturnValue(makeApiClient({
      createAnalysis,
      listAnalyses: vi.fn().mockResolvedValue([recentListed()]),
      matchTrade: vi.fn().mockResolvedValue({ symbol: 'XAUUSD', recent: [recentGold] }),
    }));
    renderDashboard('/dashboard/new');
    await user.click((await screen.findAllByText('start-with-image'))[0]);
    await user.click(await findInMain('button', 'Atualizar essa análise'));
    await waitFor(() => expect(createAnalysis).toHaveBeenCalledTimes(1));
    expect(createAnalysis.mock.calls[0][0].setupId).toBeUndefined();
  });

  it('sem operacao aberta e sem analise recente conhecida: nem pergunta ao servidor', async () => {
    const user = setupUser();
    mockUseUser.mockReturnValue({ user: { id: 'user-1' } });
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 0, remaining: 3, isUnlimited: false, isLoading: false });
    const createAnalysis = vi.fn().mockResolvedValue({ id: 'analysis00008', status: 'pending' });
    const matchTrade = vi.fn();
    const listOpenTrades = vi.fn().mockResolvedValue({ trades: [] });
    mockUseAPIClient.mockReturnValue(makeApiClient({ createAnalysis, listOpenTrades, matchTrade }));
    renderDashboard('/dashboard/new');
    await waitFor(() => expect(listOpenTrades).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    await user.click((await screen.findAllByText('start-with-image'))[0]);
    await waitFor(() => expect(createAnalysis).toHaveBeenCalledTimes(1));
    expect(matchTrade).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'primeira analise', used: 0, totalUsed: 0, isUnlimited: false, expected: 1 },
    { label: 'dois WAIT anteriores', used: 0, totalUsed: 2, isUnlimited: false, expected: 3 },
    { label: 'contador total ainda desconhecido', used: 0, totalUsed: null, isUnlimited: false, expected: null },
    { label: 'contador total invalido', used: 0, totalUsed: -1, isUnlimited: false, expected: null },
    { label: 'assinante', used: 2, totalUsed: 2, isUnlimited: true, expected: null },
  ])('numera o evento pelo total da cota: $label', async ({ used, totalUsed, isUnlimited, expected }) => {
    const user = setupUser();
    mockUseUser.mockReturnValue({ user: { id: 'user-1' } });
    const quota = {
      plan: isUnlimited ? 'starter' : 'free',
      total: 3, used, remaining: 3 - used, totalUsed, totalLimit: 10,
      isUnlimited, isLoading: false,
    };
    mockUseAnalysisLimit.mockImplementation(() => quota);
    // O refresh depois da criacao ja inclui a analise em andamento: a conclusao
    // tem que manter o numero lido ANTES do envio.
    mockUseIncrementAnalysis.mockReturnValue(() => {
      quota.totalUsed = 9;
    });
    mockUseAPIClient.mockReturnValue(makeApiClient({
      createAnalysis: vi.fn().mockResolvedValue({ id: 'analysis-number', status: 'pending' }),
      waitForAnalysisCompletion: vi.fn().mockResolvedValue({
        id: 'analysis-number', status: 'completed', recommendation: 'WAIT',
      }),
    }));

    renderDashboard('/dashboard/new');
    await user.click((await screen.findAllByText('start-with-image'))[0]);
    // O `analysis_completed` de um teste anterior sai depois do proximo quadro
    // pintado e pode cair no comeco deste: vale so o desta analise (WAIT).
    const isMine = ([name, props]: unknown[]) =>
      name === 'analysis_completed' && (props as { recommendation?: string })?.recommendation === 'WAIT';
    await waitFor(() => expect(mockTrack.mock.calls.some(isMine)).toBe(true));

    const started = mockTrack.mock.calls.filter(([name]) => name === 'analysis_started').at(-1);
    expect(started?.[1]).toEqual(expect.objectContaining({ extra_charts: 0 }));
    for (const last of [started, mockTrack.mock.calls.find(isMine)]) {
      expect(last?.[1]).toEqual(expect.objectContaining({
        analysisNumber: expected,
        analysisNumberSource: expected === null ? null : 'free_quota_total',
      }));
    }
  });

  describe('fim das 3 gratis', () => {
    const freeLimit = (used: number) => ({
      plan: 'free',
      total: 3,
      used,
      remaining: Math.max(0, 3 - used),
      isUnlimited: false,
      analysesAllTime: used,
      isLoading: false,
    });

    it('na 3a gratis mostra o resultado e, logo abaixo, o CTA de assinar (sem botao de nova analise)', async () => {
      const user = setupUser();
      let used = 2;
      mockUseAnalysisLimit.mockImplementation(() => freeLimit(used));
      // Igual a producao: o /usage e relido logo depois de criar a analise e o
      // backend ja conta a linha nova (status != failed), entao used vira 3.
      mockUseIncrementAnalysis.mockReturnValue(() => {
        used = 3;
      });
      const createAnalysis = vi.fn().mockResolvedValue({ id: 'a-3', status: 'pending' });
      mockUseAPIClient.mockReturnValue(
        makeApiClient({
          createAnalysis,
          waitForAnalysisCompletion: vi.fn().mockResolvedValue({ id: 'a-3', status: 'completed' }),
        }),
      );

      renderDashboard();
      await user.click(await mainButton('Nova Análise'));
      await user.click(screen.getAllByText('start-with-image')[0]);

      expect(await screen.findByText('Analysis result')).toBeTruthy();
      expect(createAnalysis).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Suas análises grátis foram utilizadas.')).toBeTruthy();
      // Mensal e o botao principal; o semanal vem atras, como nos cartoes de preco.
      const nomes = mainNow().getAllByRole('button').map((b) => b.textContent ?? '');
      const mensal = nomes.indexOf('Assinar mensal: $29/mês por 200 Ticks');
      const semanal = nomes.indexOf('Ou semanal: $7,99/semana');
      expect(mensal).toBeGreaterThanOrEqual(0);
      expect(semanal).toBeGreaterThan(mensal);
      await user.click(mainNow().getByRole('button', { name: 'Ou semanal: $7,99/semana' }));
      expect(mockTrack).toHaveBeenCalledWith('pricing_plan_clicked', { plan: 'weekly', source: 'last_free_result' });
      expect(screen.queryByText(/Suas análises grátis acabaram/)).toBeNull();
    });

    it('com a cota esgotada, a proxima tentativa cai direto no paywall sem chamar a API', async () => {
      const user = setupUser();
      mockUseAnalysisLimit.mockImplementation(() => freeLimit(3));
      const createAnalysis = vi.fn();
      mockUseAPIClient.mockReturnValue(makeApiClient({ createAnalysis }));

      renderDashboard();
      await user.click(await mainButton('Nova Análise'));
      await user.click(screen.getAllByText('start-with-image')[0]);

      expect(await screen.findByText(/Suas análises grátis acabaram/)).toBeTruthy();
      expect(createAnalysis).not.toHaveBeenCalled();
    });

    it('WAIT no gratis: a barra do topo diz que nao gastou e leva a outro grafico', async () => {
      const user = setupUser();
      mockUseAnalysisLimit.mockImplementation(() => freeLimit(1));
      mockUseAPIClient.mockReturnValue(
        makeApiClient({
          createAnalysis: vi.fn().mockResolvedValue({ id: 'a-w', status: 'pending' }),
          waitForAnalysisCompletion: vi.fn().mockResolvedValue({ id: 'a-w', status: 'completed', recommendation: 'WAIT' }),
        }),
      );

      renderDashboard();
      await user.click(await mainButton('Nova Análise'));
      await user.click(screen.getAllByText('start-with-image')[0]);

      expect(await screen.findByText('Este WAIT não gastou uma análise com entrada. Você ainda tem 2 de 3.')).toBeTruthy();
      await waitFor(() => expect(mockTrack).toHaveBeenCalledWith('wait_nudge_viewed', { freeRemaining: 2 }));

      await user.click(mainNow().getByRole('button', { name: /Analisar outro gráfico/ }));
      expect(mockTrack).toHaveBeenCalledWith('wait_nudge_clicked', { freeRemaining: 2 });
      expect(screen.getAllByText('start-with-image').length).toBeGreaterThan(0);
    });

    it('BUY no gratis nao mostra a barra do WAIT', async () => {
      const user = setupUser();
      mockUseAnalysisLimit.mockImplementation(() => freeLimit(1));
      mockUseAPIClient.mockReturnValue(
        makeApiClient({
          createAnalysis: vi.fn().mockResolvedValue({ id: 'a-b', status: 'pending' }),
          waitForAnalysisCompletion: vi.fn().mockResolvedValue({ id: 'a-b', status: 'completed', recommendation: 'BUY' }),
        }),
      );

      renderDashboard();
      await user.click(await mainButton('Nova Análise'));
      await user.click(screen.getAllByText('start-with-image')[0]);

      expect(await screen.findByText('Analysis result')).toBeTruthy();
      expect(screen.queryByText(/Este WAIT não gastou/)).toBeNull();
    });

    it('paywall nao afirma que existe uma analise pronta do grafico', async () => {
      const user = setupUser();
      mockUseAnalysisLimit.mockImplementation(() => freeLimit(3));
      mockUseAPIClient.mockReturnValue(makeApiClient({ createAnalysis: vi.fn() }));

      renderDashboard();
      await user.click(await mainButton('Nova Análise'));
      await user.click(screen.getAllByText('start-with-image')[0]);

      expect(await screen.findByText(/Suas análises grátis acabaram/)).toBeTruthy();
      expect(screen.queryByText(/is ready/i)).toBeNull();
      expect(screen.queryByText(/calculated for this chart/i)).toBeNull();
      expect(mainNow().getByRole('button', { name: 'Assinar mensal' })).toBeTruthy();
    });

    it('se o contador do navegador estiver defasado, o 403 do backend tambem leva ao paywall', async () => {
      const user = setupUser();
      mockUseAnalysisLimit.mockImplementation(() => freeLimit(2));
      const { APIError } = await import('@/lib/api');
      const createAnalysis = vi
        .fn()
        .mockRejectedValue(new (APIError as unknown as new (m: string, s: number, c?: string) => Error)('limit', 403, 'DEMO_LIMIT_REACHED'));
      mockUseAPIClient.mockReturnValue(makeApiClient({ createAnalysis }));

      renderDashboard();
      await user.click(await mainButton('Nova Análise'));
      await user.click(screen.getAllByText('start-with-image')[0]);

      expect(await screen.findByText(/Suas análises grátis acabaram/)).toBeTruthy();
    });
  });
  // ── Cobranca de trades em aberto (25/09/2026) ─────────────────────────────
  // Bug real: o aviso "1 trades ainda em aberto" nunca sumia. A marcacao local
  // (localStorage) valia para SEMPRE acima do servidor, entao um "aberto"
  // antigo guardado no aparelho escondia o TP/Stop ja gravado no servidor.
  describe('trades em aberto no painel', () => {
    const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const row = (outcome: string | null) => [
      { id: 'a1', status: 'completed', recommendation: 'BUY', confidence: 62, symbol: 'XAUUSD', timeframe: '5M', createdAt: old, outcome },
    ];

    it('marcou TP1: o aviso some e nao volta depois que o servidor confirma', async () => {
      const user = setupUser();
      const listAnalyses = vi.fn().mockResolvedValueOnce(row('open')).mockResolvedValue(row('tp1'));
      const setOutcome = vi.fn().mockResolvedValue({});
      mockUseAPIClient.mockReturnValue(makeApiClient({ listAnalyses, setOutcome }));

      renderDashboard();
      // Desde 09/12 as opcoes ficam atras do "Marcar resultado" da linha.
      await user.click(await findInMain('button', 'Marcar resultado'));
      await user.click(await findInMain('button', 'TP1 atingido'));

      expect(setOutcome).toHaveBeenCalledWith('a1', { outcome: 'tp1' });
      await waitFor(() => expect(listAnalyses.mock.calls.length).toBeGreaterThan(1));
      await waitFor(() => expect(screen.queryByText(/trades ainda em aberto/)).toBeNull());
    });

    it('servidor recusou: a tela desfaz e avisa, em vez de fingir que gravou', async () => {
      const user = setupUser();
      const listAnalyses = vi.fn().mockResolvedValue(row('open'));
      const setOutcome = vi.fn().mockRejectedValue(new Error('500'));
      mockUseAPIClient.mockReturnValue(makeApiClient({ listAnalyses, setOutcome }));

      renderDashboard();
      // Desde 09/12 as opcoes ficam atras do "Marcar resultado" da linha.
      await user.click(await findInMain('button', 'Marcar resultado'));
      await user.click(await findInMain('button', 'TP1 atingido'));

      await waitFor(() => expect(mockToast).toHaveBeenCalled());
      expect(await screen.findByText(/trades ainda em aberto/)).toBeTruthy();
    });

    it('"aberto" antigo guardado no aparelho nao esconde o TP1 que esta no servidor', async () => {
      window.localStorage.setItem('tickrify_verdicts', JSON.stringify({ a1: 'OPEN' }));
      mockUseAPIClient.mockReturnValue(makeApiClient({ listAnalyses: vi.fn().mockResolvedValue(row('tp1')) }));

      renderDashboard();
      await mainButton('Nova Análise');
      expect(screen.queryByText(/trades ainda em aberto/)).toBeNull();
      window.localStorage.removeItem('tickrify_verdicts');
    });
  });

  describe('analises de exemplo', () => {
    const newFreeUser = {
      plan: 'free',
      total: 3,
      used: 0,
      remaining: 3,
      isUnlimited: false,
      analysesAllTime: 0,
      isLoading: false,
    };

    beforeEach(() => {
      window.localStorage.removeItem('tickrify_samples_viewed');
    });

    it('abre os 3 exemplos, um por vez, sem chamar a API nem mexer na cota', async () => {
      const user = setupUser();
      mockUseAnalysisLimit.mockReturnValue(newFreeUser);
      const increment = vi.fn();
      mockUseIncrementAnalysis.mockReturnValue(increment);
      const api = makeApiClient();
      mockUseAPIClient.mockReturnValue(api);

      renderDashboard();
      // Quem nunca analisou cai direto em "Nova analise", com os exemplos em cima.
      // A 1a montagem do painel (com a ilha do celular) passa de 1 s com os arquivos rodando em paralelo.
      await user.click(await findInMain('button', /Otimista/, 5000));
      expect(await screen.findByText('Analysis result (sample)')).toBeTruthy();
      expect(screen.getByText('Exemplo otimista')).toBeTruthy();
      expect(screen.getByText('after bullish')).toBeTruthy();

      await user.click(mainNow().getByRole('button', { name: /Neutro/ }));
      expect(screen.getByText('Exemplo neutro')).toBeTruthy();
      expect(screen.getByText('Não entrar também é uma resposta')).toBeTruthy();

      await user.click(mainNow().getByRole('button', { name: /Pessimista/ }));
      expect(screen.getByText('Exemplo pessimista')).toBeTruthy();
      expect(screen.queryByText('Não entrar também é uma resposta')).toBeNull();

      expect(screen.getByText('Agora é sua vez.')).toBeTruthy();
      expect(screen.getByText(getTranslations('pt').commercial.exampleLegacy.replace('{left}', '3'))).toBeTruthy();
      expect(api.createAnalysis).not.toHaveBeenCalled();
      expect(api.getAnalysis).not.toHaveBeenCalled();
      expect(api.getAnalysisUsage).not.toHaveBeenCalled();
      expect(increment).not.toHaveBeenCalled();
      expect(mockTrack).toHaveBeenCalledWith('sample_analysis_opened', { sample: 'neutral' });

      // "Agora e sua vez" leva ao envio do grafico, com os tres marcados.
      await user.click(mainNow().getByRole('button', { name: /Analisar meu gráfico/ }));
      expect(screen.getByText('start-with-image')).toBeTruthy();
      expect(screen.getAllByText('Vista')).toHaveLength(3);
      expect(mockTrack).toHaveBeenCalledWith('sample_cta_clicked', { viewed: 3, surface: 'sample' });
    });

    const trialState = {
      dayIndex: 1, daysTotal: 3, usedToday: 1, limitToday: 3, remainingToday: 2,
      daysUsed: 1, status: 'active', paywall: null,
      windowEndsAt: '2026-11-03T12:00:00Z', timezone: 'UTC', nextAvailableAt: null,
    };
    const pt = getTranslations('pt');
    it.each([
      { name: 'anonymous demo', usage: { ...newFreeUser, isUnlimited: true, remaining: Infinity, total: Infinity }, expected: pt.commercial.exampleDemo, anonymous: true },
      { name: 'paid subscriber', usage: { ...newFreeUser, plan: 'starter', isUnlimited: true, remaining: Infinity, total: Infinity }, expected: `${pt.commercial.examplePaid} ${pt.commercial.tickCosts}` },
      { name: 'current trial', usage: { ...newFreeUser, trial: trialState, remaining: 2 }, expected: `${pt.counter.trialLeftToday.replace('{left}', '2').replace('{limit}', '3')} ${pt.commercial.trialRules}` },
      { name: 'ended trial', usage: { ...newFreeUser, trial: { ...trialState, status: 'ended', remainingToday: 0 } }, expected: pt.counter.trialEnded },
      { name: 'legacy allowance', usage: { ...newFreeUser, remaining: 1 }, expected: pt.commercial.exampleLegacy.replace('{left}', '1') },
      { name: 'former subscriber', usage: { ...newFreeUser, formerSubscriber: true, remaining: 0 }, expected: pt.counter.subscriptionEnded },
      { name: 'blocked trial', usage: { ...newFreeUser, trialBlocked: { code: 'TRIAL_UNAVAILABLE', message: 'blocked' } }, expected: pt.counter.planUnavailable },
      { name: 'unavailable usage', usage: { ...newFreeUser, isUnavailable: true }, expected: pt.counter.planUnavailable },
      { name: 'non-finite legacy quota', usage: { ...newFreeUser, remaining: Infinity, total: Infinity }, expected: pt.counter.planUnavailable },
    ])('sample footer reflects $name without granting or spending analyses', async ({ usage, expected, anonymous }) => {
      if (anonymous) mockUseUser.mockReturnValue({ user: null });
      mockUseAnalysisLimit.mockReturnValue(usage);
      const increment = vi.fn();
      mockUseIncrementAnalysis.mockReturnValue(increment);
      const api = makeApiClient();
      mockUseAPIClient.mockReturnValue(api);
      renderDashboard(`${anonymous ? '/demo' : '/dashboard'}/new/example/neutral`);
      const footer = (await screen.findByText('Agora é sua vez.')).parentElement!;
      expect(within(footer).getByText(expected)).toBeTruthy();
      expect(document.body.textContent).not.toContain('Infinity');
      expect(document.body.textContent).not.toContain('WAIT não conta.');
      expect(api.createAnalysis).not.toHaveBeenCalled();
      expect(api.getAnalysis).not.toHaveBeenCalled();
      expect(api.getAnalysisUsage).not.toHaveBeenCalled();
      expect(increment).not.toHaveBeenCalled();
    });

    it.each(LANGUAGES.map(l => l.code))('uses the existing locale for subscriber sample messaging in %s', async language => {
      window.localStorage.setItem('tickrify-language', language);
      mockUseAnalysisLimit.mockReturnValue({ ...newFreeUser, plan: 'starter', isUnlimited: true, remaining: Infinity });
      renderDashboard('/dashboard/new/example/bullish');
      const t = getTranslations(language);
      expect(await screen.findByText(`${t.commercial.examplePaid} ${t.commercial.tickCosts}`)).toBeTruthy();
    });

    it('voltar aos exemplos mantem a pessoa na tela de nova analise', async () => {
      const user = setupUser();
      mockUseAnalysisLimit.mockReturnValue(newFreeUser);

      renderDashboard();
      // Folga de 5 s: com a suite inteira em paralelo, o painel passava de 1 s para montar.
      await user.click(await findInMain('button', /Pessimista/, 5000));
      await user.click(mainNow().getByRole('button', { name: /Voltar aos exemplos/ }));

      expect(screen.getByText('start-with-image')).toBeTruthy();
      expect(screen.getByText('Veja antes 3 análises reais de exemplo')).toBeTruthy();
      expect(screen.getByText('Agora é sua vez.')).toBeTruthy();
    });

    it('nao aparece para assinante', async () => {
      mockUseAnalysisLimit.mockReturnValue({ ...newFreeUser, plan: 'pro', total: -1, remaining: Infinity, isUnlimited: true });

      renderDashboard();
      expect(await screen.findByText('start-with-image')).toBeTruthy();
      expect(screen.queryByText('Veja antes 3 análises reais de exemplo')).toBeNull();
    });

    it('nao aparece para quem ja concluiu uma analise', async () => {
      const user = setupUser();
      mockUseAnalysisLimit.mockReturnValue(newFreeUser);
      mockUseAPIClient.mockReturnValue(
        makeApiClient({
          listAnalyses: vi.fn().mockResolvedValue([
            { id: 'a-1', status: 'completed', recommendation: 'WAIT', createdAt: new Date().toISOString() },
          ]),
        }),
      );

      renderDashboard();
      await user.click(await mainButton('Nova Análise'));
      expect(screen.getByText('start-with-image')).toBeTruthy();
      expect(screen.queryByText('Veja antes 3 análises reais de exemplo')).toBeNull();
    });
  });

  describe('barra lateral retratil', () => {
    afterEach(() => {
      window.localStorage.removeItem('tk.sidebarCollapsed');
      vi.restoreAllMocks();
    });

    it('recolhe para so os icones, guarda a escolha e mantem nomes e contador', async () => {
      const user = setupUser();
      mockUseAnalysisLimit.mockReturnValue({ plan: 'free', remaining: 2, isUnlimited: false });
      renderDashboard('/dashboard/trades');
      const collapse = await screen.findByRole('button', { name: 'Recolher barra lateral' });
      expect(collapse.getAttribute('aria-expanded')).toBe('true');
      expect(collapse.getAttribute('aria-controls')).toBe('dashboard-sidebar');
      expect(screen.queryByLabelText('2 grátis restantes')).toBeNull();

      await user.click(collapse);
      const expand = screen.getByRole('button', { name: 'Expandir barra lateral' });
      expect(expand.getAttribute('aria-expanded')).toBe('false');
      expect(window.localStorage.getItem('tk.sidebarCollapsed')).toBe('1');
      expect(document.getElementById('dashboard-sidebar')!.className).toContain('w-[68px]');
      // Nome so uma vez (o tooltip nao entra no nome) e o item ativo segue marcado.
      const trades = screen.getAllByRole('link', { name: 'Meus Trades' });
      expect(trades.some((link) => link.getAttribute('aria-current') === 'page')).toBe(true);
      // O cartao das gratis some e vira badge no icone de nova analise.
      expect(screen.getByLabelText('2 grátis restantes')).toBeTruthy();

      await user.click(expand);
      expect(window.localStorage.getItem('tk.sidebarCollapsed')).toBe('0');
      expect(document.getElementById('dashboard-sidebar')!.className).toContain('w-[240px]');
    });

    it('recolhida, o icone de idioma abre os 6 idiomas e troca com o mesmo evento', async () => {
      const user = setupUser();
      window.localStorage.setItem('tk.sidebarCollapsed', '1');
      renderDashboard('/dashboard/trades');
      const globe = await screen.findByRole('button', { name: 'Idioma' });
      expect(screen.queryByRole('combobox', { name: 'Idioma' })).toBeNull();
      await user.click(globe);
      const menu = screen.getByRole('menu', { name: 'Idioma' });
      expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(6);
      await user.click(within(menu).getByRole('menuitemradio', { name: 'English' }));
      expect(mockTrack).toHaveBeenCalledWith('language_changed', { language: 'en', from: 'pt', surface: 'app' });
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('abre recolhida quando o aparelho guardou; sem storage, abre expandida', async () => {
      window.localStorage.setItem('tk.sidebarCollapsed', '1');
      renderDashboard('/dashboard/trades');
      expect(await screen.findByRole('button', { name: 'Expandir barra lateral' })).toBeTruthy();
      cleanup();

      const realGetItem = Storage.prototype.getItem;
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
        if (key === 'tk.sidebarCollapsed') throw new Error('blocked');
        return realGetItem.call(this, key);
      });
      renderDashboard('/dashboard/trades');
      expect(await screen.findByRole('button', { name: 'Recolher barra lateral' })).toBeTruthy();
    });
  });

  describe('rotas do painel', () => {
    const withAnalysis = () =>
      makeApiClient({
        listAnalyses: vi.fn().mockResolvedValue([
          { id: 'old-1', status: 'completed', symbol: 'BTCUSD', timeframe: '1H', recommendation: 'BUY', createdAt: new Date().toISOString() },
        ]),
      });

    it('link colado na barra abre a area certa, com o item do menu ativo', async () => {
      mockUseAPIClient.mockReturnValue(withAnalysis());
      renderDashboard('/dashboard/journal');

      expect(await screen.findByText('Journal')).toBeTruthy();
      const active = screen.getAllByRole('link', { current: 'page' });
      expect(active.length).toBeGreaterThan(0);
      expect(active.every((link) => link.getAttribute('href') === '/dashboard/journal')).toBe(true);
    });

    it('Planos abre dentro do painel e o voltar do navegador fica no app', async () => {
      const user = setupUser();
      mockUseAPIClient.mockReturnValue(withAnalysis());
      renderDashboard('/dashboard/trades');
      expect(await screen.findByText('My trades')).toBeTruthy();

      await user.click(screen.getByRole('link', { name: 'Planos' }));
      expect(currentPath()).toBe('/dashboard/plans');
      expect(screen.getByText('Pricing cards')).toBeTruthy();

      await user.click(screen.getByRole('button', { name: 'browser-back' }));
      expect(currentPath()).toBe('/dashboard/trades');
      expect(screen.getByText('My trades')).toBeTruthy();
    });

    it('trocar de area pelo menu muda a URL', async () => {
      const user = setupUser();
      mockUseAPIClient.mockReturnValue(withAnalysis());
      renderDashboard('/dashboard');

      await user.click((await screen.findAllByRole('link', { name: 'Meus Trades' }))[0]);
      expect(currentPath()).toBe('/dashboard/trades');
      await user.click(screen.getAllByRole('link', { name: 'Estratégia' })[0]);
      expect(currentPath()).toBe('/dashboard/strategy');
    });

    it('endereco desconhecido dentro do painel volta ao inicio do painel, nunca a landing', async () => {
      mockUseAPIClient.mockReturnValue(withAnalysis());
      renderDashboard('/dashboard/nao-existe');
      await waitFor(() => expect(currentPath()).toBe('/dashboard'));
    });

    it('analise concluida ganha URL propria; recarregar busca a mesma analise no servidor', async () => {
      const user = setupUser();
      mockUseAnalysisLimit.mockReturnValue({ plan: 'starter', isUnlimited: true, isLoading: false });
      mockUseAPIClient.mockReturnValue(
        makeApiClient({
          createAnalysis: vi.fn().mockResolvedValue({ id: 'a-77', status: 'pending' }),
          waitForAnalysisCompletion: vi.fn().mockResolvedValue({ id: 'a-77', status: 'completed', recommendation: 'BUY' }),
        }),
      );
      renderDashboard('/dashboard/new');
      await user.click(await screen.findByText('start-with-image'));
      expect(await screen.findByText('Analysis result')).toBeTruthy();
      expect(currentPath()).toBe('/dashboard/analysis/a-77');

      cleanup();
      const getAnalysis = vi.fn().mockResolvedValue({ id: 'a-77', status: 'completed', recommendation: 'BUY' });
      mockUseAPIClient.mockReturnValue(makeApiClient({ getAnalysis }));
      renderDashboard('/dashboard/analysis/a-77');
      expect(await screen.findByText('Analysis result')).toBeTruthy();
      expect(getAnalysis).toHaveBeenCalledWith('a-77');
    });

    it('analise pronta: aba e caminho dizem o ativo e o tempo grafico, nunca "Nova Analise"', async () => {
      const getAnalysis = vi.fn().mockResolvedValue({ id: 'a-78', status: 'completed', recommendation: 'WAIT', symbol: 'NAS100', timeframe: 'M5' });
      mockUseAPIClient.mockReturnValue(makeApiClient({ getAnalysis }));
      renderDashboard('/dashboard/analysis/a-78');
      await waitFor(() => expect(document.title).toBe('Análise de NAS100 M5 | Tickrify'));
      expect(document.querySelector('header')?.textContent).toContain('Análise de NAS100 M5');
      expect(document.querySelector('header')?.textContent).not.toContain('Nova Análise');
    });

    it('celular: ilha embaixo com o item ativo pela URL, sem a barra de abas do topo', async () => {
      renderDashboard('/dashboard/agenda');
      const nav = await screen.findByRole('navigation', { name: 'Navegação do painel' });
      expect(nav.querySelector('[aria-current="page"]')?.getAttribute('data-nav')).toBe('agenda');
      expect(document.querySelector('a.flex-auto')).toBeNull();
      // Folga embaixo para nada ficar atras da ilha e da bolha de suporte (mais a area de seguranca do iPhone).
      expect(document.querySelector('main')?.className).toContain('pb-[calc(env(safe-area-inset-bottom,0px)+9.5rem)]');
    });

    it('celular: Mais abre a folha e navega pela URL; a ilha marca o Mais', async () => {
      const user = setupUser();
      // Novidades ja vistas: sem contador, o botao se chama so "Mais".
      window.localStorage.setItem('tk.whatsNewSeen', '2999-01-01');
      renderDashboard('/dashboard');
      await user.click(await screen.findByRole('button', { name: 'Mais' }));
      const sheet = await screen.findByTestId('bottom-nav-more');
      await user.click(within(sheet).getByRole('link', { name: 'Estratégia' }));
      await waitFor(() => expect(currentPath()).toBe('/dashboard/strategy'));
      const more = screen.getByRole('navigation', { name: 'Navegação do painel' }).querySelector('[data-nav="more"]');
      expect(more?.className).toContain('text-[var(--island-fg-active)]');
    });
  });

  it('novidades: a lateral leva a /dashboard/news, a pagina lista os itens e zera o contador', async () => {
    window.localStorage.setItem('tk.whatsNewSeen', '2000-01-01');
    const user = setupUser();
    renderDashboard('/dashboard');
    const sidebar = await waitFor(() => {
      const el = document.getElementById('dashboard-sidebar');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    await user.click(await within(sidebar).findByRole('link', { name: /Novidades/ }));
    await waitFor(() => expect(currentPath()).toBe('/dashboard/news'));
    expect(await screen.findByTestId('whats-new-list')).toBeTruthy();
    await waitFor(() => expect(within(sidebar).getByRole('link', { name: /Novidades/ }).textContent).toBe('Novidades'));
  });

  describe('feedback de utilidade no resultado autenticado', () => {
    it.each(['free', 'trial', 'legacy'])('mostra Yes/No para %s concluído, sem tocar em créditos ou criar análise', async (modality) => {
      mockUseUser.mockReturnValue({ user: { id: `feedback-${modality}` } });
      mockUseAnalysisLimit.mockReturnValue({ plan: 'free', remaining: 2, isUnlimited: false, isLoading: false, trial: modality === 'trial' ? { status: 'active' } : null });
      const client = makeApiClient({ getAnalysis: vi.fn().mockResolvedValue({ id: 'cmanalysisfeedback', status: 'completed', recommendation: 'WAIT' }) });
      mockUseAPIClient.mockReturnValue(client);
      vi.stubGlobal('fetch', vi.fn(async input => ({ ok: String(input).includes('/api/ratings/analysis/'), status: 200, json: async () => ({ eligible: true, modality, verdict: 'WATCH' }) })));
      renderDashboard('/dashboard/analysis/cmanalysisfeedback');
      expect(await screen.findByRole('region', { name: 'Esta análise foi útil?' })).toBeTruthy();
      expect(client.createAnalysis).not.toHaveBeenCalled();
      expect(mockUseIncrementAnalysis.mock.results.at(-1)?.value).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: /stars/ })).toBeNull();
    });

    it('não coloca feedback autenticado nos exemplos fixos da demo', async () => {
      renderDashboard('/demo/new/example/neutral');
      await screen.findByText(/Neutral example|Exemplo neutro/i);
      expect(screen.queryByRole('region', { name: 'Esta análise foi útil?' })).toBeNull();
      expect((fetch as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) => String(url).includes('/api/ratings/analysis/'))).toHaveLength(0);
    });
  });

  describe('oferta da ultima gratis no resultado', () => {
    const lastFreeViewed = () =>
      mockTrack.mock.calls.some(([event, props]) => event === 'upgrade_cta_viewed' && props?.source === 'last_free_result');

    it('recarregar uma analise com o plano ainda carregando nao conta oferta vista', async () => {
      // Carregando, o hook devolve remaining 0 para todo mundo (ate assinante).
      mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 0, used: 0, remaining: 0, isUnlimited: false, isLoading: true });
      const getAnalysis = vi.fn().mockResolvedValue({ id: 'a-1', status: 'completed', recommendation: 'SELL' });
      mockUseAPIClient.mockReturnValue(makeApiClient({ getAnalysis }));
      renderDashboard('/dashboard/analysis/a-1');

      await waitFor(() => expect(getAnalysis).toHaveBeenCalledWith('a-1'));
      expect(lastFreeViewed()).toBe(false);
    });

    it('com o plano confirmado e nada sobrando, conta a oferta vista', async () => {
      mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 3, remaining: 0, isUnlimited: false, isLoading: false });
      mockUseAPIClient.mockReturnValue(
        makeApiClient({ getAnalysis: vi.fn().mockResolvedValue({ id: 'a-1', status: 'completed', recommendation: 'SELL' }) }),
      );
      renderDashboard('/dashboard/analysis/a-1');

      await waitFor(() => expect(lastFreeViewed()).toBe(true));
    });

    it('recarregar a analise conta a oferta UMA vez, so depois de ela chegar', async () => {
      mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 3, remaining: 0, isUnlimited: false, isLoading: false });
      let resolve: (value: unknown) => void = () => {};
      const getAnalysis = vi.fn().mockReturnValue(new Promise((r) => { resolve = r; }));
      mockUseAPIClient.mockReturnValue(makeApiClient({ getAnalysis }));
      renderDashboard('/dashboard/analysis/a-1');

      await waitFor(() => expect(getAnalysis).toHaveBeenCalledWith('a-1'));
      expect(lastFreeViewed()).toBe(false);
      resolve({ id: 'a-1', status: 'completed', recommendation: 'SELL' });
      expect(await screen.findByText('Analysis result')).toBeTruthy();
      await waitFor(() => expect(lastFreeViewed()).toBe(true));
      const views = mockTrack.mock.calls.filter(
        ([event, props]) => event === 'upgrade_cta_viewed' && props?.source === 'last_free_result',
      );
      expect(views).toHaveLength(1);
    });

    it('analise que cai no paywall nao conta a oferta da ultima gratis', async () => {
      mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 3, remaining: 0, isUnlimited: false, freeLocked: true, isLoading: false });
      const getAnalysis = vi.fn().mockRejectedValue(Object.assign(new Error('locked'), { status: 402, code: 'free_quota_exhausted' }));
      mockUseAPIClient.mockReturnValue(makeApiClient({ getAnalysis }));
      renderDashboard('/dashboard/analysis/a-9');

      await waitFor(() => expect(getAnalysis).toHaveBeenCalledWith('a-9'));
      await new Promise((r) => setTimeout(r, 20));
      expect(lastFreeViewed()).toBe(false);
    });
  });

  describe('gratis esgotado', () => {
    const locked = { plan: 'free', total: 3, used: 3, remaining: 0, isUnlimited: false, freeLocked: true, isLoading: false };
    const recent = [
      { id: 'r-1', status: 'completed', symbol: 'BTCUSD', timeframe: '1H', recommendation: 'BUY', createdAt: new Date().toISOString() },
      { id: 'r-2', status: 'completed', symbol: 'XAUUSD', timeframe: '4H', recommendation: 'SELL', createdAt: new Date().toISOString() },
    ];

    it('My Trades fica aberto no plano Free (sem paywall)', async () => {
      mockUseAnalysisLimit.mockReturnValue(locked);
      mockUseAPIClient.mockReturnValue(makeApiClient({ listAnalyses: vi.fn().mockResolvedValue(recent) }));
      renderDashboard('/dashboard/trades');

      expect(await screen.findByText('My trades')).toBeTruthy();
      expect(mockTrack).not.toHaveBeenCalledWith('upgrade_cta_viewed', expect.anything());
    });

    it('plano Free com a analise da semana livre: aviso e area de envio aberta', async () => {
      mockUseAnalysisLimit.mockReturnValue({ ...locked, remaining: 1, freePlan: { available: true, nextAnalysisAt: null, everyDays: 7 } });
      mockUseAPIClient.mockReturnValue(makeApiClient({ listAnalyses: vi.fn().mockResolvedValue(recent) }));
      renderDashboard('/dashboard/new');

      expect(await screen.findByText('1 análise grátis por semana. A desta semana está liberada.')).toBeTruthy();
      expect(screen.getByText('start-with-image')).toBeTruthy();
    });

    it('plano Free com a analise da semana usada: diz em quantos dias libera e mostra o paywall', async () => {
      const next = new Date(Date.now() + 3 * 86_400_000 - 60_000).toISOString();
      mockUseAnalysisLimit.mockReturnValue({ ...locked, freePlan: { available: false, nextAnalysisAt: next, everyDays: 7 } });
      mockUseAPIClient.mockReturnValue(makeApiClient({ listAnalyses: vi.fn().mockResolvedValue(recent) }));
      renderDashboard('/dashboard/new');

      expect(await screen.findByText('1 análise grátis por semana. A próxima libera em 3 dias.')).toBeTruthy();
      expect(screen.queryByText('start-with-image')).toBeNull();
      expect(screen.getByText('Suas análises grátis acabaram')).toBeTruthy();
    });

    it('diario abre com o paywall, sem buscar os dados', async () => {
      mockUseAnalysisLimit.mockReturnValue(locked);
      mockUseAPIClient.mockReturnValue(makeApiClient({ listAnalyses: vi.fn().mockResolvedValue(recent) }));
      renderDashboard('/dashboard/journal');

      expect(await screen.findByText(/O diário organiza cada análise/)).toBeTruthy();
      expect(screen.queryByText('Journal')).toBeNull();
    });

    it('nova analise vira o paywall direto, sem area de envio', async () => {
      mockUseAnalysisLimit.mockReturnValue(locked);
      mockUseAPIClient.mockReturnValue(makeApiClient({ listAnalyses: vi.fn().mockResolvedValue(recent) }));
      renderDashboard('/dashboard/new');

      expect(await screen.findByText('Suas análises grátis acabaram')).toBeTruthy();
      expect(screen.queryByText('start-with-image')).toBeNull();
    });

    it('analise antiga aberta pelo link: o 402 do servidor vira o paywall do historico', async () => {
      mockUseAnalysisLimit.mockReturnValue(locked);
      const { APIError } = await import('@/lib/api');
      const getAnalysis = vi
        .fn()
        .mockRejectedValue(new (APIError as unknown as new (m: string, s: number, c?: string) => Error)('locked', 402, 'free_quota_exhausted'));
      mockUseAPIClient.mockReturnValue(makeApiClient({ getAnalysis, listAnalyses: vi.fn().mockResolvedValue(recent) }));
      renderDashboard('/dashboard/analysis/velha');

      expect(await screen.findByText(/mais antiga que as suas 3 últimas/)).toBeTruthy();
    });

    it('checkout do paywall leva a area para o PostHog', async () => {
      const user = setupUser();
      const { createCheckoutSession } = await import('@/lib/stripe');
      (createCheckoutSession as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ url: 'https://checkout.stripe.com/x', sessionId: 'cs_1' });
      mockUseAnalysisLimit.mockReturnValue(locked);
      mockUseAPIClient.mockReturnValue(makeApiClient({ listAnalyses: vi.fn().mockResolvedValue(recent) }));
      Object.defineProperty(window, 'location', { value: { ...window.location, href: '' }, writable: true, configurable: true });
      renderDashboard('/dashboard/journal');

      await user.click(await findInMain('button', /^Assinar mensal$/));
      await waitFor(() =>
        expect(mockTrack).toHaveBeenCalledWith('checkout_started', expect.objectContaining({ source: 'locked_value', surface: 'journal', billingCycle: 'monthly' })),
      );
      expect(mockTrack).toHaveBeenCalledWith('pricing_plan_clicked', { plan: 'monthly', source: 'paywall', surface: 'journal' });
    });

    it('antes de esgotar, My Trades funciona normal', async () => {
      mockUseAnalysisLimit.mockReturnValue({ ...locked, used: 1, remaining: 2, freeLocked: false });
      mockUseAPIClient.mockReturnValue(makeApiClient({ listAnalyses: vi.fn().mockResolvedValue(recent) }));
      renderDashboard('/dashboard/trades');
      expect(await screen.findByText('My trades')).toBeTruthy();
    });
  });

  it('leitura feita no /try antes do cadastro aparece no painel da conta nova', async () => {
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 0, remaining: 3, isUnlimited: false, freeLocked: false, isLoading: false });
    window.localStorage.setItem(
      'tickrify_demo_result',
      JSON.stringify({ recommendation: 'BUY', symbol: 'XAUUSD', timeframe: 'M30', entry: 4261.4, stopLoss: 4240, takeProfit1: 4300, riskReward: '1.8', savedAt: Date.now() }),
    );
    renderDashboard('/dashboard/new');

    expect(await screen.findByText('Sua leitura da demo grátis')).toBeTruthy();
    expect(screen.getByText('4261.4')).toBeTruthy();
    window.localStorage.removeItem('tickrify_demo_result');
  });

  describe('pergunta de origem', () => {
    const withHistory = (overrides: Record<string, unknown>) =>
      makeApiClient({
        syncUserProfile: vi.fn().mockResolvedValue({ acquisitionSource: null }),
        listAnalyses: vi.fn().mockResolvedValue([
          { id: 'o-1', status: 'completed', symbol: 'BTCUSD', timeframe: '1H', recommendation: 'BUY', createdAt: new Date().toISOString() },
        ]),
        ...overrides,
      });

    it('responder grava uma vez, com a origem escolhida', async () => {
      const user = setupUser();
      const setAcquisitionSource = vi.fn().mockResolvedValue(undefined);
      mockUseAPIClient.mockReturnValue(withHistory({ setAcquisitionSource }));
      renderDashboard('/dashboard');

      // AppStates.dc.html: marca a opcao e envia.
      await user.click(await screen.findByRole('radio', { name: 'ChatGPT' }));
      expect(setAcquisitionSource).not.toHaveBeenCalled();
      await user.click(mainNow().getByRole('button', { name: 'Enviar' }));
      expect(setAcquisitionSource).toHaveBeenCalledTimes(1);
      expect(setAcquisitionSource).toHaveBeenCalledWith({ source: 'chatgpt' });
    });

    it('dispensar nao grava nada', async () => {
      const user = setupUser();
      const setAcquisitionSource = vi.fn().mockResolvedValue(undefined);
      mockUseAPIClient.mockReturnValue(withHistory({ setAcquisitionSource }));
      renderDashboard('/dashboard');

      await user.click(await findInMain('button', 'Agora não'));
      expect(screen.queryByRole('radio', { name: 'ChatGPT' })).toBeNull();
      expect(setAcquisitionSource).not.toHaveBeenCalled();
    });
  });

  it('opiniao mora na bolha: o inicio nao tem mais o quadrinho', async () => {
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 1, remaining: 2, isUnlimited: false, freeLocked: false, isLoading: false, analysesAllTime: 1 });
    mockUseAPIClient.mockReturnValue(
      makeApiClient({
        listAnalyses: vi.fn().mockResolvedValue([
          { id: 'f-1', status: 'completed', symbol: 'BTCUSD', timeframe: '1H', recommendation: 'BUY', createdAt: new Date().toISOString() },
        ]),
      }),
    );
    renderDashboard('/dashboard');
    await screen.findAllByText(/BTCUSD/);
    expect(screen.queryByRole('textbox', { name: 'O que você está achando da Tickrify?' })).toBeNull();
  });

  it('paywall: tres cartoes, semanal, mensal (Recomendado, no meio) e anual, que abre o checkout anual', async () => {
    const user = setupUser();
    const { createCheckoutSession } = await import('@/lib/stripe');
    (createCheckoutSession as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ url: 'https://checkout.stripe.com/y', sessionId: 'cs_y' });
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 3, remaining: 0, isUnlimited: false, freeLocked: true, isLoading: false });
    mockUseAPIClient.mockReturnValue(makeApiClient());
    Object.defineProperty(window, 'location', { value: { ...window.location, href: '' }, writable: true, configurable: true });
    renderDashboard('/dashboard/new');

    await findInMain('button', /^Assinar mensal$/);
    const botoes = screen.getAllByRole('button').map((b) => b.textContent ?? '');
    const semanal = botoes.indexOf('Assinar semanal');
    const mensal = botoes.indexOf('Assinar mensal');
    const anual = botoes.indexOf('Assinar anual');
    expect(semanal).toBeGreaterThanOrEqual(0);
    expect(mensal).toBeGreaterThan(semanal);
    expect(anual).toBeGreaterThan(mensal);
    const cartaoMensal = document.querySelector('[data-plan="monthly"]') as HTMLElement;
    expect(within(cartaoMensal).getByText('Recomendado')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Assinar anual' }));
    await waitFor(() => expect(createCheckoutSession).toHaveBeenCalledWith('starter', expect.any(String), 'yearly', 'usd', 'locked_value', undefined, 'usd'));
  });

  it('assinante: o cartao do plano (Manage subscription) abre pelo saldo ou pelo plano no topo, nao fica fixo', async () => {
    const user = setupUser();
    mockUseAnalysisLimit.mockReturnValue({ plan: 'weekly', isUnlimited: true, isLoading: false, total: Infinity, remaining: Infinity, used: 0 });
    mockUseTicks.mockReturnValue({ balance: 21, refetch: vi.fn(), history: [], loadingBalance: false });
    mockUseAPIClient.mockReturnValue(makeApiClient({
      listAnalyses: vi.fn().mockResolvedValue([
        { id: 's-1', status: 'completed', symbol: 'BTCUSD', timeframe: '1H', recommendation: 'BUY', createdAt: new Date().toISOString() },
      ]),
    }));
    renderDashboard('/dashboard');

    // Lateral: medidor "Plano Weekly 21 / 25"; topo do celular: pilula "21 restantes".
    const plano = await screen.findByRole('button', { name: /Plano Weekly\s*21\s*\/ 25/ });
    expect(screen.queryByText('Analysis counter')).toBeNull();
    await user.click(plano);
    expect(screen.getByText('Analysis counter')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByText('Analysis counter')).toBeNull();
    await user.click(screen.getByRole('button', { name: '21 restantes' }));
    expect(screen.getByText('Analysis counter')).toBeTruthy();
  });

  it.each(['/dashboard', '/dashboard/new', '/dashboard/plans'])(
    'usage indisponivel em %s nao mostra cotas ou ofertas e permite nova tentativa', async path => {
      const retry = vi.fn();
      mockUseAnalysisLimit.mockReturnValue({ plan: null, total: 0, remaining: 0, used: 0, isUnlimited: false, isLoading: true, isUnavailable: true, retry });
      renderDashboard(path);
      const message = 'Não foi possível verificar sua assinatura agora. Tente novamente em instantes.';
      expect(await screen.findByText(message)).toBeTruthy();
      expect(screen.queryByText('Analysis counter')).toBeNull();
      expect(screen.queryByText('Pricing cards')).toBeNull();
      expect(screen.queryByRole('button', { name: /assinar|subscribe|grátis restantes/i })).toBeNull();
      expect(screen.queryByText(/assinatura encerrada/i)).toBeNull();
      fireEvent.click(mainNow().getByRole('button', { name: 'Tentar novamente' }));
      expect(retry).toHaveBeenCalledTimes(1);
    });

  it('gratis continua vendo o contador na lateral', async () => {
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 1, remaining: 2, isUnlimited: false, isLoading: false });
    renderDashboard('/dashboard');
    // O medidor da lateral mostra restantes/total; o cartao completo abre no clique.
    const user = setupUser();
    const meter = await screen.findByRole('button', { name: /Análises Grátis\s*2\s*\/ 3/ });
    await user.click(meter);
    expect(screen.getByText('Analysis counter')).toBeTruthy();
  });

  it('pergunta de origem fica so no inicio, nunca abaixo do resultado', async () => {
    const user = setupUser();
    const setAcquisitionSource = vi.fn().mockResolvedValue(undefined);
    mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 0, remaining: 3, isUnlimited: false, freeLocked: false, isLoading: false });
    mockUseAPIClient.mockReturnValue(
      makeApiClient({
        syncUserProfile: vi.fn().mockResolvedValue({ acquisitionSource: null }),
        setAcquisitionSource,
        createAnalysis: vi.fn().mockResolvedValue({ id: 'q-1', status: 'pending' }),
        waitForAnalysisCompletion: vi.fn().mockResolvedValue({ id: 'q-1', status: 'completed', recommendation: 'BUY' }),
      }),
    );
    renderDashboard('/dashboard/new');
    await user.click(await screen.findByText('start-with-image'));
    expect(await screen.findByText('Analysis result')).toBeTruthy();

    expect(screen.queryByRole('radio', { name: 'ChatGPT' })).toBeNull();
    expect(setAcquisitionSource).not.toHaveBeenCalled();
  });

  describe('assinatura com pagamento recusado', () => {
    const pastDue = {
      id: 'sub_1',
      status: 'past_due',
      plan: 'free',
      billingCycle: 'monthly',
      currentPeriodEnd: 1_800_000_000,
      cancelAtPeriodEnd: false,
      accessEndsAt: null,
      nextChargeAt: null,
      amount: 29,
      currency: 'usd',
      manageable: true,
      canReactivate: false,
    };
    const gratis = { plan: 'free', total: 3, used: 1, remaining: 2, isUnlimited: false, isLoading: false };

    it('past_due: o aviso aparece no topo do painel e o botao abre o portal da Stripe', async () => {
      const user = setupUser();
      mockGetSubscription.mockResolvedValue(pastDue);
      mockUseAnalysisLimit.mockReturnValue(gratis);
      renderDashboard('/dashboard');

      expect(await screen.findByText('O pagamento falhou. Atualize o cartão para manter o acesso.')).toBeTruthy();
      await user.click(mainNow().getByRole('button', { name: 'Atualizar cartão' }));
      expect(mockOpenBillingPortal).toHaveBeenCalledWith('token', 'update_card');
    });

    it('em Configuracoes o aviso nao se repete: a propria tela ja mostra o status', async () => {
      mockGetSubscription.mockResolvedValue(pastDue);
      mockUseAnalysisLimit.mockReturnValue(gratis);
      renderDashboard('/dashboard/settings');

      expect(await screen.findByText('O pagamento falhou. Atualize o cartão para manter o acesso.')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('assinante com plano ativo e visitante da demo nao consultam a assinatura', async () => {
      mockUseAnalysisLimit.mockReturnValue({ plan: 'weekly', isUnlimited: true, isLoading: false, total: Infinity, remaining: Infinity, used: 0 });
      const ativo = renderDashboard('/dashboard');
      await screen.findByRole('button', { name: /Plano Weekly/ });
      ativo.unmount();

      mockUseUser.mockReturnValue({ user: null });
      mockUseAnalysisLimit.mockReturnValue(gratis);
      renderDashboard('/dashboard');
      await mainButton('Nova Análise');

      expect(mockGetSubscription).not.toHaveBeenCalled();
    });

    it('paywall: quem ja tem assinatura recebe o aviso e vai para Configuracoes, nao para um beco', async () => {
      const user = setupUser();
      const { createCheckoutSession, CheckoutError } = await import('@/lib/stripe');
      (createCheckoutSession as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(
        new CheckoutError('already subscribed', 'already_subscribed', 409),
      );
      mockUseAnalysisLimit.mockReturnValue({ plan: 'free', total: 3, used: 3, remaining: 0, isUnlimited: false, freeLocked: true, isLoading: false });
      renderDashboard('/dashboard/new');

      await user.click(await findInMain('button', /^Assinar mensal$/));
      await waitFor(() => expect(currentPath()).toBe('/dashboard/settings'));
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({ description: 'Esta conta já tem uma assinatura. Veja o status ou atualize o cartão em Configurações.' }),
      );
      expect(mockTrack).toHaveBeenCalledWith('checkout_failed', expect.objectContaining({ code: 'already_subscribed' }));
    });
  });
});
