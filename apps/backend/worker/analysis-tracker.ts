/**
 * Rastreador de resultado (28/10/2026): o que o mercado fez com cada
 * plano, pela MESMA regua do replay (trackPlan em plan-engine.ts).
 *
 * Toda analise com estado (v10 em diante) ganha uma linha em "AnalysisTrack",
 * com o estado, a versao do motor e a do prompt; NO_TRADE e analise sem plano
 * ficam como `skipped`. Com plano, depois que a janela fecha (validade + 48h),
 * busca as velas do periodo (1m quando a janela cabe em 5000 min, senao 5m) e
 * grava: toque no nivel, fill (a mercado no ENTER_NOW, no nivel do plano no
 * WATCH), TP1/stop/TIMEOUT (stop_only), MFE e MAE em R, o "missed" (o alvo
 * veio antes do fill) e a referencia de direcao (a mercado na analise, stop e
 * alvo de 1 ATR), que a revisao mensal compara (scripts/replay-variants.ts).
 *
 * Isto ainda nao aparece para o usuario: e medicao. O outcome sweeper
 * (outcome.sweeper.ts) segue sendo a fonte da /accuracy.
 *
 * Cota: forex/metal pelo medidor do Twelve Data com a prioridade mais baixa
 * (sweeper), primeiro pelas velas do armazem (MarketCandle) e so o que falta
 * na fonte. Best-effort absoluto: nenhuma falha aqui derruba o worker de analises.
 *
 * Fila (07/12/2026): ate 30/11 cada volta pegava as 20 pendentes mais antigas;
 * ouro sem cota ficava pendente para sempre e travava cripto e ate NO_TRADE.
 * Agora cada classe de ativo tem a propria raia, analise sem velas espera com
 * tempo crescente ("AnalysisTrackAttempt") e, no teto de tentativas ou de
 * idade, ganha a linha `skipped` com o motivo `no_candles`.
 */
import { PrismaClient } from '@prisma/client';
import { clampValidity, closedBars, isValidWatchPlan, moveIsLate, resolveTp1, stopMarginAtr, trackPlan, type Bar, type WatchPlan } from '../src/common/utils/plan-engine';
import { calibrationPair } from '../src/common/utils/signal-decision';
import { BIAS_RULES, timeframeLadder } from '../src/common/utils/entry-engine';
import {
  CANDLE_STORE, TIMEFRAME_MS, candleMarketOf, fetchWindow, analysisInterval, type CandleFetch, type CandleMarket, type StoredCandle,
} from '../src/modules/market/candle-store';
import { shiftCandles } from '../src/modules/market/candles';
import { buildRealDataBlock } from '../src/modules/ai/ai.adapter';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const TRACKER_RULES = {
  intervalMs: 30 * MINUTE,
  firstDelayMs: 4 * MINUTE,
  /** TP1 x stop depois do fill: 48h, como o replay. */
  resolveMs: 48 * HOUR,
  /** Janelas ate isto em minutos usam velas de 1m; acima, 5m. */
  fineMaxMinutes: 5000,
  /** Forex e metal fecham no fim de semana: folga na janela. */
  fxWeekendMs: 72 * HOUR,
  /** Indice: a fonte guarda 5000 velas (1m = 3,5 dias, 5m = 17): 5m ate esta idade, depois 15m. */
  indexFineMaxAgeMs: 16 * 24 * HOUR,
  lookbackDays: 21,
  /** DDL falhou: nova tentativa a cada 10 min, ate conseguir. */
  ddlRetryMs: 10 * MINUTE,
  /** Fila (07/12/2026). Candidatas lidas por volta (so colunas leves). */
  queueScan: 500,
  /** Analises que precisam de velas, por volta, no total e por raia. Uma raia nunca espera outra. */
  batch: 20,
  laneCap: { crypto: 6, fx: 3, index: 3, b3: 3 } as Record<CandleMarket, number>,
  /** Sem velas a buscar (sem plano, sem fonte): gravadas direto, ate isto por volta. */
  freePerRound: 100,
  /** Pedidos ao Twelve Data por volta e o intervalo entre eles (o sweeper tem 5 por minuto). */
  fxCallsPerRound: 12,
  fxPaceMs: 15_000,
  /** Espera depois de uma volta sem velas: 30 min, dobrando, ate 6h. */
  backoffBaseMs: 30 * MINUTE,
  backoffMaxMs: 6 * HOUR,
  /** Reserva da analise durante a volta (o Render roda 2 instancias). */
  leaseMs: 20 * MINUTE,
  /** Teto: depois disto, linha `skipped` com `no_candles`. A idade fica abaixo do lookbackDays. */
  maxAttempts: 40,
  giveUpAgeMs: 20 * 24 * HOUR,
  /** Aviso no /health e na aba Motor: pendente com a janela fechada ha mais disto. */
  overdueMs: 24 * HOUR,
  /** Tempo de direcao esticado lido do armazem ate esta idade da analise (as velas que ela usou ainda estao la). */
  earlyMeasureMs: 6 * HOUR,
} as const;

/** Velas fechadas do tempo de direcao: as fechadas das 120 que a analise buscou. */
const DIR_BARS = CANDLE_STORE.fetchSize - 1;

export const RISK_PROFILE_KEYS = ['conservative', 'balanced', 'aggressive'] as const;
export type ProfileKey = (typeof RISK_PROFILE_KEYS)[number];

/** Mesmo texto da migracao 20261117120000_analysis_profile_track. */
export const PROFILE_TRACK_SQL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "tickrify"."AnalysisProfileTrack" (
    "analysisId" TEXT NOT NULL,
    "profile" TEXT NOT NULL,
    "promptVer" INTEGER,
    "engineVersion" TEXT,
    "symbol" TEXT,
    "timeframe" TEXT,
    "signalState" TEXT NOT NULL,
    "dataMode" TEXT,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "outcome" TEXT,
    "touched" BOOLEAN NOT NULL DEFAULT false,
    "touchedAt" TIMESTAMP(3),
    "filled" BOOLEAN NOT NULL DEFAULT false,
    "fillAt" TIMESTAMP(3),
    "fillPrice" DOUBLE PRECISION,
    "entry" DOUBLE PRECISION,
    "stopLoss" DOUBLE PRECISION,
    "takeProfit1" DOUBLE PRECISION,
    "mfeR" DOUBLE PRECISION,
    "maeR" DOUBLE PRECISION,
    "missed" BOOLEAN NOT NULL DEFAULT false,
    "candleInterval" TEXT,
    "direction" TEXT,
    "atr" DOUBLE PRECISION,
    "refOutcome" TEXT,
    "refFillPrice" DOUBLE PRECISION,
    "evaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AnalysisProfileTrack_pkey" PRIMARY KEY ("analysisId", "profile"),
    CONSTRAINT "AnalysisProfileTrack_status_check" CHECK ("status" IN ('tracked', 'skipped')),
    CONSTRAINT "AnalysisProfileTrack_profile_check" CHECK ("profile" IN ('conservative', 'balanced', 'aggressive')),
    CONSTRAINT "AnalysisProfileTrack_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "tickrify"."Analysis"("id") ON DELETE CASCADE ON UPDATE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS "AnalysisProfileTrack_profile_idx" ON "tickrify"."AnalysisProfileTrack"("profile")`,
];

export const TRACKER_SQL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "tickrify"."AnalysisTrack" (
    "analysisId" TEXT NOT NULL,
    "promptVer" INTEGER,
    "engineVersion" TEXT,
    "symbol" TEXT,
    "timeframe" TEXT,
    "signalState" TEXT NOT NULL,
    "dataMode" TEXT,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "outcome" TEXT,
    "touched" BOOLEAN NOT NULL DEFAULT false,
    "touchedAt" TIMESTAMP(3),
    "filled" BOOLEAN NOT NULL DEFAULT false,
    "fillAt" TIMESTAMP(3),
    "fillPrice" DOUBLE PRECISION,
    "entry" DOUBLE PRECISION,
    "stopLoss" DOUBLE PRECISION,
    "takeProfit1" DOUBLE PRECISION,
    "mfeR" DOUBLE PRECISION,
    "maeR" DOUBLE PRECISION,
    "missed" BOOLEAN NOT NULL DEFAULT false,
    "candleInterval" TEXT,
    "evaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AnalysisTrack_pkey" PRIMARY KEY ("analysisId"),
    CONSTRAINT "AnalysisTrack_status_check" CHECK ("status" IN ('tracked', 'skipped')),
    CONSTRAINT "AnalysisTrack_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "tickrify"."Analysis"("id") ON DELETE CASCADE ON UPDATE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS "AnalysisTrack_promptVer_idx" ON "tickrify"."AnalysisTrack"("promptVer")`,
  // Revisao mensal (02/11/2026): lado, ATR e a referencia de direcao.
  `ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "direction" TEXT`,
  `ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "atr" DOUBLE PRECISION`,
  `ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "refOutcome" TEXT`,
  `ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "refFillPrice" DOUBLE PRECISION`,
  // Fila (07/12/2026): mesmo texto da migracao 20261207120000_analysis_track_queue.
  `ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "dirStretched" BOOLEAN`,
  // Alvo fixo em 1R (15/12/2026): mesmo texto da migracao 20261215120000_analysis_track_one_r.
  `ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "outcome1R" TEXT`,
  `ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "r1R" DOUBLE PRECISION`,
  // Filtro de volatilidade (15/12/2026): mesmo texto da migracao 20261215130000_analysis_track_vol_filter.
  `ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "wouldDowngrade" BOOLEAN`,
  // Votacao completa (15/12/2026): mesmo texto da migracao 20261215140000_analysis_track_full_vote.
  `ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "voteAgreementFull" TEXT`,
  `ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "voteWouldDowngrade" BOOLEAN`,
  // Qualidade do WATCH (16/12/2026): mesmo texto da migracao 20261216120000_analysis_track_watch_grade.
  `ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "watchGrade" TEXT`,
  `CREATE TABLE IF NOT EXISTS "tickrify"."AnalysisTrackAttempt" (
    "analysisId" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastReason" TEXT,
    "dirStretched" BOOLEAN,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AnalysisTrackAttempt_pkey" PRIMARY KEY ("analysisId"),
    CONSTRAINT "AnalysisTrackAttempt_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "tickrify"."Analysis"("id") ON DELETE CASCADE ON UPDATE CASCADE
  )`,
  // Perfis de risco (17/11/2026): uma linha por analise e perfil, mesma regua. Tabela nova; nada do AnalysisTrack muda.
  ...PROFILE_TRACK_SQL,
];

type Candidate = {
  id: string;
  createdAt: Date;
  promptVer: number | null;
  result: Record<string, any> | null;
  groundingStats: {
    interval?: string | null;
    coverage?: string;
    numbers?: { atr14?: number | null; volRegime?: 'low' | 'normal' | 'high' | null } | null;
    /** Indice: as velas da fonte entram somadas a isto, como na analise. */
    priceOffset?: number;
  } | null;
};

/** Estado e niveis de um perfil de risco (result.riskProfiles[perfil]); troca a fonte do plano sem mudar a regua. */
export type PlanOverride = {
  state: string;
  levels: { entry: number; stopLoss: number; takeProfit1: number } | null;
};

export type ProfileTrackRow = TrackRow & { profile: ProfileKey };

export type TrackRow = {
  analysisId: string;
  promptVer: number | null;
  engineVersion: string | null;
  symbol: string | null;
  timeframe: string | null;
  signalState: string;
  dataMode: string | null;
  status: 'tracked' | 'skipped';
  reason: string | null;
  outcome: string | null;
  touched: boolean;
  touchedAt: Date | null;
  filled: boolean;
  fillAt: Date | null;
  fillPrice: number | null;
  entry: number | null;
  stopLoss: number | null;
  takeProfit1: number | null;
  mfeR: number | null;
  maeR: number | null;
  missed: boolean;
  candleInterval: string | null;
  direction: 'long' | 'short' | null;
  atr: number | null;
  /** Referencia: a direcao do plano a mercado na analise, stop e alvo de 1 ATR (WIN, LOSS ou TIMEOUT). */
  refOutcome: string | null;
  refFillPrice: number | null;
  /** Medicao, fora do `outcome`: o mesmo fill e o mesmo stop com o alvo em +1R (WIN, LOSS ou TIMEOUT). */
  outcome1R: string | null;
  /** R bruto do alvo de 1R (antes do spread, como o mfeR): +1, -1 ou 0 no TIMEOUT. */
  r1R: number | null;
  /** `result.volFilter.wouldDowngrade` (15/12/2026): regime low marcado depois da decisao; false sem a marca. */
  wouldDowngrade: boolean;
  /** `result.engine.vote.agreementFull` (15/12/2026): todos os leitores que responderam, ex. "3/3", "2/3". null = sem o campo. */
  voteAgreementFull: string | null;
  /** `result.engine.vote.wouldDowngrade`: 2/3 com o terceiro na direcao oposta. null = sem o campo. */
  voteWouldDowngrade: boolean | null;
  /** `result.watchQuality.grade` (16/12/2026): "bom" ou "fraco" no WATCH; null = sem o campo. */
  watchGrade: string | null;
};

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** O plano gravado, com a validade no intervalo do motor; null = sem plano coerente. */
function planOf(raw: unknown): WatchPlan | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const plan = { ...r, target2: r.target2 ?? null, validForCandles: clampValidity(r.validForCandles), trigger: String(r.trigger ?? '') } as WatchPlan;
  return isValidWatchPlan(plan) ? plan : null;
}

/**
 * Fim da janela do rastreador: validade + 2 velas + 48h (mais 72h fora de
 * cripto, pelo fim de semana). null = sem plano, tempo grafico ou fonte de
 * preco: o rastreador pula a analise na volta seguinte. A /accuracy usa a
 * mesma conta para separar janela aberta de janela fechada aguardando registro.
 */
export function trackingWindowEnd(createdAt: Date, watchPlan: unknown, symbol: string | null, interval: string | null): number | null {
  const plan = planOf(watchPlan);
  const step = interval ? TIMEFRAME_MS[interval] : undefined;
  const market = symbol ? candleMarketOf(symbol) : null;
  if (!plan || !step || !market) return null;
  const span = (plan.validForCandles + 2) * step + TRACKER_RULES.resolveMs;
  return createdAt.getTime() + span + (market.market === 'crypto' ? 0 : TRACKER_RULES.fxWeekendMs);
}

/**
 * Avalia uma analise. `null` = ainda nao da (janela aberta ou cota recusada):
 * fica para a volta seguinte. `now` e `fetch` injetaveis para o teste.
 */
export async function trackAnalysis(
  c: Candidate,
  nowMs: number,
  fetch: typeof fetchWindow = fetchWindow,
  override?: PlanOverride,
): Promise<TrackRow | null> {
  const result = c.result ?? {};
  const analysis = (result.analysis ?? {}) as Record<string, unknown>;
  const state = override ? override.state : String(result.signalState ?? '');
  const symbol = typeof analysis.symbol === 'string' ? analysis.symbol : null;
  const interval = analysisInterval(c.groundingStats?.interval, analysis.timeframe);
  const base: TrackRow = {
    analysisId: c.id, promptVer: c.promptVer, engineVersion: typeof result.engine?.version === 'string' ? result.engine.version : null,
    symbol, timeframe: interval, signalState: state, dataMode: typeof result.dataMode === 'string' ? result.dataMode : null,
    status: 'skipped', reason: null, outcome: null, touched: false, touchedAt: null, filled: false, fillAt: null, fillPrice: null,
    entry: null, stopLoss: null, takeProfit1: null, mfeR: null, maeR: null, missed: false, candleInterval: null,
    direction: null, atr: null, refOutcome: null, refFillPrice: null, outcome1R: null, r1R: null,
    wouldDowngrade: (result.volFilter as { wouldDowngrade?: unknown } | undefined)?.wouldDowngrade === true,
    voteAgreementFull: typeof result.engine?.vote?.agreementFull === 'string' ? result.engine.vote.agreementFull : null,
    voteWouldDowngrade: typeof result.engine?.vote?.wouldDowngrade === 'boolean' ? result.engine.vote.wouldDowngrade : null,
    watchGrade: result.watchQuality?.grade === 'bom' || result.watchQuality?.grade === 'fraco' ? result.watchQuality.grade : null,
  };
  const plan = planOf(result.watchPlan);
  if (!plan || (override && state === 'NO_TRADE')) return { ...base, reason: 'no_plan' };
  base.direction = plan.direction;
  const step = interval ? TIMEFRAME_MS[interval] : undefined;
  if (!symbol || !interval || !step) return { ...base, reason: 'no_timeframe' };
  const market = candleMarketOf(symbol);
  if (!market) return { ...base, reason: 'no_source' };
  // Indice so com o offset da analise: sem ele os niveis do print nao conversam com a fonte.
  const offset = market.market === 'index' ? c.groundingStats?.priceOffset : 0;
  if (typeof offset !== 'number' || !Number.isFinite(offset)) return { ...base, reason: 'no_source' };

  const start = c.createdAt.getTime();
  const span = (plan.validForCandles + 2) * step + TRACKER_RULES.resolveMs;
  const end = trackingWindowEnd(c.createdAt, result.watchPlan, symbol, interval) as number;
  if (nowMs < end) return null;
  const fineInterval = market.market === 'index'
    ? nowMs - start <= TRACKER_RULES.indexFineMaxAgeMs ? '5m' : '15m'
    : span / MINUTE <= TRACKER_RULES.fineMaxMinutes ? '1m' : '5m';
  const tfRaw = await fetch(symbol, interval, start - step, end, 'sweeper');
  if (tfRaw.denied) return null;
  const fineRaw = tfRaw.candles ? await fetch(symbol, fineInterval, start - step, end, 'sweeper') : tfRaw;
  if (fineRaw.denied) return null;
  if (!tfRaw.candles || !fineRaw.candles) return { ...base, reason: 'no_candles' };
  const tf = { candles: shiftCandles(tfRaw.candles, offset) };
  const fine = { candles: shiftCandles(fineRaw.candles, offset) };

  const signal = state === 'ARMED' || state === 'ENTER_NOW';
  const levels = override
    ? override.levels
    : signal && positive(analysis.entry) && positive(analysis.stopLoss) && positive(analysis.takeProfit1)
      ? { entry: analysis.entry, stopLoss: analysis.stopLoss, takeProfit1: analysis.takeProfit1 }
      : state === 'WATCH' ? storedWatchLevels(result.watchLevels) : null;
  const injected = c.groundingStats?.coverage === 'injected' ? c.groundingStats.numbers ?? null : null;
  const atr = injected?.atr14 ?? null;
  base.atr = atr;
  // A margem do validador (P80 do par e do regime gravado na analise), nunca o padrao solto.
  const marginAtr = stopMarginAtr(calibrationPair(symbol), injected?.volRegime ?? null);
  const t = trackPlan({
    plan, enterNow: state === 'ENTER_NOW', atr, marginAtr, levels,
    tf: tf.candles, tfStepMs: step, fine: fine.candles, startMs: start, resolveMs: TRACKER_RULES.resolveMs,
  });
  const at = (i: number | null) => (i === null ? null : new Date(fine.candles![i][0]));
  // Referencia de direcao, pela mesma regua: a mercado na 1a vela fina, 1 ATR.
  const i0 = fine.candles.findIndex((b) => b[0] >= start);
  let ref: { outcome: string; price: number } | null = null;
  if (atr && atr > 0 && i0 >= 0) {
    const long = plan.direction === 'long';
    const fill = { index: i0, price: fine.candles[i0][1] };
    const r = resolveTp1(fine.candles, long, fill, long ? fill.price - atr : fill.price + atr, long ? fill.price + atr : fill.price - atr, fine.candles[i0][0] + TRACKER_RULES.resolveMs);
    ref = { outcome: r.outcome, price: fill.price };
  }
  const oneR = t.fill && t.levels ? oneRTarget(fine.candles, plan.direction === 'long', t.fill, t.levels.stopLoss) : null;
  return {
    ...base,
    status: 'tracked',
    reason: t.rejection,
    outcome: t.outcome,
    touched: t.touchIndex !== null,
    touchedAt: at(t.touchIndex),
    filled: t.fill !== null,
    fillAt: at(t.fill?.index ?? null),
    fillPrice: t.fill?.price ?? null,
    entry: t.levels?.entry ?? null,
    stopLoss: t.levels?.stopLoss ?? null,
    takeProfit1: t.levels?.takeProfit1 ?? null,
    mfeR: t.resolution?.mfeR ?? null,
    maeR: t.resolution?.maeR ?? null,
    missed: t.outcome === 'MISSED',
    candleInterval: fineInterval,
    refOutcome: ref?.outcome ?? null,
    refFillPrice: ref?.price ?? null,
    outcome1R: oneR?.outcome ?? null,
    r1R: oneR?.r ?? null,
  };
}

/**
 * Alvo fixo em 1R pela mesma regua do TP1 (resolveTp1): o fill e o stop do
 * plano, o alvo a 1 risco do preco executado, 48h depois do fill. So medicao:
 * nao muda o `outcome` nem o que o motor decide.
 */
export function oneRTarget(
  bars: readonly Bar[],
  long: boolean,
  fill: { index: number; price: number },
  stopLoss: number,
): { outcome: 'WIN' | 'LOSS' | 'TIMEOUT'; r: number } | null {
  const risk = Math.abs(fill.price - stopLoss);
  if (!(risk > 0)) return null;
  const target = long ? fill.price + risk : fill.price - risk;
  const { outcome } = resolveTp1(bars, long, fill, stopLoss, target, bars[fill.index][0] + TRACKER_RULES.resolveMs);
  return { outcome, r: outcome === 'WIN' ? 1 : outcome === 'LOSS' ? -1 : 0 };
}

/** Niveis do WATCH gravados pelo motor (recuo ou rompimento): o rastreador mede os mesmos que a tela mostrou. */
function storedWatchLevels(v: unknown): { entry: number; stopLoss: number; takeProfit1: number } | null {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  return o && positive(o.entry) && positive(o.stopLoss) && positive(o.takeProfit1)
    ? { entry: o.entry as number, stopLoss: o.stopLoss as number, takeProfit1: o.takeProfit1 as number }
    : null;
}

/** `dirStretched`: medicao do rastreador, fora da regua do resultado (null = sem velas do tempo de direcao). */
async function insert(prisma: PrismaClient, r: TrackRow, dirStretched: boolean | null): Promise<void> {
  await prisma.$executeRawUnsafe(
    `INSERT INTO "tickrify"."AnalysisTrack" ("analysisId", "promptVer", "engineVersion", "symbol", "timeframe", "signalState",
       "dataMode", "status", "reason", "outcome", "touched", "touchedAt", "filled", "fillAt", "fillPrice", "entry", "stopLoss",
       "takeProfit1", "mfeR", "maeR", "missed", "candleInterval", "direction", "atr", "refOutcome", "refFillPrice", "dirStretched",
       "outcome1R", "r1R", "wouldDowngrade", "voteAgreementFull", "voteWouldDowngrade", "watchGrade")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33)
     ON CONFLICT ("analysisId") DO NOTHING`,
    r.analysisId, r.promptVer, r.engineVersion, r.symbol, r.timeframe, r.signalState, r.dataMode, r.status, r.reason, r.outcome,
    r.touched, r.touchedAt, r.filled, r.fillAt, r.fillPrice, r.entry, r.stopLoss, r.takeProfit1, r.mfeR, r.maeR, r.missed, r.candleInterval,
    r.direction, r.atr, r.refOutcome, r.refFillPrice, dirStretched, r.outcome1R, r.r1R, r.wouldDowngrade, r.voteAgreementFull, r.voteWouldDowngrade, r.watchGrade,
  );
}

const isProfileKey = (k: string): k is ProfileKey => (RISK_PROFILE_KEYS as readonly string[]).includes(k);

/** O que o perfil decidiu: ENTER_NOW com os niveis a mercado, WATCH com os niveis no nivel (watchLevels), senao so o plano. */
export function profileOverride(outcome: unknown): PlanOverride | null {
  if (!outcome || typeof outcome !== 'object') return null;
  const o = outcome as Record<string, any>;
  const state = typeof o.state === 'string' ? o.state : null;
  if (!state) return null;
  const pick = (v: Record<string, any> | null | undefined) =>
    v && positive(v.entry) && positive(v.stopLoss) && positive(v.takeProfit1)
      ? { entry: v.entry as number, stopLoss: v.stopLoss as number, takeProfit1: v.takeProfit1 as number }
      : null;
  const levels = state === 'ENTER_NOW' ? pick(o) : state === 'WATCH' ? pick(o.watchLevels) : null;
  return { state, levels };
}

/** Os 3 perfis de uma analise; null = ainda nao da (janela aberta ou cota recusada). As velas sao buscadas uma vez so. */
export async function trackProfiles(c: Candidate, nowMs: number, fetch: typeof fetchWindow = fetchWindow): Promise<ProfileTrackRow[] | null> {
  const profiles = (c.result?.riskProfiles ?? null) as Record<string, unknown> | null;
  if (!profiles || typeof profiles !== 'object') return [];
  const memo = new Map<string, ReturnType<typeof fetchWindow>>();
  const cached = ((...args: Parameters<typeof fetchWindow>) => {
    const key = JSON.stringify(args);
    if (!memo.has(key)) memo.set(key, fetch(...args));
    return memo.get(key) as ReturnType<typeof fetchWindow>;
  }) as typeof fetchWindow;
  const rows: ProfileTrackRow[] = [];
  for (const key of Object.keys(profiles).filter(isProfileKey)) {
    const override = profileOverride(profiles[key]);
    if (!override) continue;
    const row = await trackAnalysis(c, nowMs, cached, override);
    if (!row) return null;
    rows.push({ ...row, profile: key });
  }
  return rows;
}

async function insertProfile(prisma: PrismaClient, r: ProfileTrackRow): Promise<void> {
  await prisma.$executeRawUnsafe(
    `INSERT INTO "tickrify"."AnalysisProfileTrack" ("analysisId", "profile", "promptVer", "engineVersion", "symbol", "timeframe", "signalState",
       "dataMode", "status", "reason", "outcome", "touched", "touchedAt", "filled", "fillAt", "fillPrice", "entry", "stopLoss",
       "takeProfit1", "mfeR", "maeR", "missed", "candleInterval", "direction", "atr", "refOutcome", "refFillPrice")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)
     ON CONFLICT ("analysisId", "profile") DO NOTHING`,
    r.analysisId, r.profile, r.promptVer, r.engineVersion, r.symbol, r.timeframe, r.signalState, r.dataMode, r.status, r.reason, r.outcome,
    r.touched, r.touchedAt, r.filled, r.fillAt, r.fillPrice, r.entry, r.stopLoss, r.takeProfit1, r.mfeR, r.maeR, r.missed, r.candleInterval,
    r.direction, r.atr, r.refOutcome, r.refFillPrice,
  );
}

// ── Fila (07/12/2026) ───────────────────────────────────────────────────────

type TrackerDb = Pick<PrismaClient, '$queryRawUnsafe' | '$executeRawUnsafe'>;
type Lane = CandleMarket | 'free';

/** Linha leve da fila: o bastante para a raia, a janela e os perfis que faltam. */
export type QueueItem = {
  id: string;
  createdAt: Date;
  watchPlan: unknown;
  symbol: string | null;
  interval: string | null;
  riskProfiles: Record<string, unknown> | null;
  hasTrack: boolean;
  profiles: string[];
  attempts: number;
  nextAt: Date | null;
  lastReason: string | null;
  dirStretched: boolean | null;
};

/** Recusa que vale para a raia inteira na volta: pedir de novo agora so gasta tempo. */
const LANE_STOP = new Set(['quota_exhausted', 'budget', 'rate_limited', 'market_closed']);
const NO_CANDLES = (async () => ({ candles: null, source: null, denied: null })) as unknown as typeof fetchWindow;
const iso = (ms: number) => new Date(ms).toISOString();

/** Analises sem linha (ou com perfis faltando) do lookback, mais antiga primeiro, sem `result` inteiro. */
export async function loadTrackerQueue(db: Pick<TrackerDb, '$queryRawUnsafe'>): Promise<QueueItem[]> {
  const rows = await db.$queryRawUnsafe<Array<Record<string, any>>>(
    `SELECT a."id", a."createdAt",
            a."result"->'watchPlan' AS "watchPlan",
            a."result"->'analysis'->>'symbol' AS "symbol",
            a."result"->'analysis'->>'timeframe' AS "timeframe",
            a."groundingStats"->>'interval' AS "groundingInterval",
            a."result"->'riskProfiles' AS "riskProfiles",
            EXISTS (SELECT 1 FROM "tickrify"."AnalysisTrack" t WHERE t."analysisId" = a."id") AS "hasTrack",
            ARRAY(SELECT p."profile" FROM "tickrify"."AnalysisProfileTrack" p WHERE p."analysisId" = a."id") AS "profiles",
            x."attempts", x."nextAt", x."lastReason", x."dirStretched"
     FROM "tickrify"."Analysis" a
     LEFT JOIN "tickrify"."AnalysisTrackAttempt" x ON x."analysisId" = a."id"
     WHERE a."status" = 'completed'
       AND a."createdAt" > NOW() - ($1 || ' days')::interval
       AND a."result"->>'signalState' IS NOT NULL
       AND x."lastReason" IS DISTINCT FROM 'done'
       AND (
         NOT EXISTS (SELECT 1 FROM "tickrify"."AnalysisTrack" t WHERE t."analysisId" = a."id")
         OR (a."result" ? 'riskProfiles'
             AND (SELECT COUNT(*) FROM "tickrify"."AnalysisProfileTrack" p WHERE p."analysisId" = a."id") < 3)
       )
     ORDER BY a."createdAt" ASC
     LIMIT $2`,
    String(TRACKER_RULES.lookbackDays), TRACKER_RULES.queueScan,
  );
  return rows.map((r) => ({
    id: String(r.id),
    createdAt: new Date(r.createdAt),
    watchPlan: r.watchPlan ?? null,
    symbol: typeof r.symbol === 'string' ? r.symbol : null,
    interval: analysisInterval(r.groundingInterval, r.timeframe),
    riskProfiles: r.riskProfiles && typeof r.riskProfiles === 'object' ? r.riskProfiles : null,
    hasTrack: r.hasTrack === true,
    profiles: Array.isArray(r.profiles) ? r.profiles.map(String) : [],
    attempts: Number(r.attempts ?? 0),
    nextAt: r.nextAt ? new Date(r.nextAt) : null,
    lastReason: typeof r.lastReason === 'string' ? r.lastReason : null,
    dirStretched: typeof r.dirStretched === 'boolean' ? r.dirStretched : null,
  }));
}

/** Perfis com estado gravado que ainda nao tem linha. */
function missingProfiles(q: QueueItem): ProfileKey[] {
  const profiles = q.riskProfiles;
  if (!profiles) return [];
  return Object.keys(profiles).filter(isProfileKey).filter((k) => profileOverride(profiles[k]) !== null && !q.profiles.includes(k));
}

type Slot =
  | { kind: 'done' }
  | { kind: 'open' }
  | { kind: 'waiting' | 'ready'; lane: Lane; readyAt: number };

/** Onde a analise esta na fila. `readyAt` = quando a janela fechou (sem plano: quando foi criada). */
export function queueSlot(q: QueueItem, nowMs: number): Slot {
  if (q.hasTrack && missingProfiles(q).length === 0) return { kind: 'done' };
  const end = trackingWindowEnd(q.createdAt, q.watchPlan, q.symbol, q.interval);
  if (end !== null && nowMs < end) return { kind: 'open' };
  // Sem janela (sem plano, tempo grafico ou fonte): o trackAnalysis grava o motivo sem buscar velas.
  const lane: Lane = end === null ? 'free' : (candleMarketOf(q.symbol as string)?.market ?? 'free');
  const readyAt = end ?? q.createdAt.getTime();
  return { kind: q.nextAt && q.nextAt.getTime() > nowMs ? 'waiting' : 'ready', lane, readyAt };
}

/**
 * Velas fechadas do armazem dentro da janela (a vela em formacao na hora da
 * busca fica de fora). Sem banco ou sem par: vazio.
 */
async function storedWindow(db: Pick<TrackerDb, '$queryRawUnsafe'>, symbol: string, interval: string, fromMs: number, toMs: number): Promise<StoredCandle[]> {
  const key = candleMarketOf(symbol)?.key;
  const step = TIMEFRAME_MS[interval];
  if (!key || !step) return [];
  const rows = await db.$queryRawUnsafe<Array<{ openTime: Date; open: number; high: number; low: number; close: number; volume: number | null; fetchedAt: Date }>>(
    `SELECT "openTime", "open", "high", "low", "close", "volume", "fetchedAt" FROM "tickrify"."MarketCandle"
     WHERE "symbol" = $1 AND "timeframe" = $2 AND "openTime" >= $3::timestamp(3) AND "openTime" <= $4::timestamp(3)
     ORDER BY "openTime" ASC`,
    key, interval, iso(fromMs), iso(toMs),
  );
  return (rows ?? [])
    .filter((r) => new Date(r.openTime).getTime() + step <= new Date(r.fetchedAt).getTime())
    .map((r): StoredCandle => [new Date(r.openTime).getTime(), Number(r.open), Number(r.high), Number(r.low), Number(r.close), Number(r.volume ?? 0)]);
}

/** Contas da volta: pedidos a fonte, ao Twelve Data e raias paradas pela cota. */
type RoundState = { sourceCalls: number; fxCalls: number; stopped: Set<Lane> };

/**
 * Velas de uma analise: uma busca por janela (a linha principal e os 3 perfis
 * dividem), sempre com o consumidor `sweeper`. Forex/metal primeiro pelo
 * armazem; se ele cobre so o fim da janela, pede ao Twelve Data so o comeco.
 */
function itemFetch(db: TrackerDb, source: typeof fetchWindow, round: RoundState, denied: { reason: string | null }): typeof fetchWindow {
  const memo = new Map<string, Promise<CandleFetch>>();
  const once = async (symbol: string, interval: string, fromMs: number, toMs: number): Promise<CandleFetch> => {
    if (candleMarketOf(symbol)?.market !== 'fx') {
      round.sourceCalls++;
      return source(symbol, interval, fromMs, toMs, 'sweeper');
    }
    const step = TIMEFRAME_MS[interval];
    const stored = step ? await storedWindow(db, symbol, interval, fromMs, toMs).catch(() => [] as StoredCandle[]) : [];
    const tail = stored.length > 0 && stored[stored.length - 1][0] > toMs - step;
    if (tail && stored[0][0] < fromMs + step) return { candles: stored, source: 'store', denied: null };
    const headTo = tail ? stored[0][0] - 1 : toMs;
    round.sourceCalls++;
    round.fxCalls += Math.max(1, Math.ceil((headTo - fromMs) / (4500 * (step || 1))));
    const head = await source(symbol, interval, fromMs, headTo, 'sweeper', TRACKER_RULES.fxPaceMs);
    if (!tail || head.denied || !head.candles) return head;
    const first = stored[0][0];
    return { candles: [...head.candles.filter((c) => c[0] < first), ...stored], source: head.source, denied: null };
  };
  return ((symbol: string, interval: string, fromMs: number, toMs: number) => {
    const key = `${symbol}|${interval}|${fromMs}|${toMs}`;
    if (!memo.has(key)) {
      memo.set(key, once(symbol, interval, fromMs, toMs).then((r) => {
        if (r.denied) denied.reason = r.denied;
        return r;
      }));
    }
    return memo.get(key) as Promise<CandleFetch>;
  }) as typeof fetchWindow;
}

/**
 * Tempo de direcao esticado na hora da analise (medicao, 07/12/2026): a mesma
 * regra do `stretched` do vies (movimento atrasado ou o fechamento no extremo
 * da janela, BIAS_RULES.stretchedRangePct), nas velas FECHADAS do tempo de
 * direcao antes da analise (as fechadas das 120 que ela buscou). null = velas
 * insuficientes.
 */
export function directionStretched(
  symbol: string, candles: readonly StoredCandle[], dirTf: string, createdAtMs: number, direction: 'long' | 'short',
): boolean | null {
  const step = TIMEFRAME_MS[dirTf];
  if (!step) return null;
  const bars = closedBars(candles, step, createdAtMs).slice(-DIR_BARS) as number[][];
  if (bars.length < DIR_BARS) return null;
  const numbers = buildRealDataBlock(symbol, dirTf, bars)?.numbers;
  const atr = numbers?.atr14;
  if (!atr || !(atr > 0)) return null;
  const pos = numbers?.rangePosPct ?? null;
  const edge = direction === 'long' ? pos !== null && pos >= BIAS_RULES.stretchedRangePct : pos !== null && pos <= 100 - BIAS_RULES.stretchedRangePct;
  return moveIsLate(bars, atr, direction) || edge;
}

/** Janela de busca do tempo de direcao: folga para fins de semana e feriados. */
const dirWindow = (createdAtMs: number, step: number) => [createdAtMs - 4 * DIR_BARS * step, createdAtMs] as const;

/** Do armazem (de graca) ou, fora de forex/metal, da fonte; forex/metal nunca gasta cota com isto. */
async function measureDirection(db: TrackerDb, source: typeof fetchWindow, q: QueueItem, direction: 'long' | 'short', round: RoundState): Promise<boolean | null> {
  const ladder = timeframeLadder(q.interval);
  const step = ladder ? TIMEFRAME_MS[ladder.direction] : undefined;
  if (!ladder || !step || !q.symbol) return null;
  const [from, to] = dirWindow(q.createdAt.getTime(), step);
  const stored = await storedWindow(db, q.symbol, ladder.direction, from, to).catch(() => [] as StoredCandle[]);
  const fromStore = directionStretched(q.symbol, stored, ladder.direction, q.createdAt.getTime(), direction);
  if (fromStore !== null || candleMarketOf(q.symbol)?.market === 'fx') return fromStore;
  round.sourceCalls++;
  const fetched = await source(q.symbol, ladder.direction, from, to, 'sweeper');
  return fetched.candles ? directionStretched(q.symbol, fetched.candles, ladder.direction, q.createdAt.getTime(), direction) : null;
}

/** Reserva a analise para esta instancia ate o fim da volta; false = outra instancia esta com ela. */
async function claim(db: TrackerDb, id: string, nowMs: number): Promise<boolean> {
  const rows = await db.$queryRawUnsafe<unknown[]>(
    `INSERT INTO "tickrify"."AnalysisTrackAttempt" ("analysisId", "nextAt") VALUES ($1, $2::timestamp(3))
     ON CONFLICT ("analysisId") DO UPDATE SET "nextAt" = EXCLUDED."nextAt", "updatedAt" = CURRENT_TIMESTAMP
       WHERE "AnalysisTrackAttempt"."nextAt" <= $3::timestamp(3)
     RETURNING "analysisId"`,
    id, iso(nowMs + TRACKER_RULES.leaseMs), iso(nowMs),
  );
  return Array.isArray(rows) && rows.length > 0;
}

/** Espera crescente: 30 min, 1h, 2h... ate 6h. */
export function backoffMs(attempts: number): number {
  return Math.min(TRACKER_RULES.backoffMaxMs, TRACKER_RULES.backoffBaseMs * 2 ** Math.max(0, attempts - 1));
}

async function retryLater(db: TrackerDb, q: QueueItem, nowMs: number, reason: string): Promise<void> {
  const attempts = q.attempts + 1;
  await db.$executeRawUnsafe(
    `UPDATE "tickrify"."AnalysisTrackAttempt" SET "attempts" = $2, "nextAt" = $3::timestamp(3), "lastReason" = $4, "updatedAt" = CURRENT_TIMESTAMP
     WHERE "analysisId" = $1`,
    q.id, attempts, iso(nowMs + backoffMs(attempts)), reason,
  );
}

async function loadCandidate(db: TrackerDb, id: string): Promise<Candidate | null> {
  const rows = await db.$queryRawUnsafe<Candidate[]>(
    `SELECT a."id", a."createdAt", a."promptVer", a."result", a."groundingStats" FROM "tickrify"."Analysis" a WHERE a."id" = $1`, id,
  );
  return rows?.[0] ?? null;
}

type ItemResult = 'tracked' | 'skipped' | 'denied' | 'error' | 'gave_up' | 'busy';

async function processItem(db: TrackerDb, q: QueueItem, nowMs: number, source: typeof fetchWindow, round: RoundState, lane: Lane): Promise<ItemResult> {
  if (!(await claim(db, q.id, nowMs))) return 'busy';
  const giveUp = q.attempts >= TRACKER_RULES.maxAttempts || nowMs - q.createdAt.getTime() >= TRACKER_RULES.giveUpAgeMs;
  const denied = { reason: null as string | null };
  try {
    const c = await loadCandidate(db, q.id);
    if (!c) return 'busy';
    c.createdAt = new Date(c.createdAt);
    const fetch = giveUp ? NO_CANDLES : itemFetch(db, source, round, denied);
    let main: TrackRow | null = null;
    if (!q.hasTrack) {
      main = await trackAnalysis(c, nowMs, fetch);
      if (!main) {
        await retryLater(db, q, nowMs, denied.reason ?? 'no_reply');
        if (denied.reason && LANE_STOP.has(denied.reason)) round.stopped.add(lane);
        return 'denied';
      }
    }
    const dir = main && main.status === 'tracked' && main.direction
      ? q.dirStretched ?? (await measureDirection(db, source, q, main.direction, round).catch(() => null))
      : q.dirStretched;
    if (main) await insert(db as PrismaClient, main, dir);
    if (missingProfiles(q).length) {
      const rows = await trackProfiles(c, nowMs, fetch);
      if (!rows) {
        await retryLater(db, q, nowMs, denied.reason ?? 'no_reply');
        if (denied.reason && LANE_STOP.has(denied.reason)) round.stopped.add(lane);
        return 'denied';
      }
      for (const r of rows) await insertProfile(db as PrismaClient, r);
    }
    await db.$executeRawUnsafe(`DELETE FROM "tickrify"."AnalysisTrackAttempt" WHERE "analysisId" = $1`, q.id);
    if (giveUp) {
      console.warn(`[tracker] Desisti de ${q.id} (${q.symbol ?? '?'}) depois de ${q.attempts} tentativas: no_candles (ultima recusa: ${q.lastReason ?? '-'})`);
      return 'gave_up';
    }
    return !main || main.status === 'tracked' ? 'tracked' : 'skipped';
  } catch (err) {
    await retryLater(db, q, nowMs, 'error').catch(() => undefined);
    console.warn(`[tracker] Erro em ${q.id}: ${err instanceof Error ? err.message : err}`);
    return 'error';
  }
}

/** Escolha da volta, por raia: alterna a mais antiga (preenchimento) e a mais nova (nada novo espera o atraso). */
function pickLane(items: QueueItem[], cap: number): QueueItem[] {
  const out: QueueItem[] = [];
  let lo = 0;
  let hi = items.length - 1;
  while (out.length < cap && lo <= hi) {
    out.push(out.length % 2 === 0 ? items[lo++] : items[hi--]);
  }
  return out;
}

export type TrackerRound = {
  ready: number; waiting: number; open: number;
  tracked: number; skipped: number; denied: number; errors: number; gaveUp: number; busy: number;
  measured: number; sourceCalls: number; fxCalls: number; oldestReadyHours: number | null;
};

/**
 * Uma volta. Sem plano: grava direto. Com plano e janela fechada: cada raia
 * (cripto, forex/metal, indice, B3) anda sozinha, em paralelo, com o proprio
 * teto; recusa de cota para so a raia dela. Erro de uma analise fica nela.
 */
export async function runAnalysisTracker(prisma: TrackerDb, nowMs: number = Date.now(), source: typeof fetchWindow = fetchWindow): Promise<TrackerRound> {
  const queue = await loadTrackerQueue(prisma);
  const round: RoundState = { sourceCalls: 0, fxCalls: 0, stopped: new Set() };
  const out: TrackerRound = {
    ready: 0, waiting: 0, open: 0, tracked: 0, skipped: 0, denied: 0, errors: 0, gaveUp: 0, busy: 0,
    measured: 0, sourceCalls: 0, fxCalls: 0, oldestReadyHours: null,
  };
  const lanes = new Map<Lane, QueueItem[]>();
  let oldest: number | null = null;
  for (const q of queue) {
    const slot = queueSlot(q, nowMs);
    if (slot.kind === 'done') {
      // Perfil sem estado gravado nunca ganha linha: sai da fila.
      await prisma.$executeRawUnsafe(
        `INSERT INTO "tickrify"."AnalysisTrackAttempt" ("analysisId", "lastReason") VALUES ($1, 'done')
         ON CONFLICT ("analysisId") DO UPDATE SET "lastReason" = 'done', "updatedAt" = CURRENT_TIMESTAMP`, q.id,
      ).catch(() => undefined);
      continue;
    }
    if (slot.kind === 'open') {
      out.open++;
      if (q.dirStretched === null && !q.hasTrack && nowMs - q.createdAt.getTime() <= TRACKER_RULES.earlyMeasureMs) {
        if (await measureEarly(prisma, q).catch(() => false)) out.measured++;
      }
      continue;
    }
    oldest = oldest === null ? slot.readyAt : Math.min(oldest, slot.readyAt);
    if (slot.kind === 'waiting') { out.waiting++; continue; }
    out.ready++;
    lanes.set(slot.lane, [...(lanes.get(slot.lane) ?? []), q]);
  }
  out.oldestReadyHours = oldest === null ? null : Math.round(((nowMs - oldest) / HOUR) * 10) / 10;

  let budget = TRACKER_RULES.batch;
  const runLane = async (lane: Lane, items: QueueItem[]) => {
    for (const q of items) {
      if (round.stopped.has(lane)) break;
      if (lane === 'fx' && round.fxCalls >= TRACKER_RULES.fxCallsPerRound) break;
      const r = await processItem(prisma, q, nowMs, source, round, lane);
      if (r === 'tracked') out.tracked++;
      else if (r === 'skipped') out.skipped++;
      else if (r === 'denied') out.denied++;
      else if (r === 'error') out.errors++;
      else if (r === 'gave_up') out.gaveUp++;
      else out.busy++;
    }
  };
  const jobs: Promise<void>[] = [];
  const free = lanes.get('free');
  if (free) jobs.push(runLane('free', free.slice(0, TRACKER_RULES.freePerRound)));
  for (const [lane, items] of lanes) {
    if (lane === 'free') continue;
    const take = pickLane(items, Math.min(TRACKER_RULES.laneCap[lane] ?? 3, budget));
    budget -= take.length;
    if (take.length) jobs.push(runLane(lane, take));
  }
  await Promise.all(jobs);
  out.sourceCalls = round.sourceCalls;
  out.fxCalls = round.fxCalls;
  return out;
}

/** Medicao do tempo de direcao logo depois da analise, pelas velas que ela deixou no armazem. */
async function measureEarly(db: TrackerDb, q: QueueItem): Promise<boolean> {
  const plan = planOf(q.watchPlan);
  const ladder = timeframeLadder(q.interval);
  const step = ladder ? TIMEFRAME_MS[ladder.direction] : undefined;
  if (!plan || !ladder || !step || !q.symbol) return false;
  const [from, to] = dirWindow(q.createdAt.getTime(), step);
  const v = directionStretched(q.symbol, await storedWindow(db, q.symbol, ladder.direction, from, to), ladder.direction, q.createdAt.getTime(), plan.direction);
  if (v === null) return false;
  await db.$executeRawUnsafe(
    `INSERT INTO "tickrify"."AnalysisTrackAttempt" ("analysisId", "dirStretched") VALUES ($1, $2)
     ON CONFLICT ("analysisId") DO UPDATE SET "dirStretched" = EXCLUDED."dirStretched", "updatedAt" = CURRENT_TIMESTAMP`,
    q.id, v,
  );
  return true;
}

export type TrackerQueueStatus = {
  /** Janela fechada (ou sem plano) e ainda sem linha. */
  pending: number;
  /** Delas, quantas esperam ha mais de `overdueMs`. */
  overdue: number;
  oldestHours: number | null;
  /** Por raia (cripto, fx, indice, b3, free). */
  byLane: Record<string, number>;
  /** Ultima recusa das que estao esperando. */
  lastReasons: Record<string, number>;
};

/** Para o /health e a aba Motor: o rastreador nunca mais para calado. Uma consulta leve. */
export async function trackerQueueStatus(db: Pick<TrackerDb, '$queryRawUnsafe'>, nowMs: number = Date.now()): Promise<TrackerQueueStatus> {
  const queue = await loadTrackerQueue(db);
  const status: TrackerQueueStatus = { pending: 0, overdue: 0, oldestHours: null, byLane: {}, lastReasons: {} };
  let oldest: number | null = null;
  for (const q of queue) {
    const slot = queueSlot(q, nowMs);
    if (slot.kind === 'done' || slot.kind === 'open') continue;
    status.pending++;
    status.byLane[slot.lane] = (status.byLane[slot.lane] ?? 0) + 1;
    if (q.lastReason) status.lastReasons[q.lastReason] = (status.lastReasons[q.lastReason] ?? 0) + 1;
    if (nowMs - slot.readyAt > TRACKER_RULES.overdueMs) status.overdue++;
    oldest = oldest === null ? slot.readyAt : Math.min(oldest, slot.readyAt);
  }
  status.oldestHours = oldest === null ? null : Math.round(((nowMs - oldest) / HOUR) * 10) / 10;
  return status;
}

/** Cada DDL na propria transacao, com lock_timeout de 5 s: nunca fica preso atras de outra trava. */
async function ensureTrackerTables(prisma: PrismaClient): Promise<void> {
  for (const sql of TRACKER_SQL) {
    await prisma.$transaction([
      prisma.$executeRawUnsafe(`SET LOCAL lock_timeout = '5s'`),
      prisma.$executeRawUnsafe(sql),
    ]);
  }
}

export function startAnalysisTracker(prisma: PrismaClient): void {
  // Uma volta por vez: com o ritmo do Twelve Data, uma volta pode passar de minutos.
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const c = await runAnalysisTracker(prisma);
      console.log(
        `[tracker] volta: prontas=${c.ready} esperando=${c.waiting} janela_aberta=${c.open} resolvidas=${c.tracked} puladas=${c.skipped} ` +
          `negadas=${c.denied} erros=${c.errors} desistidas=${c.gaveUp} ocupadas=${c.busy} medidas=${c.measured} ` +
          `chamadas=${c.sourceCalls} twelvedata=${c.fxCalls} mais_antiga=${c.oldestReadyHours ?? '-'}h`,
      );
    } catch (err) {
      console.warn(`[tracker] Varredura falhou: ${err instanceof Error ? err.message : err}`);
    } finally {
      running = false;
    }
  };
  // A varredura so e agendada depois que as colunas existem.
  const boot = async (attempt: number) => {
    try {
      await ensureTrackerTables(prisma);
    } catch (err) {
      console.warn(
        `[tracker] Tabela indisponivel (tentativa ${attempt}), nova tentativa em ${TRACKER_RULES.ddlRetryMs / MINUTE} min: ` +
          `${err instanceof Error ? err.message : err}`,
      );
      setTimeout(() => void boot(attempt + 1), TRACKER_RULES.ddlRetryMs).unref();
      return;
    }
    console.log(`[tracker] Tabela pronta${attempt > 1 ? ` na tentativa ${attempt}` : ''} (varredura a cada 30 min).`);
    setTimeout(() => {
      void run();
      setInterval(() => void run(), TRACKER_RULES.intervalMs).unref();
    }, TRACKER_RULES.firstDelayMs).unref();
  };
  void boot(1);
}
