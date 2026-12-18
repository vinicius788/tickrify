import { registrarMigalha } from './breadcrumbs';
// API Client for Tickrify Backend
import { useAuth } from '@clerk/clerk-react';
import { useCallback, useMemo } from 'react';
import type { TechnicalAttributionPayload } from './attribution';
import type { TradeNote } from './trade-note';

const DEV_API_FALLBACK = 'http://localhost:3001';

function resolveApiBaseUrl(): string {
  const rawApiUrl = String(import.meta.env.VITE_API_URL || '').trim();

  if (rawApiUrl) {
    return rawApiUrl.replace(/\/+$/, '');
  }

  if (import.meta.env.PROD) {
    throw new Error('VITE_API_URL is required in production.');
  }

  return DEV_API_FALLBACK;
}

export const API_BASE_URL = resolveApiBaseUrl();

export function buildApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

// O backend roda no Render (plano free) e hiberna após ~15 min ocioso. O 1º
// request depois disso leva 15–50s (cold start) e pode estourar o timeout do
// checkout — foi o "clico no plano, demora e dá erro" relatado. Chamar isto
// quando a página de planos carrega acorda a API em background: quando o
// usuário clica em "Get Pro" segundos depois, ela já está de pé.
// Fire-and-forget e idempotente por sessão (não repete o ping).
let warmupStarted = false;
export function warmupPaymentsApi(): void {
  if (warmupStarted || typeof window === 'undefined') return;
  warmupStarted = true;
  try {
    void fetch(buildApiUrl('/api/health/live'), {
      method: 'GET',
      cache: 'no-store',
      keepalive: true,
    }).catch(() => {
      /* cold start pode falhar no 1º toque; o importante é ter iniciado o boot */
    });
  } catch {
    /* noop */
  }
}

type FreshTokenGetter = () => Promise<string | null>;

async function resolveAuthHeaders(
  headersInit: HeadersInit | undefined,
  refreshToken?: FreshTokenGetter,
): Promise<Headers> {
  const headers = new Headers(headersInit || {});

  if (!refreshToken) {
    return headers;
  }

  try {
    const token = await refreshToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  } catch {
    // Mantém os headers originais se a renovação do token falhar.
  }

  return headers;
}

export async function fetchWithAuthRetry(
  url: string,
  options: RequestInit,
  refreshToken?: FreshTokenGetter,
): Promise<Response> {
  // 1a tentativa: usa o token que a chamada JA trouxe (o do cache do Clerk, que
  // o proprio Clerk renova antes de vencer). Token novo so se nao veio nenhum,
  // ou depois de um 401.
  //
  // Ate 24/09/2026 as duas tentativas pediam token novo (`skipCache`), e quem
  // chamava ja tinha pedido outro: DUAS idas ao Clerk em serie (~0,25 s cada no
  // desktop, bem mais no 4G) antes de toda chamada ao backend. Era o grosso da
  // espera do painel carregar depois da logo.
  const initial = new Headers(options.headers || {});
  const firstHeaders = initial.has('Authorization')
    ? initial
    : await resolveAuthHeaders(options.headers, refreshToken);

  const response = await fetch(url, { ...options, headers: firstHeaders });

  if (response.status !== 401 || !refreshToken) {
    return response;
  }

  console.warn('[Auth] Token expired, refreshing...');
  return fetch(url, { ...options, headers: await resolveAuthHeaders(options.headers, refreshToken) });
}

export type Recommendation =
  | 'BUY'
  | 'SELL'
  | 'WAIT'
  | 'HOLD'
  | 'COMPRA'
  | 'VENDA'
  | 'AGUARDAR';
export type Bias = 'bullish' | 'bearish' | 'neutral';

export interface AnalysisEvidence {
  version: 1;
  additionalChartsDelivered: number;
  candleFeedAttached: boolean;
  candleFailure?: 'read_timeout' | 'market_closed';
  marketContextAttached: boolean;
  calendar: 'events_attached' | 'no_events_returned' | 'not_attached' | 'not_confirmed';
}

export class APIError extends Error {
  status: number;
  code?: string;
  params?: Record<string, string | number>;
  /**
   * Erro original, quando este APIError so classifica uma falha que nasceu
   * fora da API (rede, abort, token do Clerk). A telemetria le daqui o nome e
   * a mensagem reais ("Failed to fetch", "Load failed"...), que a mensagem
   * deste objeto esconderia.
   */
  cause?: unknown;

  constructor(message: string, status: number, code?: string, cause?: unknown, params?: Record<string, string | number>) {
    super(message);
    this.name = 'APIError';
    this.status = status;
    this.code = code;
    this.cause = cause;
    this.params = params;
  }
}

/**
 * Converte a falha de transporte do `fetch` em APIError com codigo.
 * TypeError = a requisicao nao chegou a ter resposta (rede, CORS, DNS);
 * AbortError = o AbortController cortou. Qualquer outro erro volta intacto.
 */
function classifyTransportError(error: unknown, path: string): unknown {
  // Pelo nome, nao por `instanceof Error`: DOMException nem sempre herda de
  // Error (jsdom e navegadores mais antigos), e o abort chegaria cru.
  if ((error as { name?: unknown } | null)?.name === 'AbortError') {
    return new APIError(
      `Timeout ao conectar no backend (${API_BASE_URL}) em ${path}. Verifique se a API está online e tente novamente.`,
      0,
      'timeout',
      error,
    );
  }
  if (error instanceof TypeError) {
    return new APIError(
      `Não foi possível conectar ao backend (${API_BASE_URL}). Verifique VITE_API_URL, CORS e status da API.`,
      0,
      'network_error',
      error,
    );
  }
  return error;
}

export interface AIAnalysisResponse {
  id: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  recommendation?: Recommendation;
  /** Estado do copiloto; nas listas vem no topo, na analise aberta em `fullResponse`. */
  signalState?: SignalState;
  bias?: Bias;
  confidence?: number;
  symbol?: string | null;
  ticker?: string | null;
  asset?: string | null;
  timeframe?: string | null;
  period?: string | null;
  reasoning?: string;
  errorDetails?: import('./i18n/messages').DisplayMessage[] | null;
  errorMessage?: string | null;
  errorCode?: string | null;
  // O backend devolve isto (ai.service.ts) desde a Onda 2.2, mas a interface
  // nunca foi atualizada: o tsc quebrava em DashboardPage.tsx:848 desde 29/07.
  outcome?: string | null;
  /**
   * O que o MERCADO fez 48h depois (sweeper): WIN = TP1 antes do stop depois da
   * entrada, LOSS = stop antes, TIMEOUT, NO_FILL, ABSTAIN, INCOMPLETE,
   * UNTRACKABLE, ou null enquanto nao mediu. Nunca e o que o trader marcou.
   */
  marketOutcome?: string | null;
  /** R do Target 1 quando o mercado deu WIN (so na analise aberta, nao na lista). */
  marketTp1R?: number | null;
  /** Target 2 tambem foi tocado antes do stop (so com WIN). */
  marketTp2Hit?: boolean;
  /** Anotacao do trader (nota, setup, emocao, erros); null sem anotacao. */
  tradeNote?: TradeNote | null;
  /** Favorita (estrela do My Trades / Save da analise aberta). */
  isFavorite?: boolean;
  /** WATCH nas listas: nivel, validade e o desfecho do rastreador; null fora do WATCH. */
  watch?: WatchSummary | null;
  /** "I entered" num WATCH: a operacao que o trader registrou a partir desta leitura. */
  watchEntry?: WatchEntry | null;
  /** A analise anterior do mesmo setup era um WATCH: "From a watch on <data>" no My Trades. */
  fromWatch?: { analysisId: string; createdAt: string } | null;
  /** Valor da operacao informado pelo trader no My Trades (moeda da conta dele). */
  pnlAmount?: number | null;
  pnlPercent?: number | null;
  drawing_plan?: {
    elements: Array<Record<string, unknown>>;
  } | null;
  original_image_url?: string | null;
  annotated_image_url?: string | null;
  drawing_failed?: boolean;
  fullResponse?: {
    recommendation: Recommendation;
    signalState?: SignalState;
    watchPlan?: WatchPlan | null;
    /** Perfil de risco da conta nesta analise; ausente em analise antiga. */
    riskProfile?: RiskProfile;
    /** O que cada perfil decidiu (motor, 17/11/2026): abas de perfil dos niveis. */
    riskProfiles?: unknown;
    /** De onde sairam os niveis: velas reais ou estimados do print. Analise antiga: null. */
    dataMode?: 'real_data' | 'print' | null;
    /** Onde o preco esta, calculado pelo codigo do REAL DATA (modo leitura); null sem ele. */
    location?: PriceLocation | null;
    /** Chance calibrada de o preco chegar ao nivel do WATCH; null sem calibracao. */
    watchReach?: WatchReach | null;
    /** Qualidade do WATCH pelo historico; ausente fora do WATCH, sem regime de volatilidade ou em analise antiga. */
    watchQuality?: WatchQuality | null;
    /** Niveis do WATCH calculados pelo motor; ausente em analise antiga, null sem REAL DATA. */
    watchLevels?: WatchLevels | null;
    /** ENTER_NOW com C2 (2) ou C7 (7) em FAIL movimento atrasado (8), contra o 4h (9) ou forex (10); ausente fora disso. */
    entryWarnings?: number[];
    /** WATCH com niveis validos no recuo, mostrado como entrada pendente; ausente em analise antiga. */
    pendingEntry?: boolean;
    /** TP1 no proximo nivel (chave do /admin); ausente fora disso. */
    targetMoved?: boolean;
    /** NO_TRADE com REAL DATA: os dois lados do preco, pelo codigo; ausente em analise antiga. */
    levelMap?: LevelMap | null;
    /** Zonas fortes dos prints e os dois cenarios da mais proxima (18/12/2026); ausente em analise antiga. */
    zoneScenarios?: ZoneScenarios | null;
    /** NO_TRADE em que o validador recusou o plano do modelo: o preco que a IA marcou. */
    aiLevel?: AiLevel | null;
    /** Mudancas de estado escritas pelo codigo; analises muito antigas guardam so o texto. */
    validatorNotes?: Array<string | { from?: string; to?: string; reason: string }>;
    /** Contrato do motor; `no_trade_reason` e o motivo em uma linha do NO_TRADE. */
    engine?: {
      contract?: { no_trade_reason?: string | null; no_trade_reason_code?: string | null; no_trade_reason_params?: Record<string, string | number> } | null;
      /** Os leitores concordaram? `strongRead` = os 3 de acordo. */
      vote?: { agreement?: string; strongRead?: boolean; earlyMajority?: boolean; decidedBy?: string } | null;
      /** Leitor cuja prosa foi gravada; null = nenhum bateu com a decisao final (so o resumo do codigo). Ausente = analise antiga. */
      displayReader?: string | null;
    } | null;
    /** Resumo montado pelo codigo (motor novo, so analise nova com velas reais); a tela escreve a frase a partir dele. */
    codeSummary?: CodeSummary | null;
    /** O que as velas dizem sobre a direcao (motor novo). */
    candleBias?: CandleBias | null;
    /** Entrada escolhida pelo codigo: agora, no recuo ou no rompimento; null sem plano. */
    entryPlan?: { kind: 'now' | 'pullback' | 'breakout'; direction: 'long' | 'short'; entry: number; stopLoss: number; takeProfit1: number; takeProfit2: number | null; level: number; invalidation: number; tp1R: number } | null;
    /** Numeros do REAL DATA (RSI, volume); so aparece se o servidor os mandar. */
    bias: Bias;
    confidence: number;
    reasoning: string;
    evidence?: AnalysisEvidence;
    symbol?: string;
    ticker?: string;
    asset?: string;
    timeframe?: string;
    period?: string;
    drawing_plan?: {
      elements: Array<Record<string, unknown>>;
    } | null;
    original_image_url?: string | null;
    annotated_image_url?: string | null;
    drawing_failed?: boolean;
    analysis?: {
      symbol?: string;
      ticker?: string;
      asset?: string;
      timeframe?: string;
      period?: string;
      currentPrice?: number;
      entry?: number;
      stopLoss?: number;
      stopLossPercent?: number;
      takeProfit1?: number;
      takeProfit1Percent?: number;
      takeProfit2?: number;
      takeProfit2Percent?: number;
      riskRewardRatio?: string;
      confluenceScore?: number;
      factorsPresent?: number;
      technicalAnalysis?: string;
      keyIndicators?: string;
      identifiedPatterns?: string;
      riskFactors?: string;
      executiveSummary?: string;
      invalidationLevel?: number | null;
      invalidationNote?: string | null;
      entryType?: 'market' | 'limit' | 'stop' | null;
      entryCondition?: string | null;
      partialExitStrategy?: string | null;
      alternativeScenario?: string | null;
      trendStrength?: 'strong' | 'moderate' | 'weak' | null;
      trendStrengthNote?: string | null;
      multiTimeframeAlignment?: string | null;
      marketStructure?: {
        bias?: Bias;
      };
    };
  };
  imageUrl?: string;
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** "Ask about this analysis": uma pergunta respondida. */
export interface AnalysisQuestion {
  id: string;
  question: string;
  answer: string;
  createdAt: string;
}

export interface AnalysisQuestionsState {
  items: AnalysisQuestion[];
  /** Menor dos dois tetos (por analise e por dia). */
  remaining: number;
  perAnalysis: number;
}

export type CodeSummaryAction = 'buy_now' | 'sell_now' | 'buy_pullback' | 'sell_pullback' | 'buy_breakout' | 'sell_breakout' | 'wait';

export interface CodeSummary {
  action: CodeSummaryAction;
  waitReason: string | null;
  entry: number | null;
  stopLoss: number | null;
  takeProfit1: number | null;
  takeProfit2: number | null;
  level: number | null;
  turnsBuyAbove: number | null;
  turnsSellBelow: number | null;
  flippedFromPrior: boolean;
  /** O plano anterior do setup esta sob pressao e nao segura esta leitura. */
  priorUnderPressure?: boolean;
}

export interface CandleBias {
  direction: 'long' | 'short' | 'neutral';
  score: number;
  structure: 'up' | 'down' | 'mixed' | null;
  htfTrend: 'uptrend' | 'downtrend' | 'range' | null;
  vsEma50: 'above' | 'below' | null;
  htfVsEma50: 'above' | 'below' | null;
  stretched: boolean;
  /** Tempos graficos usados (escada do motor); ausente em analise antiga: o de direcao era 4h. */
  timeframes?: { chart: string; direction: string; setup: string } | null;
  /** RSI(14) e volume relativo da ultima vela (volume so em cripto). */
  rsi14?: number | null;
  relVolumeLast?: number | null;
}

export type SignalState = 'NO_TRADE' | 'WATCH' | 'ARMED' | 'ENTER_NOW';

/** Um nivel e a distancia dele ao preco, em ATR. */
export interface LevelDistance {
  price: number;
  atr: number;
}

/** Onde o preco esta (modo leitura), calculado pelo codigo a partir do REAL DATA. */
export interface PriceLocation {
  price: number;
  atr: number;
  rangePosPct: number | null;
  htfTrend: 'uptrend' | 'downtrend' | 'range' | null;
  invalidation: LevelDistance | null;
  support: LevelDistance | null;
  resistance: LevelDistance | null;
  planLevel: LevelDistance | null;
}

/** Chance calibrada de o preco chegar ao nivel do WATCH dentro da validade. */
export interface WatchReach {
  probability: number;
  candles: number;
}

/** Qualidade do WATCH pelo historico (16/12/2026): "fraco" = o alerta chega so como aviso de preco. */
export interface WatchQuality {
  grade: 'bom' | 'fraco';
  reasons: Array<'vol_regime_low' | 'vol_regime_high' | 'reach_above_60'>;
}

/** WATCH: os niveis que o motor usaria se destravasse no nivel (TP1 com teto de 1,5R). */
export interface WatchLevels {
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number | null;
  tp1R: number;
  riskAtr: number;
}

/**
 * WATCH como pendente (03/11/2026). pending = sem linha no rastreador ainda;
 * reached/expired/invalidated = o que o preco fez com o nivel dentro da
 * validade; unavailable = o rastreador nao teve velas do ativo.
 */
export type WatchOutcome = 'pending' | 'reached' | 'expired' | 'invalidated' | 'unavailable';

/** Operacao que o trader registrou a partir de um WATCH (plano no nivel). */
export interface WatchEntry {
  plan: 'level';
  direction: 'long' | 'short';
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  rr: number;
  at: string;
}

export interface WatchSummary {
  direction: 'long' | 'short';
  level: number;
  invalidation: number;
  validForCandles: number;
  /** Hora da analise + validade x tempo grafico; null sem tempo grafico conhecido. */
  expiresAt: string | null;
  outcome: WatchOutcome;
  /** Aonde o preco foi depois de tocar o nivel (rastreador). Mercado, nunca resultado de operacao. */
  afterReach?: 'target' | 'invalidation' | 'neither' | null;
  /** R ate o alvo medido pelo rastreador; so com afterReach 'target'. */
  targetR?: number | null;
  /** O ativo tem fonte de preco (alerta de nivel). */
  alertAvailable: boolean;
  setupId?: string | null;
  /** Geometria valida no nivel; null ou ausente = so nivel e invalidacao. */
  plan?: { entry: number; stopLoss: number; takeProfit1: number; tp1R: number } | null;
  /** Area de entrada do plano; ausente em resposta antiga. */
  zone?: { low: number; high: number };
  /** Entrada no fechamento alem do nivel; senao, no recuo a area. */
  breakout?: boolean;
  /** Desfecho cru do rastreador (WIN, LOSS, MISSED, EXPIRED, INVALIDATED, TIMEOUT...); null sem medicao. */
  trackOutcome?: string | null;
}

/** Preco do plano recusado por risco. Analise antiga traz so `price`. */
export interface AiLevel {
  price: number;
  direction?: 'long' | 'short';
  invalidation?: number;
  validForCandles?: number;
  reason?: string;
}

/** Um lado do mapa de niveis do NO_TRADE: o nivel mais proximo e o seguinte. */
export interface LevelMapSide {
  level: number;
  atr: number;
  next: number | null;
  nextAtr: number | null;
}

export interface StrongZone {
  low: number;
  high: number;
  side: 'above' | 'below' | 'at';
  what: string;
  chart: number;
}

/** Texto por cima da decisao (zone-scenarios.ts no backend); nunca muda o plano. */
export interface ZoneScenarios {
  zones: StrongZone[];
  nearest: { reaction: string; breakout: string; plan: 'behind' | 'ahead' | 'none' } | null;
  needsHigherTimeframe: boolean;
}

export interface LevelMap {
  price: number;
  atr: number;
  above: LevelMapSide | null;
  below: LevelMapSide | null;
}

/** Plano do WATCH (v10.1): o codigo calcula entrada e stop quando a vela de gatilho fechar. */
export interface WatchPlan {
  direction: 'long' | 'short';
  triggerType: 'zone_reaction' | 'sweep_reclaim' | 'breakout_close';
  zoneLow: number;
  zoneHigh: number;
  invalidation: number;
  target1: number;
  target2: number | null;
  validForCandles: number;
  trigger: string;
}

export interface CreateAnalysisPayload {
  imageFile?: File;
  base64Image?: string;
  analysisType?: 'quick' | 'deep';
  userLanguage?: string;
  /** Gráficos de timeframe maior (top-down) — opcionais, base64. */
  htfBase64Images?: string[];
  /** Atualizacao de um setup acompanhado (o servidor confere dono e status). */
  setupId?: string;
  /** O ativo que a pessoa indicou para este grafico; o motor so usa se a imagem nao mostrar. */
  hintSymbol?: string;
  hintTimeframe?: string;
}

export interface AnalysisUsageResponse {
  /** 'free' ou o plano do assinante (starter, weekly, e os legados pro/elite). */
  plan: string;
  period: 'monthly' | 'weekly';
  /** Ciclo de cobranca do assinante; null no gratis e no acesso manual. */
  billingCycle?: 'weekly' | 'monthly' | 'yearly' | null;
  periodStart: string;
  total: number | null;
  used: number;
  remaining: number | null;
  isUnlimited: boolean;
  canAnalyze: boolean;
  tickBalance?: number;
  /**
   * Contagem REAL de analises concluidas, de todos os tempos, vinda de um
   * count() no banco. Opcional porque um backend mais antigo nao devolve.
   * NAO confundir com `used`, que e o consumo do periodo.
   */
  analysesAllTime?: number;
  /**
   * Cota gratis (so plano free): 3 analises com sinal (BUY/SELL) ou 10 no total.
   * `total`/`used`/`remaining` acima falam dos SINAIS; o total de 10 vem aqui.
   * Opcionais porque um backend mais antigo nao devolve.
   */
  signalsUsed?: number;
  signalsLimit?: number;
  totalUsed?: number;
  totalLimit?: number;
  /**
   * Gratis esgotado (05/10/2026): historico completo, diario e marcar resultado
   * ficam para quem assina; o servidor responde 402 `free_quota_exhausted`.
   */
  freeLocked?: boolean;
  /** Assinatura encerrada: modo leitura com o historico inteiro aberto. */
  formerSubscriber?: boolean;
  /** Assinante com assinatura da Stripe (tem portal). O acesso manual nao tem. */
  billingManageable?: boolean;
  /** Trial de 3 dias (sem cartao). null/ausente = regra antiga ou assinante. */
  trial?: TrialUsage | null;
  /** Plano Free (gratis esgotado): 1 analise de print a cada `everyDays` dias. */
  freePlan?: FreePlanUsage | null;
  /** Trial recusado pelo anti-abuso (e-mail, rede); `message` vem do servidor. */
  trialBlocked?: { code: string; message: string } | null;
  /** Opiniao que vale analises: `available` = a conta ainda pode enviar (uma vez). */
  feedbackReward?: { available: boolean; analyses: number };
}

export interface FreePlanUsage {
  /** A analise da semana esta livre agora. */
  available: boolean;
  /** Quando libera a proxima (null = livre ou presa por analise em andamento). */
  nextAnalysisAt: string | null;
  everyDays: number;
}

export type TrialPaywall = 'daily_limit' | 'day3_quota' | 'fourth_day' | 'expired';

export interface TrialUsage {
  dayIndex: number;
  daysTotal: number;
  usedToday: number;
  limitToday: number;
  remainingToday: number;
  daysUsed: number;
  status: 'active' | 'ended';
  /** O que mostrar agora: null = pode analisar; daily_limit = volte amanha; o resto = acabou. */
  paywall: TrialPaywall | null;
  windowEndsAt: string;
  timezone?: string;
  /** Next local day only when it precedes the window end; null means no next quota. */
  nextAvailableAt?: string | null;
}

// ── Estado da operacao (13/10/2026) ─────────────────────────────────────────
export type TradeStatus = 'suggested' | 'pending_order' | 'in_trade' | 'closed' | 'cancelled' | 'expired';
export type TradeCloseReason = 'target_hit' | 'stop_hit' | 'breakeven' | 'manual' | 'invalidated' | 'cancelled';
export type TradeSituation = 'on_track' | 'near_target' | 'near_stop' | 'invalidated' | 'target_hit' | 'stop_hit' | 'unclear';
export type TradeAction = 'hold' | 'move_stop_to_breakeven' | 'partial_exit' | 'exit' | 'cancel_order' | 'wait';

export interface TradeCheckResult {
  situation: TradeSituation;
  action: TradeAction;
  reason: string;
  watch: string;
  priceReadable: boolean;
  readPrice: number | null;
  needsCurrentPrice: boolean;
  decidedByPrice: boolean;
}

export interface TradeView {
  analysisId: string;
  status: TradeStatus;
  direction: 'BUY' | 'SELL';
  symbol: string | null;
  timeframe: string | null;
  entryPrice: number | null;
  plannedEntry: number | null;
  stopLoss: number | null;
  target: number | null;
  closeReason: TradeCloseReason | null;
  timeline: Array<{ status: TradeStatus; at: string; entryPrice?: number | null; closeReason?: TradeCloseReason | null }>;
  checks: Array<{ id: string; createdAt: string; currentPrice: number | null; result: TradeCheckResult }>;
  checksLeft: number;
  analysisCreatedAt: string;
  /** Stop e TP1 vigiados enquanto a operacao esta aberta (aviso por Telegram, celular ou e-mail). */
  alerts: Array<{ label: 'stop' | 'tp1'; level: number; status: 'active' | 'triggered'; triggeredAt: string | null }>;
  /** O ativo tem fonte de preco; sem fonte nao ha alerta. */
  alertsAvailable: boolean;
}

export const tradeQueryKey = (analysisId: string) => ['trade', analysisId] as const;

/** Simbolo para mostrar: sem o prefixo da corretora (FX:XAUUSD -> XAUUSD). */
export function displayAsset(symbol: string | null | undefined): string {
  return String(symbol || '').replace(/^[A-Za-z0-9_]+:/, '') || 'N/A';
}

/** "Seu espelho" (02/12/2026): calculado no servidor so com os resultados que a pessoa marcou. */
export interface TradeMirror {
  closed: number;
  minSample: number;
  bestContext: { symbol: string; timeframe: string; hourBandUtc: number | null; trades: number; wins: number; winRate: number } | null;
  contextMissing: number;
  costlyHabit: { habit: 'watch_entry' | 'watch_level_unreached' | 'high_volatility'; trades: number; wins: number; winRate: number; othersWinRate: number } | null;
  habitMissing: number;
}

/** "Seu mes no Tickrify": mes fechado anterior (UTC), so contagens e R; nunca dinheiro. */
export interface MonthlyRecap {
  month: string;
  analyses: number;
  setupsFollowed: number;
  closed: number;
  wins: number;
  winRate: number | null;
  minClosedForRate: number;
  topSymbol: { symbol: string; analyses: number } | null;
  bestTrade: { symbol: string | null; r: number } | null;
}

export interface OpenTrade {
  analysisId: string;
  status: TradeStatus;
  symbol: string | null;
  timeframe: string | null;
  direction: 'BUY' | 'SELL';
  /** Quando abriu (ou virou ordem pendente). */
  since: string;
  updatedAt: string;
}

/** Analise do mesmo ativo nas ultimas 2h: a tela oferece atualizar em vez de comecar do zero. */
export interface RecentSameAsset {
  analysisId: string;
  symbol: string;
  timeframe: string | null;
  createdAt: string;
  signalState: string | null;
}

/** Fuso IANA do navegador (ex.: America/Sao_Paulo), ou null. */
export function browserTimezone(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === 'string' && /^[A-Za-z0-9_+\-/]{1,64}$/.test(tz) ? tz : null;
  } catch {
    return null;
  }
}

/** O servidor recusou porque as analises gratis acabaram (rotas de operacao). */
export function isFreeQuotaExhausted(error: unknown): boolean {
  return error instanceof APIError && error.status === 402 && error.code === 'free_quota_exhausted';
}

/**
 * Espelha `StrategyProfile` do backend (`common/strategy/strategy-profile.ts`).
 * Os campos aqui são `string[]`/`string` propositalmente soltos (não os
 * literais exatos da whitelist): a validação de verdade mora no backend
 * (`sanitizeStrategyProfile`), que descarta em silêncio qualquer valor fora
 * da lista. Duplicar os literais aqui só criaria dois lugares para
 * divergirem sem nenhum ganho de segurança real.
 */
export interface StrategyProfileDto {
  timeframes: string[];
  sessions: string[];
  instruments: string[];
  setups: string[];
  direction: string;
  minRiskReward: number;
}

export type RiskProfile = 'conservative' | 'balanced' | 'aggressive';

/** Corpo do PUT /api/ai/strategy: o perfil de estrategia mais o perfil de risco. */
export type StrategySaveBody = StrategyProfileDto & { riskProfile?: RiskProfile };

/** Recorte do que o painel consome de `GET /api/auth/me`. */
export interface UserProfile {
  id?: string;
  email?: string | null;
  acquisitionSource?: string | null;
}

class APIClient {
  private static readonly REQUEST_TIMEOUT_MS = 15000;
  private static readonly ANALYZE_TIMEOUT_MS = 150_000;
  // 5 min. ESTE NÚMERO ESTÁ ACOPLADO AO BACKEND — não mexa em um sem o outro.
  //
  // Era 180s, dimensionado para AI_ANALYZE_TIMEOUT_MS=55s (55 + 5 + 55 + 30 + 55).
  // Com modelo de raciocínio (GPT-5+) uma única tentativa passa de 55s, então o
  // backend sobe para ~120s — e aí 180s aqui deixaria de cobrir sequer duas
  // tentativas. O modo de falha é traiçoeiro: o worker CONCLUI a análise e grava
  // no histórico, mas a tela já desistiu e mostra erro. O usuário vê falha numa
  // análise que existe e que ele pagou.
  //
  // 300s cobre 2 tentativas de 120s com backoff. Três tentativas fariam o
  // usuário esperar 6,5 min, o que não é aceitável de qualquer forma.
  private static readonly POLL_TIMEOUT_MS = 300_000;
  // Com 1 s por tentativa (pollDelayMs), 200 tentativas nunca chegam antes do
  // teto de tempo acima.
  private static readonly POLL_MAX_ATTEMPTS = 200;

  private getAuthHeader(token: string | null): HeadersInit {
    return token ? { 'Authorization': `Bearer ${token}` } : {};
  }

  private async getRuntimeFreshToken(): Promise<string | null> {
    try {
      if (typeof window === 'undefined') {
        return null;
      }

      const clerk = (
        window as {
          Clerk?: {
            session?: {
              getToken?: (options?: { skipCache?: boolean }) => Promise<string | null>;
            };
          };
        }
      ).Clerk;

      return clerk?.session?.getToken?.({ skipCache: true }) ?? null;
    } catch {
      return null;
    }
  }

  private async request(
    path: string,
    init: RequestInit,
    fallbackMessage: string,
    timeoutMs = APIClient.REQUEST_TIMEOUT_MS,
    getFreshToken?: FreshTokenGetter,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const tokenProvider = getFreshToken ?? (() => this.getRuntimeFreshToken());

      // ⚠️ SEM `await` AQUI, DE PROPÓSITO — não "arrume" isto sem ler o parágrafo.
      //
      // Retornar a promise sem aguardar faz o `finally` limpar o timer
      // IMEDIATAMENTE, o que na prática deixa o AbortController inerte: o
      // timeout de 15s nunca dispara. Isso é um bug ADORMECIDO e conhecido
      // (anotado em 19/08/2026), mas acordá-lo agora quebraria produção: o
      // Render é plano free e HIBERNA, com cold start de 30–60s. Com o timeout
      // ativo, a primeira requisição depois da hibernação abortaria em 15s e o
      // usuário veria "Timeout ao conectar no backend" — justamente na primeira
      // impressão.
      //
      // Consertar de verdade exige, nesta ordem: subir REQUEST_TIMEOUT_MS acima
      // do cold start (ou assinar o plano pago do Render) e SÓ ENTÃO adicionar
      // o await. Enquanto isso, as migalhas são registradas por handlers
      // encadeados, que não alteram o fluxo de controle em nada.
      return fetchWithAuthRetry(
        buildApiUrl(path),
        {
          ...init,
          signal: controller.signal,
        },
        tokenProvider,
      )
        .then((resposta) => {
          // Migalha só em FALHA: registrar toda chamada bem-sucedida encheria o
          // anel de 30 posições com ruído e empurraria para fora justamente o
          // erro que interessa. Nada do corpo entra — só rota e status.
          if (!resposta.ok) {
            registrarMigalha('api', `${init.method ?? 'GET'} ${path} → ${resposta.status}`);
          }
          return resposta;
        })
        .catch((erro: unknown) => {
          registrarMigalha(
            'erro',
            `falha de rede em ${path}: ${erro instanceof Error ? erro.name : 'desconhecida'}`,
          );
          // Sem o `await` acima, o catch deste metodo nunca ve erro assincrono:
          // a classificacao tem de acontecer AQUI, senao TypeError de rede sobe
          // cru e o painel registra `analysis_failed { code: "unknown" }`.
          // Erro que nao e de transporte segue intacto.
          throw classifyTransportError(erro, path);
        });
    } catch (error) {
      const classified = classifyTransportError(error, path);
      throw classified instanceof APIError
        ? classified
        : new APIError(fallbackMessage, 0, undefined, error);
    } finally {
      clearTimeout(timer);
    }
  }

  private async buildApiError(response: Response, fallbackMessage: string): Promise<APIError> {
    const error = await response.json().catch(() => ({}));
    // Older endpoints put their structured error inside message as JSON.
    let details = error;
    if (typeof error.message === 'string') {
      try {
        const nested = JSON.parse(error.message);
        if (nested && typeof nested === 'object' && typeof nested.code === 'string') details = nested;
      } catch { /* ordinary legacy message */ }
    }
    const rawMessage = details.message || fallbackMessage;
    const message = typeof rawMessage === 'string' ? rawMessage : JSON.stringify(rawMessage);
    const code = details.code || error.error || undefined;
    return new APIError(message, response.status, code, undefined, details.params);
  }

  async createAnalysis(
    payload: CreateAnalysisPayload,
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ): Promise<AIAnalysisResponse> {
    const formData = new FormData();

    if (payload.imageFile) {
      formData.append('image', payload.imageFile);
    }

    if (payload.base64Image) {
      formData.append('base64Image', payload.base64Image);
    }

    if (payload.analysisType) {
      formData.append('analysisType', payload.analysisType);
    }

    if (payload.userLanguage) {
      formData.append('userLanguage', payload.userLanguage);
    }

    if (payload.htfBase64Images && payload.htfBase64Images.length > 0) {
      if (payload.htfBase64Images[0]) formData.append('htfBase64Image1', payload.htfBase64Images[0]);
      if (payload.htfBase64Images[1]) formData.append('htfBase64Image2', payload.htfBase64Images[1]);
    }

    // Fuso do navegador: no trial de 3 dias, o dia de uso e o dia da pessoa.
    const timezone = browserTimezone();
    if (timezone) formData.append('timezone', timezone);
    if (payload.setupId) {
      formData.append('setupId', payload.setupId);
    }
    if (payload.hintSymbol) {
      formData.append('hintSymbol', payload.hintSymbol);
      if (payload.hintTimeframe) formData.append('hintTimeframe', payload.hintTimeframe);
    }

    const response = await this.request(
      '/api/ai/analyze',
      {
        method: 'POST',
        headers: {
          ...this.getAuthHeader(token),
        },
        body: formData,
      },
      'Failed to create analysis',
      APIClient.ANALYZE_TIMEOUT_MS,
      getFreshToken,
    );

    if (!response.ok) {
      throw await this.buildApiError(response, 'Failed to create analysis');
    }

    return response.json();
  }

  async getAnalysis(
    analysisId: string,
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ): Promise<AIAnalysisResponse> {
    const response = await this.request(
      `/api/ai/analysis/${analysisId}`,
      {
        method: 'GET',
        headers: {
          ...this.getAuthHeader(token),
        },
      },
      'Failed to get analysis',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );

    if (!response.ok) {
      throw await this.buildApiError(response, 'Failed to get analysis');
    }

    return response.json();
  }

  /**
   * Historico do usuario. `cursor` e o id da ULTIMA analise ja recebida; a
   * pagina seguinte comeca depois dela. Sem cursor, volta a primeira pagina.
   */
  async listAnalyses(
    token: string | null,
    limit = 20,
    getFreshToken?: FreshTokenGetter,
    cursor?: string | null,
  ): Promise<AIAnalysisResponse[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit || 20)));
    const cursorParam = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
    const response = await this.request(
      `/api/ai/analyses?limit=${safeLimit}${cursorParam}`,
      {
        method: 'GET',
        headers: {
          ...this.getAuthHeader(token),
        },
      },
      'Failed to list analyses',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );

    if (!response.ok) {
      throw await this.buildApiError(response, 'Failed to list analyses');
    }

    return response.json();
  }

  /** Diario: analises concluidas em [from, to), no mesmo formato da lista. */
  async getJournal(
    token: string | null,
    from: string,
    to: string,
    getFreshToken?: FreshTokenGetter,
  ): Promise<{ items: AIAnalysisResponse[]; truncated: boolean }> {
    const response = await this.request(
      `/api/ai/journal?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      {
        method: 'GET',
        headers: {
          ...this.getAuthHeader(token),
        },
      },
      'Failed to load journal',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );

    if (!response.ok) {
      throw await this.buildApiError(response, 'Failed to load journal');
    }

    return response.json();
  }

  async getAnalysisUsage(
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ): Promise<AnalysisUsageResponse> {
    const timezone = browserTimezone();
    const response = await this.request(
      timezone ? `/api/ai/usage?tz=${encodeURIComponent(timezone)}` : '/api/ai/usage',
      {
        method: 'GET',
        headers: {
          ...this.getAuthHeader(token),
        },
      },
      'Failed to fetch analysis usage',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );

    if (!response.ok) {
      throw await this.buildApiError(response, 'Failed to fetch analysis usage');
    }

    return response.json();
  }

  /**
   * Chama GET /api/auth/me.
   *
   * ⚠️ MOTIVO DE EXISTIR (17/08/2026): este endpoint NUNCA era chamado pelo
   * frontend — busca por "auth/me" no `src/` inteiro devolvia ZERO resultados.
   * E ele e o unico gatilho de `backfillEmailAndWelcome` no backend. Resultado:
   * `User.email` ficava NULL para TODO mundo (20 de 20 contas conferidas em
   * producao) e o **e-mail de boas-vindas nunca foi enviado a ninguem** desde
   * que foi escrito, em julho. O backend estava certo; ninguem batia na porta.
   *
   * Best-effort: qualquer falha aqui e engolida por quem chama. Isto NAO pode
   * quebrar o carregamento do painel.
   */
  async syncUserProfile(
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ): Promise<UserProfile | null> {
    const response = await this.request(
      '/api/auth/me',
      {
        method: 'GET',
        headers: {
          ...this.getAuthHeader(token),
        },
      },
      'Failed to sync user profile',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );
    /* Passou a devolver o perfil para o painel saber se a pergunta de origem
     * ja foi respondida. Quem ignora o retorno (o useEffect do DashboardPage)
     * continua funcionando igual. */
    return (await response.json().catch(() => null)) as UserProfile | null;
  }

  /**
   * Origem declarada pela propria pessoa.
   *
   * Existe porque a atribuicao tecnica nao respondeu de onde vieram os tres
   * primeiros assinantes: o PostHog so ve quem aceita cookies, o
   * `$initial_utm_source` do projeto vem vazio, e UTM morre no primeiro
   * retorno direto. Uma pergunta de um clique nao tem nenhum desses furos.
   */
  async setAcquisitionSource(
    payload: { source: string; detail?: string },
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ): Promise<void> {
    await this.request(
      '/api/auth/acquisition-source',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.getAuthHeader(token),
        },
        body: JSON.stringify(payload),
      },
      'Failed to save acquisition source',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );
  }

  async setTechnicalAttribution(
    payload: TechnicalAttributionPayload,
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ): Promise<void> {
    await this.request(
      '/api/auth/technical-attribution',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.getAuthHeader(token),
        },
        body: JSON.stringify(payload),
      },
      'Failed to save technical attribution',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );
  }

  /** CompleteRegistration pela Conversions API (o backend confere conta nova e aceite). */
  async sendAdsSignup(
    payload: { adsConsent: boolean; fbp?: string; fbc?: string },
    token: string | null,
  ): Promise<void> {
    await this.request(
      '/api/auth/ads-signup',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.getAuthHeader(token),
        },
        body: JSON.stringify(payload),
      },
      'Failed to send signup signal',
      APIClient.REQUEST_TIMEOUT_MS,
    );
  }

  async setFavorite(
    analysisId: string,
    isFavorite: boolean,
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ): Promise<{ id: string; isFavorite: boolean }> {
    const response = await this.request(
      `/api/ai/analysis/${analysisId}/favorite`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...this.getAuthHeader(token),
        },
        body: JSON.stringify({ isFavorite }),
      },
      'Failed to set favorite',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );

    if (!response.ok) {
      throw await this.buildApiError(response, 'Failed to set favorite');
    }

    return response.json();
  }

  async listQuestions(analysisId: string, token: string | null, getFreshToken?: FreshTokenGetter): Promise<AnalysisQuestionsState> {
    const response = await this.request(
      `/api/ai/analysis/${analysisId}/questions`,
      { method: 'GET', headers: this.getAuthHeader(token) },
      'Failed to load questions',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );
    if (!response.ok) throw await this.buildApiError(response, 'Failed to load questions');
    return response.json();
  }

  async askQuestion(
    analysisId: string,
    question: string,
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ): Promise<{ item: AnalysisQuestion; remaining: number; perAnalysis: number }> {
    const response = await this.request(
      `/api/ai/analysis/${analysisId}/questions`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.getAuthHeader(token) },
        body: JSON.stringify({ question }),
      },
      'Failed to ask',
      // Teto do servidor e 15 s; folga para a rede.
      25_000,
      getFreshToken,
    );
    if (!response.ok) throw await this.buildApiError(response, 'Failed to ask');
    return response.json();
  }

  async setTradeNote(
    analysisId: string,
    body: TradeNote,
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ): Promise<{ id: string; tradeNote: TradeNote | null }> {
    const response = await this.request(
      `/api/ai/analysis/${analysisId}/note`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...this.getAuthHeader(token),
        },
        body: JSON.stringify(body),
      },
      'Failed to save note',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );

    if (!response.ok) {
      throw await this.buildApiError(response, 'Failed to save note');
    }

    return response.json();
  }

  /** "I entered" num WATCH: `body` nulo desfaz o registro. */
  async setWatchEntry(
    analysisId: string,
    body: { plan: WatchEntry['plan']; entry: number } | null,
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ): Promise<{ id: string; watchEntry: WatchEntry | null }> {
    const response = await this.request(
      `/api/ai/analysis/${analysisId}/watch-entry`,
      {
        method: body ? 'PUT' : 'DELETE',
        headers: { 'Content-Type': 'application/json', ...this.getAuthHeader(token) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      'Failed to log trade',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );
    if (!response.ok) {
      throw await this.buildApiError(response, 'Failed to log trade');
    }
    return response.json();
  }

  async setOutcome(
    analysisId: string,
    payload: { outcome: string | null; pnlPercent?: number | null; pnlAmount?: number | null },
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ): Promise<{ id: string; outcome: string | null; pnlPercent: number | null; pnlAmount: number | null }> {
    const response = await this.request(
      `/api/ai/analysis/${analysisId}/outcome`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...this.getAuthHeader(token),
        },
        body: JSON.stringify(payload),
      },
      'Failed to set outcome',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );

    if (!response.ok) {
      throw await this.buildApiError(response, 'Failed to set outcome');
    }

    return response.json();
  }

  /** Estado da operacao: GET (ver), PUT (marcar), POST check (gerenciamento), open e match. */
  private async tradesCall<T>(
    path: string,
    init: RequestInit,
    token: string | null,
    getFreshToken?: FreshTokenGetter,
    timeoutMs = APIClient.REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    const response = await this.request(
      `/api/trades${path}`,
      { ...init, headers: { ...(init.headers ?? {}), ...this.getAuthHeader(token) } },
      'Trade request failed',
      timeoutMs,
      getFreshToken,
    );
    if (!response.ok) throw await this.buildApiError(response, 'Trade request failed');
    return response.json() as Promise<T>;
  }

  getTrade(analysisId: string, token: string | null, getFreshToken?: FreshTokenGetter) {
    return this.tradesCall<TradeView>(`/${encodeURIComponent(analysisId)}`, { method: 'GET' }, token, getFreshToken);
  }

  markTrade(
    analysisId: string,
    body: { status: 'pending_order' | 'in_trade' | 'closed' | 'cancelled'; entryPrice?: number; closeReason?: TradeCloseReason },
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ) {
    return this.tradesCall<TradeView>(
      `/${encodeURIComponent(analysisId)}`,
      { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      token,
      getFreshToken,
    );
  }

  checkTrade(
    analysisId: string,
    payload: { imageFile?: File; base64Image?: string; currentPrice?: number | null; userLanguage?: string },
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ) {
    const form = new FormData();
    if (payload.imageFile) form.append('image', payload.imageFile);
    if (payload.base64Image) form.append('base64Image', payload.base64Image);
    if (payload.currentPrice != null && Number.isFinite(payload.currentPrice)) form.append('currentPrice', String(payload.currentPrice));
    if (payload.userLanguage) form.append('userLanguage', payload.userLanguage);
    return this.tradesCall<{ result: TradeCheckResult; view: TradeView }>(
      `/${encodeURIComponent(analysisId)}/check`,
      { method: 'POST', body: form },
      token,
      getFreshToken,
      APIClient.ANALYZE_TIMEOUT_MS,
    );
  }

  getTradeMirror(token: string | null, getFreshToken?: FreshTokenGetter) {
    return this.tradesCall<TradeMirror>('/mirror', { method: 'GET' }, token, getFreshToken);
  }

  getMonthlyRecap(token: string | null, getFreshToken?: FreshTokenGetter) {
    return this.tradesCall<{ recap: MonthlyRecap | null }>('/recap', { method: 'GET' }, token, getFreshToken);
  }

  listOpenTrades(token: string | null, getFreshToken?: FreshTokenGetter) {
    return this.tradesCall<{ trades: OpenTrade[] }>('/open', { method: 'GET' }, token, getFreshToken);
  }

  matchTrade(payload: { imageFile?: File; base64Image?: string; hintSymbol?: string }, token: string | null, getFreshToken?: FreshTokenGetter) {
    const form = new FormData();
    if (payload.imageFile) form.append('image', payload.imageFile);
    if (payload.base64Image) form.append('base64Image', payload.base64Image);
    if (payload.hintSymbol) form.append('hintSymbol', payload.hintSymbol);
    return this.tradesCall<{ symbol: string | null; matches: OpenTrade[]; recent?: RecentSameAsset[] }>('/match', { method: 'POST', body: form }, token, getFreshToken);
  }

  async getStrategy(
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ): Promise<{ profile: StrategyProfileDto | null; riskProfile?: RiskProfile; paid: boolean }> {
    const response = await this.request(
      '/api/ai/strategy',
      {
        method: 'GET',
        headers: {
          ...this.getAuthHeader(token),
        },
      },
      'Failed to fetch strategy profile',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );

    if (!response.ok) {
      throw await this.buildApiError(response, 'Failed to fetch strategy profile');
    }

    return response.json();
  }

  async saveStrategy(
    profile: StrategySaveBody,
    token: string | null,
    getFreshToken?: FreshTokenGetter,
  ): Promise<{ profile: StrategyProfileDto | null; riskProfile?: RiskProfile }> {
    const response = await this.request(
      '/api/ai/strategy',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...this.getAuthHeader(token),
        },
        body: JSON.stringify(profile),
      },
      'Failed to save strategy profile',
      APIClient.REQUEST_TIMEOUT_MS,
      getFreshToken,
    );

    if (!response.ok) {
      throw await this.buildApiError(response, 'Failed to save strategy profile');
    }

    return response.json();
  }

  async waitForAnalysisCompletion(
    analysisId: string,
    token: string | null,
    initialAnalysis?: AIAnalysisResponse,
    getFreshToken?: FreshTokenGetter,
  ): Promise<AIAnalysisResponse> {
    let analysis =
      initialAnalysis ?? (await this.getAnalysis(analysisId, token, getFreshToken));
    const startedAt = Date.now();
    let attempts = 0;

    while (analysis.status === 'pending' || analysis.status === 'processing') {
      attempts += 1;
      const elapsedMs = Date.now() - startedAt;

      if (attempts > APIClient.POLL_MAX_ATTEMPTS || elapsedMs >= APIClient.POLL_TIMEOUT_MS) {
        throw new APIError(
          'A análise demorou mais que o esperado. Tente novamente em instantes.',
          408,
          'analysis_timeout',
        );
      }

      await new Promise((resolve) => setTimeout(resolve, pollDelayMs(Date.now() - startedAt)));
      analysis = await this.getAnalysis(analysisId, token, getFreshToken);
    }

    return analysis;
  }
}

// Intervalo entre checagens da analise pendente. A mediana fica pronta em ~22 s,
// entao checar a cada 1 s ate 60 s; depois disso so analise que caiu em nova
// tentativa no servidor, checada a cada 3 s.
export function pollDelayMs(elapsedMs: number): number {
  return elapsedMs < 60_000 ? 1000 : 3000;
}

export const apiClient = new APIClient();

// React Hook for API calls with auth
export function useAPIClient() {
  const { getToken } = useAuth();
  const getFreshToken = useCallback(() => getToken({ skipCache: true }), [getToken]);

  // Token inicial de cada chamada: o do CACHE do Clerk (instantaneo; ele renova
  // sozinho antes de vencer). O token forcado (`getFreshToken`) fica so para a
  // repeticao depois de um 401, em fetchWithAuthRetry.
  // Se o Clerk lancar aqui, a requisicao nem sai do navegador; sem esta
  // conversao a falha chegava ao painel como "unknown".
  const getInitialToken = useCallback(async () => {
    try {
      return await getToken();
    } catch (error) {
      throw new APIError('Could not get the session token', 0, 'auth_token_failed', error);
    }
  }, [getToken]);

  const createAnalysis = useCallback(async (payload: CreateAnalysisPayload) => {
    const token = await getInitialToken();
    return apiClient.createAnalysis(payload, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const getAnalysis = useCallback(async (analysisId: string) => {
    const token = await getInitialToken();
    return apiClient.getAnalysis(analysisId, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const listAnalyses = useCallback(async (limit?: number, cursor?: string | null) => {
    const token = await getInitialToken();
    return apiClient.listAnalyses(token, limit, getFreshToken, cursor);
  }, [getFreshToken, getInitialToken]);

  const getJournal = useCallback(async (from: string, to: string) => {
    const token = await getInitialToken();
    return apiClient.getJournal(token, from, to, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const getAnalysisUsage = useCallback(async () => {
    const token = await getInitialToken();
    return apiClient.getAnalysisUsage(token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const syncUserProfile = useCallback(async () => {
    const token = await getInitialToken();
    return apiClient.syncUserProfile(token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const setAcquisitionSource = useCallback(async (payload: { source: string; detail?: string }) => {
    const token = await getInitialToken();
    return apiClient.setAcquisitionSource(payload, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const setTechnicalAttribution = useCallback(async (payload: TechnicalAttributionPayload) => {
    const token = await getInitialToken();
    return apiClient.setTechnicalAttribution(payload, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const setOutcome = useCallback(async (
    analysisId: string,
    payload: { outcome: string | null; pnlPercent?: number | null; pnlAmount?: number | null },
  ) => {
    const token = await getInitialToken();
    return apiClient.setOutcome(analysisId, payload, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const setWatchEntry = useCallback(async (analysisId: string, body: { plan: WatchEntry['plan']; entry: number }) => {
    const token = await getInitialToken();
    return apiClient.setWatchEntry(analysisId, body, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const clearWatchEntry = useCallback(async (analysisId: string) => {
    const token = await getInitialToken();
    return apiClient.setWatchEntry(analysisId, null, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const setFavorite = useCallback(async (analysisId: string, isFavorite: boolean) => {
    const token = await getInitialToken();
    return apiClient.setFavorite(analysisId, isFavorite, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const listQuestions = useCallback(async (analysisId: string) => {
    const token = await getInitialToken();
    return apiClient.listQuestions(analysisId, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const askQuestion = useCallback(async (analysisId: string, question: string) => {
    const token = await getInitialToken();
    return apiClient.askQuestion(analysisId, question, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const setTradeNote = useCallback(async (analysisId: string, body: TradeNote) => {
    const token = await getInitialToken();
    return apiClient.setTradeNote(analysisId, body, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const getStrategy = useCallback(async () => {
    const token = await getInitialToken();
    return apiClient.getStrategy(token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const getTrade = useCallback(async (analysisId: string) => {
    const token = await getInitialToken();
    return apiClient.getTrade(analysisId, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const markTrade = useCallback(async (analysisId: string, body: Parameters<APIClient['markTrade']>[1]) => {
    const token = await getInitialToken();
    return apiClient.markTrade(analysisId, body, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const checkTrade = useCallback(async (analysisId: string, payload: Parameters<APIClient['checkTrade']>[1]) => {
    const token = await getInitialToken();
    return apiClient.checkTrade(analysisId, payload, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const listOpenTrades = useCallback(async () => {
    const token = await getInitialToken();
    return apiClient.listOpenTrades(token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const getTradeMirror = useCallback(async () => {
    const token = await getInitialToken();
    return apiClient.getTradeMirror(token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const getMonthlyRecap = useCallback(async () => {
    const token = await getInitialToken();
    return apiClient.getMonthlyRecap(token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const matchTrade = useCallback(async (payload: Parameters<APIClient['matchTrade']>[0]) => {
    const token = await getInitialToken();
    return apiClient.matchTrade(payload, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const saveStrategy = useCallback(async (profile: StrategySaveBody) => {
    const token = await getInitialToken();
    return apiClient.saveStrategy(profile, token, getFreshToken);
  }, [getFreshToken, getInitialToken]);

  const waitForAnalysisCompletion = useCallback(
    async (analysisId: string, initialAnalysis?: AIAnalysisResponse) => {
      const token = await getInitialToken();
      return apiClient.waitForAnalysisCompletion(
        analysisId,
        token,
        initialAnalysis,
        getFreshToken,
      );
    },
    [getFreshToken, getInitialToken],
  );

  return useMemo(() => ({
    createAnalysis,
    getAnalysis,
    listAnalyses,
    getJournal,
    getAnalysisUsage,
    syncUserProfile,
    setAcquisitionSource,
    setTechnicalAttribution,
    setOutcome,
    setWatchEntry,
    clearWatchEntry,
    setFavorite,
    setTradeNote,
    listQuestions,
    askQuestion,
    getStrategy,
    saveStrategy,
    waitForAnalysisCompletion,
    getTrade,
    markTrade,
    checkTrade,
    listOpenTrades,
    getTradeMirror,
    getMonthlyRecap,
    matchTrade,
  }), [createAnalysis, getAnalysis, listAnalyses, getJournal, getAnalysisUsage, syncUserProfile, setAcquisitionSource, setTechnicalAttribution, setOutcome, setWatchEntry, clearWatchEntry, setFavorite, setTradeNote, listQuestions, askQuestion, getStrategy, saveStrategy, waitForAnalysisCompletion, getTrade, markTrade, checkTrade, listOpenTrades, getTradeMirror, getMonthlyRecap, matchTrade]);
}
