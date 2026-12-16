/**
 * Rastreador de resultado (28/10/2026): janela, regua do replay
 * (trackPlan) e o que fica para a volta seguinte.
 */
import {
  TRACKER_RULES, TRACKER_SQL, backoffMs, directionStretched, oneRTarget, runAnalysisTracker, trackingWindowEnd, startAnalysisTracker, trackAnalysis, trackProfiles, trackerQueueStatus,
} from '../../worker/analysis-tracker';
import { fetchWindow as realFetchWindow, type CandleFetch, type StoredCandle, type fetchWindow } from '../modules/market/candle-store';
import * as twelveData from '../modules/market/twelve-data';
import { ENGINE_RULES, stopMarginAtr } from '../common/utils/plan-engine';
import { STOP_MARGIN_P80 } from '../common/utils/engine-calibration';
import { calibrationPair } from '../common/utils/signal-decision';

const M = 60_000;
const created = new Date('2026-10-20T10:00:00Z');
const plan = {
  direction: 'long', triggerType: 'zone_reaction', zoneLow: 99, zoneHigh: 99.5, invalidation: 98.8,
  target1: 101.5, target2: 103, validForCandles: 4, trigger: '',
};

function candidate(result: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    id: 'an_1', createdAt: created, promptVer: 14,
    result: {
      signalState: 'WATCH', dataMode: 'real_data', watchPlan: plan, engine: { version: '4.0.0' },
      analysis: { symbol: 'BTCUSDT', timeframe: '15m' },
      ...result,
    },
    groundingStats: { interval: '15m', coverage: 'injected', numbers: { atr14: 1 } },
    ...extra,
  };
}

/** Janela fina: toca a zona no 2o minuto e vai ao TP1 logo depois. */
const t0 = created.getTime();
const fine: StoredCandle[] = [
  [t0, 100, 100.2, 99.8, 100, 0],
  [t0 + M, 99.8, 99.9, 99.4, 99.6, 0],
  [t0 + 2 * M, 99.6, 101.5, 99.5, 101.4, 0],
];
const fetchOk = jest.fn(async (): Promise<CandleFetch> => ({ candles: fine, source: 'binance', denied: null })) as unknown as typeof fetchWindow;
const after = t0 + 7 * 24 * 60 * M;

describe('trackAnalysis', () => {
  beforeEach(() => (fetchOk as unknown as jest.Mock).mockClear());

  it('WATCH com ATR real: niveis do plano, toque, fill e TP1, ligado a versao do prompt', async () => {
    const row = await trackAnalysis(candidate({}), after, fetchOk);
    expect(row).toMatchObject({
      analysisId: 'an_1', promptVer: 14, engineVersion: '4.0.0', signalState: 'WATCH', dataMode: 'real_data',
      status: 'tracked', outcome: 'WIN', touched: true, filled: true, fillPrice: 99.5, entry: 99.5, missed: false, candleInterval: '1m',
    });
    expect(row?.touchedAt?.getTime()).toBe(t0 + M);
    // Revisao mensal: lado, ATR e a referencia de direcao (a mercado, 1 ATR).
    expect(row).toMatchObject({ direction: 'long', atr: 1, refOutcome: 'WIN', refFillPrice: 100 });
    // Alvo de 1R: mesmo fill e stop; +1R = 99,5 + risco, abaixo da maxima de 101,5 da 3a vela.
    expect(row).toMatchObject({ outcome1R: 'WIN', r1R: 1 });
    expect(row?.wouldDowngrade).toBe(false);
    expect(row).toMatchObject({ voteAgreementFull: null, voteWouldDowngrade: null });
    expect(row?.watchGrade).toBeNull();
  });

  it('qualidade do WATCH: bom e fraco vao para watchGrade e os dois sao rastreados do mesmo jeito', async () => {
    const plain = await trackAnalysis(candidate({}), after, fetchOk);
    const good = await trackAnalysis(candidate({ watchQuality: { grade: 'bom', reasons: [] } }), after, fetchOk);
    const weak = await trackAnalysis(candidate({ watchQuality: { grade: 'fraco', reasons: ['vol_regime_high'] } }), after, fetchOk);
    expect(good?.watchGrade).toBe('bom');
    expect(weak?.watchGrade).toBe('fraco');
    expect({ ...good, watchGrade: null }).toEqual(plain);
    expect({ ...weak, watchGrade: null }).toEqual(plain);
    const odd = await trackAnalysis(candidate({ watchQuality: { grade: 'otimo' } }), after, fetchOk);
    expect(odd?.watchGrade).toBeNull();
  });

  it('sem fill: outcome1R e r1R ficam nulos', async () => {
    const row = await trackAnalysis(candidate({ signalState: 'NO_TRADE', watchPlan: null }), after, fetchOk);
    expect(row).toMatchObject({ outcome1R: null, r1R: null });
  });

  it('filtro de volatilidade: result.volFilter vira wouldDowngrade, sem mudar o resultado medido', async () => {
    const plain = await trackAnalysis(candidate({}), after, fetchOk);
    const marked = await trackAnalysis(candidate({ volFilter: { regime: 'low', wouldDowngrade: true, originalState: 'WATCH' } }), after, fetchOk);
    expect(marked?.wouldDowngrade).toBe(true);
    expect({ ...marked, wouldDowngrade: false }).toEqual(plain);
    const skipped = await trackAnalysis(candidate({ signalState: 'NO_TRADE', watchPlan: null }), after, fetchOk);
    expect(skipped?.wouldDowngrade).toBe(false);
  });

  it('votacao completa: agreementFull e wouldDowngrade do voto vao para a linha, sem mudar o resultado medido', async () => {
    const plain = await trackAnalysis(candidate({}), after, fetchOk);
    const vote = { agreement: '2/2', earlyMajority: true, decidedBy: 'majority', agreementFull: '2/3', wouldDowngrade: true };
    const marked = await trackAnalysis(candidate({ engine: { version: '4.0.0', vote } }), after, fetchOk);
    expect(marked).toMatchObject({ voteAgreementFull: '2/3', voteWouldDowngrade: true });
    expect({ ...marked, voteAgreementFull: null, voteWouldDowngrade: null }).toEqual(plain);
    const skipped = await trackAnalysis(candidate({ signalState: 'NO_TRADE', watchPlan: null, engine: { version: '4.0.0', vote: { ...vote, agreementFull: '3/3', wouldDowngrade: false } } }), after, fetchOk);
    expect(skipped).toMatchObject({ status: 'skipped', voteAgreementFull: '3/3', voteWouldDowngrade: false });
  });

  it('NO_TRADE tambem ganha linha (skipped) com o estado e a versao do motor', async () => {
    const row = await trackAnalysis(candidate({ signalState: 'NO_TRADE', watchPlan: null }), after, fetchOk);
    expect(row).toMatchObject({ status: 'skipped', reason: 'no_plan', signalState: 'NO_TRADE', engineVersion: '4.0.0', direction: null });
    expect(fetchOk).not.toHaveBeenCalled();
  });

  it('usa o intervalo do grounding mesmo com outro timeframe no resultado', async () => {
    const row = await trackAnalysis(candidate({ analysis: { symbol: 'BTCUSDT', timeframe: '1h' } }), after, fetchOk);
    expect(row?.timeframe).toBe('15m');
  });

  it('janela ainda aberta: fica para a volta seguinte, sem buscar velas', async () => {
    expect(await trackAnalysis(candidate({}), t0 + 60 * M, fetchOk)).toBeNull();
    expect(fetchOk).not.toHaveBeenCalled();
  });

  it('forex/metal ganha a folga do fim de semana na janela', async () => {
    const gold = candidate({ analysis: { symbol: 'XAUUSD', timeframe: '15m' } });
    const crypto = (6 + 2) * 15 * M + TRACKER_RULES.resolveMs;
    expect(await trackAnalysis(gold, t0 + crypto + M, fetchOk)).toBeNull();
    expect(await trackAnalysis(gold, t0 + crypto + TRACKER_RULES.fxWeekendMs + M, fetchOk)).toMatchObject({ status: 'tracked' });
  });

  it('cota do Twelve Data recusada: fica para depois; sem velas: skipped', async () => {
    const denied = jest.fn(async (): Promise<CandleFetch> => ({ candles: null, source: null, denied: 'budget' })) as unknown as typeof fetchWindow;
    expect(await trackAnalysis(candidate({}), after, denied)).toBeNull();
    const empty = jest.fn(async (): Promise<CandleFetch> => ({ candles: null, source: null, denied: null })) as unknown as typeof fetchWindow;
    expect(await trackAnalysis(candidate({}), after, empty)).toMatchObject({ status: 'skipped', reason: 'no_candles' });
  });

  it('ARMED usa os niveis gravados; sem plano, sem tempo grafico ou sem fonte: skipped com o motivo', async () => {
    const armed = candidate({ signalState: 'ARMED', analysis: { symbol: 'BTCUSDT', timeframe: '15m', entry: 99.5, stopLoss: 98.5, takeProfit1: 101 } });
    expect(await trackAnalysis(armed, after, fetchOk)).toMatchObject({ entry: 99.5, stopLoss: 98.5, takeProfit1: 101, outcome: 'WIN' });
    expect(await trackAnalysis(candidate({ watchPlan: null }), after, fetchOk)).toMatchObject({ status: 'skipped', reason: 'no_plan' });
    expect(await trackAnalysis(candidate({ analysis: { symbol: 'BTCUSDT', timeframe: '?' } }, { groundingStats: null }), after, fetchOk))
      .toMatchObject({ reason: 'no_timeframe' });
    expect(await trackAnalysis(candidate({ analysis: { symbol: 'NAS100', timeframe: '15m' } }), after, fetchOk)).toMatchObject({ reason: 'no_source' });
  });

  it('indice (07/12/2026): velas da fonte somadas ao offset gravado; fino de 5m (a fonte so guarda 3,5 dias de 1m)', async () => {
    const offset = 50;
    const source = fine.map((c) => [c[0], c[1] - offset, c[2] - offset, c[3] - offset, c[4] - offset, 0] as StoredCandle);
    const fetchIndex = jest.fn(async (): Promise<CandleFetch> => ({ candles: source, source: 'hyperliquid', denied: null })) as unknown as typeof fetchWindow;
    const nq = candidate({ analysis: { symbol: 'NQ1!', timeframe: '15m' } }, {
      groundingStats: { interval: '15m', coverage: 'injected', numbers: { atr14: 1 }, priceOffset: offset },
    });
    const row = await trackAnalysis(nq, after, fetchIndex);
    expect(row).toMatchObject({ status: 'tracked', outcome: 'WIN', fillPrice: 99.5, entry: 99.5, candleInterval: '5m', refFillPrice: 100 });
    expect((fetchIndex as unknown as jest.Mock).mock.calls.map((c) => c[1])).toEqual(['15m', '5m']);
    // Velha demais para o 5m da fonte: 15m.
    const old = await trackAnalysis(nq, t0 + TRACKER_RULES.indexFineMaxAgeMs + M, fetchIndex);
    expect(old?.candleInterval).toBe('15m');
  });
});

describe('margem do stop do WATCH = a do validador', () => {
  it('BTCUSDT no regime normal: stop na P80 calibrada (98,483), nao no padrao de 0,25 ATR (98,75)', async () => {
    const watch = { ...plan, zoneLow: 99.2, zoneHigh: 99.5, invalidation: 99 };
    const row = await trackAnalysis(
      candidate({ watchPlan: watch }, { groundingStats: { interval: '15m', coverage: 'injected', numbers: { atr14: 1, volRegime: 'normal' } } }),
      after,
      fetchOk,
    );
    expect(stopMarginAtr(calibrationPair('BTCUSDT'), 'normal')).toBe(STOP_MARGIN_P80['BTCUSDT:normal']);
    expect(row).toMatchObject({ status: 'tracked', entry: 99.5 });
    expect(row?.stopLoss).toBeCloseTo(98.483, 6);
  });

  it('sem regime gravado (analise antiga): o mesmo padrao do validador', async () => {
    const watch = { ...plan, zoneLow: 99.2, zoneHigh: 99.5, invalidation: 99 };
    const row = await trackAnalysis(candidate({ watchPlan: watch }), after, fetchOk);
    expect(row?.stopLoss).toBeCloseTo(99 - ENGINE_RULES.stopMarginAtr, 6);
  });
});

describe('startAnalysisTracker (DDL do boot)', () => {
  afterEach(() => jest.useRealTimers());

  it('DDL com lock_timeout de 5 s; falhou, tenta de novo a cada 10 min e so entao agenda a varredura', async () => {
    jest.useFakeTimers();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const executed: string[] = [];
    let failures = 2;
    const prisma = {
      $executeRawUnsafe: jest.fn((sql: string) => sql),
      $transaction: jest.fn(async (ops: string[]) => {
        if (failures > 0) { failures--; throw new Error('canceling statement due to lock timeout'); }
        executed.push(...ops);
      }),
      $queryRawUnsafe: jest.fn(async () => []),
    };
    try {
      startAnalysisTracker(prisma as never);
      await jest.advanceTimersByTimeAsync(0);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('tentativa 1');
      expect(String(warn.mock.calls[0][0])).toContain('lock timeout');

      // Sem colunas, nada de varredura.
      await jest.advanceTimersByTimeAsync(TRACKER_RULES.ddlRetryMs - 1);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(String(warn.mock.calls[1][0])).toContain('tentativa 2');

      await jest.advanceTimersByTimeAsync(TRACKER_RULES.ddlRetryMs);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Tabela pronta na tentativa 3'));
      expect(executed).toHaveLength(TRACKER_SQL.length * 2);
      TRACKER_SQL.forEach((sql, i) => {
        expect(executed[2 * i]).toBe("SET LOCAL lock_timeout = '5s'");
        expect(executed[2 * i + 1]).toBe(sql);
      });
      expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(TRACKER_RULES.firstDelayMs);
      expect(prisma.$queryRawUnsafe).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });
});

describe('perfis de risco (AnalysisProfileTrack)', () => {
  const watchLevels = { entry: 99.5, stopLoss: 98, takeProfit1: 101, takeProfit2: null, tp1R: 1, riskAtr: 1.5 };
  const riskProfiles = {
    conservative: { state: 'NO_TRADE', entry: null, stopLoss: null, takeProfit1: null, takeProfit2: null, watchLevels: null, direction: 'long', reasons: [] },
    balanced: { state: 'WATCH', entry: null, stopLoss: null, takeProfit1: null, takeProfit2: null, watchLevels, direction: 'long', reasons: [] },
    aggressive: { state: 'ENTER_NOW', entry: 100, stopLoss: 99, takeProfit1: 101.4, takeProfit2: null, watchLevels: null, direction: 'long', reasons: [] },
  };

  it('uma analise com riskProfiles gera 3 linhas, cada uma com o estado e os niveis do perfil', async () => {
    (fetchOk as unknown as jest.Mock).mockClear();
    const rows = await trackProfiles(candidate({ riskProfiles }), after, fetchOk);
    expect(rows?.map((r) => r.profile)).toEqual(['conservative', 'balanced', 'aggressive']);
    expect(rows?.[0]).toMatchObject({ signalState: 'NO_TRADE', status: 'skipped', reason: 'no_plan' });
    expect(rows?.[1]).toMatchObject({ signalState: 'WATCH', status: 'tracked', entry: 99.5, stopLoss: 98, takeProfit1: 101, outcome: 'WIN' });
    expect(rows?.[2]).toMatchObject({ signalState: 'ENTER_NOW', status: 'tracked', entry: 100, stopLoss: 99, takeProfit1: 101.4, fillPrice: 100 });
    // velas buscadas uma vez so (tf + fina), nao 2 por perfil
    expect(fetchOk).toHaveBeenCalledTimes(2);
  });

  it('sem riskProfiles, nenhuma linha', async () => {
    expect(await trackProfiles(candidate({}), after, fetchOk)).toEqual([]);
  });

  it('janela aberta: nada gravado, fica para a volta seguinte', async () => {
    expect(await trackProfiles(candidate({ riskProfiles }), t0 + 60 * M, fetchOk)).toBeNull();
  });

  it('runAnalysisTracker grava as linhas por perfil com ON CONFLICT e nao mexe no AnalysisTrack ja existente', async () => {
    const c = candidate({ riskProfiles });
    const db = fakeDb({ queue: [queueRow(c, { hasTrack: true })], candidates: { [c.id]: c } });
    const exec = db.$executeRawUnsafe;
    await runAnalysisTracker(db as never, after, fetchOk);
    const sqls = exec.mock.calls.map((c) => String((c as unknown[])[0]));
    expect(sqls.filter((q) => q.includes('"AnalysisProfileTrack"') && q.includes('ON CONFLICT ("analysisId", "profile") DO NOTHING'))).toHaveLength(3);
    expect(sqls.some((q) => q.includes('INSERT INTO "tickrify"."AnalysisTrack"'))).toBe(false);
  });
});

// ── Fila (07/12/2026) ───────────────────────────────────────────────────────

type Cand = ReturnType<typeof candidate>;

function queueRow(c: Cand, extra: Record<string, unknown> = {}) {
  const r = c.result as Record<string, any>;
  return {
    id: c.id, createdAt: c.createdAt, watchPlan: r.watchPlan ?? null, symbol: r.analysis.symbol, timeframe: r.analysis.timeframe,
    groundingInterval: (c.groundingStats as Record<string, any>).interval, riskProfiles: r.riskProfiles ?? null,
    hasTrack: false, profiles: [], attempts: null, nextAt: null, lastReason: null, dirStretched: null, ...extra,
  };
}

/** Banco falso: responde pelo texto do SQL. `claimed: false` = outra instancia reservou. */
function fakeDb(opts: { queue: unknown[]; candidates: Record<string, unknown>; store?: unknown[]; claimed?: boolean }) {
  const exec = jest.fn(async (..._args: unknown[]) => 1);
  const query = jest.fn(async (sql: string, ...args: unknown[]) => {
    if (sql.includes('LEFT JOIN "tickrify"."AnalysisTrackAttempt"')) return opts.queue;
    if (sql.includes('RETURNING "analysisId"')) return opts.claimed === false ? [] : [{ analysisId: args[0] }];
    if (sql.includes('"MarketCandle"')) {
      const [from, to] = [Date.parse(String(args[2])), Date.parse(String(args[3]))];
      return ((opts.store ?? []) as { openTime: Date }[]).filter((r) => r.openTime.getTime() >= from && r.openTime.getTime() <= to);
    }
    if (sql.includes('WHERE a."id" = $1')) return [opts.candidates[String(args[0])]].filter(Boolean);
    return [];
  });
  return { $executeRawUnsafe: exec, $queryRawUnsafe: query };
}

const sqlOf = (db: ReturnType<typeof fakeDb>) => db.$executeRawUnsafe.mock.calls.map((c) => c as unknown[]);
const inserts = (db: ReturnType<typeof fakeDb>) => sqlOf(db).filter((c) => String(c[0]).includes('INSERT INTO "tickrify"."AnalysisTrack" ('));
const retries = (db: ReturnType<typeof fakeDb>) => sqlOf(db).filter((c) => String(c[0]).includes('UPDATE "tickrify"."AnalysisTrackAttempt"'));

const gold = (id: string, minutes = 0) =>
  candidate({ analysis: { symbol: 'XAUUSD', timeframe: '15m' } }, { id, createdAt: new Date(t0 + minutes * M) });
const btc = (id: string, minutes = 0) => candidate({}, { id, createdAt: new Date(t0 + minutes * M) });

describe('fila do rastreador (07/12/2026)', () => {
  it('cota negada no ouro nao trava cripto: a raia de forex para na volta, cripto e resolvida', async () => {
    const items = [gold('g1'), gold('g2', 1), gold('g3', 2), btc('b1', 3)];
    const db = fakeDb({ queue: items.map((c) => queueRow(c)), candidates: Object.fromEntries(items.map((c) => [c.id, c])) });
    const source = jest.fn(async (symbol: string): Promise<CandleFetch> =>
      symbol === 'XAUUSD' ? { candles: null, source: null, denied: 'budget' } : { candles: fine, source: 'binance', denied: null });
    const r = await runAnalysisTracker(db as never, after, source as unknown as typeof fetchWindow);
    expect(r).toMatchObject({ tracked: 1, denied: 1 });
    expect(inserts(db).map((c) => c[1])).toEqual(['b1']);
    // um pedido so ao ouro: recusa de cota para a raia inteira
    expect(source.mock.calls.filter((c) => c[0] === 'XAUUSD')).toHaveLength(1);
    expect(retries(db)).toHaveLength(1);
    expect(retries(db)[0].slice(1, 2)).toEqual(['g1']);
    expect(retries(db)[0][4]).toBe('budget');
  });

  it('espera crescente: 30 min, 1h, 2h... ate 6h; quem ainda espera nao e tentado', async () => {
    expect([1, 2, 3, 4, 5, 6, 9].map((n) => backoffMs(n) / M)).toEqual([30, 60, 120, 240, 360, 360, 360]);
    const c = btc('b1');
    const db = fakeDb({ queue: [queueRow(c, { attempts: 2, nextAt: new Date(after + M) })], candidates: { b1: c } });
    const r = await runAnalysisTracker(db as never, after, fetchOk);
    expect(r).toMatchObject({ waiting: 1, ready: 0, tracked: 0 });
    expect(inserts(db)).toHaveLength(0);
  });

  it('teto de tentativas ou de idade: linha skipped com no_candles, sem pedir velas', async () => {
    const old = gold('g_old');
    const tired = gold('g_tired');
    const db = fakeDb({
      queue: [queueRow(old), queueRow(tired, { attempts: TRACKER_RULES.maxAttempts, lastReason: 'budget' })],
      candidates: { g_old: old, g_tired: tired },
    });
    const source = jest.fn(async (): Promise<CandleFetch> => ({ candles: fine, source: 'twelvedata', denied: null }));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const r = await runAnalysisTracker(db as never, old.createdAt.getTime() + TRACKER_RULES.giveUpAgeMs, source as unknown as typeof fetchWindow);
      expect(r.gaveUp).toBe(2);
    } finally {
      warn.mockRestore();
    }
    expect(source).not.toHaveBeenCalled();
    expect(inserts(db).map((c) => [c[1], c[8], c[9]])).toEqual([['g_old', 'skipped', 'no_candles'], ['g_tired', 'skipped', 'no_candles']]);
    expect(sqlOf(db).filter((c) => String(c[0]).startsWith('DELETE FROM "tickrify"."AnalysisTrackAttempt"'))).toHaveLength(2);
  });

  it('preenchimento: NO_TRADE sem plano grava direto (fora do teto); cada raia alterna a mais antiga e a mais nova', async () => {
    const noTrades = Array.from({ length: 30 }, (_, i) => candidate({ signalState: 'NO_TRADE', watchPlan: null }, { id: `n${i}`, createdAt: new Date(t0 + i * M) }));
    const btcs = Array.from({ length: 10 }, (_, i) => btc(`b${i}`, 100 + i));
    const all = [...noTrades, ...btcs];
    const db = fakeDb({ queue: all.map((c) => queueRow(c)), candidates: Object.fromEntries(all.map((c) => [c.id, c])) });
    const r = await runAnalysisTracker(db as never, after, fetchOk);
    expect(r.skipped).toBe(30);
    expect(r.tracked).toBe(TRACKER_RULES.laneCap.crypto);
    const tracked = inserts(db).map((c) => String(c[1])).filter((id) => id.startsWith('b'));
    expect(tracked).toEqual(['b0', 'b9', 'b1', 'b8', 'b2', 'b7']);
  });

  it('erro numa analise fica nela: as outras seguem e a volta termina', async () => {
    const items = [btc('b_err'), btc('b_ok', 1)];
    const db = fakeDb({ queue: items.map((c) => queueRow(c)), candidates: Object.fromEntries(items.map((c) => [c.id, c])) });
    let first = true;
    const source = jest.fn(async (): Promise<CandleFetch> => {
      if (first) { first = false; throw new Error('boom'); }
      return { candles: fine, source: 'binance', denied: null };
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const r = await runAnalysisTracker(db as never, after, source as unknown as typeof fetchWindow);
      expect(r).toMatchObject({ errors: 1, tracked: 1 });
    } finally {
      warn.mockRestore();
    }
    expect(retries(db)[0][4]).toBe('error');
    expect(inserts(db).map((c) => c[1])).toEqual(['b_ok']);
  });

  it('outra instancia com a analise reservada: nada buscado nem gravado', async () => {
    const c = btc('b1');
    const db = fakeDb({ queue: [queueRow(c)], candidates: { b1: c }, claimed: false });
    const source = jest.fn(fetchOk);
    const r = await runAnalysisTracker(db as never, after, source as unknown as typeof fetchWindow);
    expect(r.busy).toBe(1);
    expect(source).not.toHaveBeenCalled();
    expect(inserts(db)).toHaveLength(0);
  });

  it('prioridade da cota: todo pedido ao Twelve Data sai como sweeper, nunca como analise ou monitor', async () => {
    const pace = TRACKER_RULES.fxPaceMs;
    (TRACKER_RULES as { fxPaceMs: number }).fxPaceMs = 0;
    const spy = jest.spyOn(twelveData, 'twelveDataTimeSeries').mockResolvedValue({ ok: false, reason: 'budget' });
    try {
      const items = [gold('g1')];
      const db = fakeDb({ queue: items.map((c) => queueRow(c)), candidates: { g1: items[0] } });
      await runAnalysisTracker(db as never, after, realFetchWindow);
      expect(spy).toHaveBeenCalled();
      expect(new Set(spy.mock.calls.map((c) => c[0].consumer))).toEqual(new Set(['sweeper']));
    } finally {
      spy.mockRestore();
      (TRACKER_RULES as { fxPaceMs: number }).fxPaceMs = pace;
    }
  });

  it('mesmas velas, mesmo resultado: a linha da fila e a do trackAnalysis direto sao identicas (fonte ou armazem)', async () => {
    const g = gold('g1');
    const direct = await trackAnalysis(g as never, after, fetchOk);
    const viaSource = fakeDb({ queue: [queueRow(g)], candidates: { g1: g } });
    await runAnalysisTracker(viaSource as never, after, fetchOk);
    // Armazem cobrindo a janela inteira: nenhum pedido ao Twelve Data, linha igual.
    const store = fine.map((c) => ({ openTime: new Date(c[0]), open: c[1], high: c[2], low: c[3], close: c[4], volume: c[5], fetchedAt: new Date(after) }));
    // Do inicio da janela (criacao - 15 min) ate o fim dela.
    const coverEnd = [{ ...store[0], openTime: new Date(t0 - 15 * M) }, ...store, { ...store[2], openTime: new Date(trackingWindowEnd(g.createdAt, plan, 'XAUUSD', '15m') as number) }];
    const source = jest.fn(fetchOk);
    const viaStore = fakeDb({ queue: [queueRow(g)], candidates: { g1: g }, store: coverEnd });
    await runAnalysisTracker(viaStore as never, after, source as unknown as typeof fetchWindow);
    const cols = (row: unknown[]) => row.slice(1, 27);
    const expected = [
      direct!.analysisId, direct!.promptVer, direct!.engineVersion, direct!.symbol, direct!.timeframe, direct!.signalState, direct!.dataMode,
      direct!.status, direct!.reason, direct!.outcome, direct!.touched, direct!.touchedAt, direct!.filled, direct!.fillAt, direct!.fillPrice,
      direct!.entry, direct!.stopLoss, direct!.takeProfit1, direct!.mfeR, direct!.maeR, direct!.missed, direct!.candleInterval,
      direct!.direction, direct!.atr, direct!.refOutcome, direct!.refFillPrice,
    ];
    expect(cols(inserts(viaSource)[0])).toEqual(expected);
    // $28 e $29: o alvo de 1R, gravado junto na mesma linha.
    expect(String(inserts(viaSource)[0][0])).toContain('"outcome1R", "r1R"');
    expect(inserts(viaSource)[0].slice(28, 30)).toEqual([direct!.outcome1R, direct!.r1R]);
    // $30: a marca do filtro de volatilidade, na mesma linha.
    expect(String(inserts(viaSource)[0][0])).toContain('"outcome1R", "r1R", "wouldDowngrade"');
    expect(inserts(viaSource)[0][30]).toBe(direct!.wouldDowngrade);
    // $31 e $32: a votacao completa, na mesma linha.
    expect(String(inserts(viaSource)[0][0])).toContain('"wouldDowngrade", "voteAgreementFull", "voteWouldDowngrade"');
    expect(inserts(viaSource)[0].slice(31, 33)).toEqual([direct!.voteAgreementFull, direct!.voteWouldDowngrade]);
    // $33: a qualidade do WATCH, na mesma linha.
    expect(String(inserts(viaSource)[0][0])).toContain('"voteWouldDowngrade", "watchGrade")');
    expect(String(inserts(viaSource)[0][0])).toContain('$32, $33)');
    expect(inserts(viaSource)[0][33]).toBe(direct!.watchGrade);
    expect(direct).toMatchObject({ status: 'tracked', outcome: 'WIN' });
    expect(source).not.toHaveBeenCalled();
    expect(cols(inserts(viaStore)[0]).slice(0, 7)).toEqual(expected.slice(0, 7));
    expect(cols(inserts(viaStore)[0])[9]).toBe('WIN');
  });

  it('/health e aba Motor: conta pendentes, atrasadas (janela fechada ha mais de 24h) e a ultima recusa', async () => {
    const items = [gold('g1'), btc('b1', 1)];
    const db = fakeDb({
      queue: [queueRow(items[0], { attempts: 3, nextAt: new Date(after + M), lastReason: 'budget' }), queueRow(items[1])],
      candidates: {},
    });
    const s = await trackerQueueStatus(db as never, after);
    expect(s).toMatchObject({ pending: 2, overdue: 2, byLane: { fx: 1, crypto: 1 }, lastReasons: { budget: 1 } });
    expect(s.oldestHours).toBeGreaterThan(24);
  });
});

describe('tempo de direcao esticado (medicao do rastreador)', () => {
  const H4 = 240 * M;
  const bars = (f: (i: number) => number): StoredCandle[] =>
    Array.from({ length: 130 }, (_, i) => [t0 - (130 - i) * H4, f(i), f(i) + 1, f(i) - 1, f(i) + 0.5, 0] as StoredCandle);

  it('subida ate o topo da janela: compra esticada; venda no topo nao', () => {
    const up = bars((i) => 100 + i);
    expect(directionStretched('BTCUSDT', up, '4h', t0, 'long')).toBe(true);
    expect(directionStretched('BTCUSDT', up, '4h', t0, 'short')).toBe(false);
  });

  it('menos velas fechadas que a analise usou: null (nunca chuta)', () => {
    expect(directionStretched('BTCUSDT', bars((i) => 100 + i).slice(-50), '4h', t0, 'long')).toBeNull();
  });
});

describe('alvo fixo em 1R (oneRTarget, 15/12/2026)', () => {
  const H = 60 * M;
  it('compra no ouro: +1R numa vela depois do fill = WIN, +1', () => {
    const bars = [[t0, 3700, 3702, 3698, 3701], [t0 + M, 3701, 3710.2, 3700, 3709]];
    expect(oneRTarget(bars, true, { index: 0, price: 3700 }, 3690)).toEqual({ outcome: 'WIN', r: 1 });
  });

  it('venda no ouro: +1R e o stop na mesma vela contam como stop', () => {
    const bars = [[t0, 3700, 3701, 3699, 3700], [t0 + M, 3700, 3710.5, 3689, 3695]];
    expect(oneRTarget(bars, false, { index: 0, price: 3700 }, 3710)).toEqual({ outcome: 'LOSS', r: -1 });
  });

  it('venda no forex: +1R na vela do fill nao conta, o stop depois e LOSS', () => {
    const bars = [[t0, 1.1, 1.1002, 1.0985, 1.0995], [t0 + M, 1.0995, 1.1011, 1.0994, 1.101]];
    expect(oneRTarget(bars, false, { index: 0, price: 1.1 }, 1.101)).toEqual({ outcome: 'LOSS', r: -1 });
  });

  it('compra no forex: nada em 48h = TIMEOUT, 0; vela depois das 48h nao entra', () => {
    const bars = [[t0, 1.1, 1.1002, 1.0998, 1.1], [t0 + H, 1.1, 1.1005, 1.0995, 1.1], [t0 + 49 * H, 1.1, 1.103, 1.1, 1.102]];
    expect(oneRTarget(bars, true, { index: 0, price: 1.1 }, 1.099)).toEqual({ outcome: 'TIMEOUT', r: 0 });
  });

  it('o alvo e medido a partir do preco executado, nao da entrada do plano', () => {
    // Fill em 3705 (escorregou), stop 3690: risco 15, alvo 3720. 3712 nao basta.
    const bars = [[t0, 3705, 3706, 3704, 3705], [t0 + M, 3705, 3712, 3703, 3710], [t0 + 2 * M, 3710, 3720, 3709, 3719]];
    expect(oneRTarget(bars, true, { index: 0, price: 3705 }, 3690)).toEqual({ outcome: 'WIN', r: 1 });
    expect(oneRTarget(bars.slice(0, 2), true, { index: 0, price: 3705 }, 3690)).toEqual({ outcome: 'TIMEOUT', r: 0 });
  });

  it('sem risco (fill no stop): null', () => {
    expect(oneRTarget([[t0, 1, 1, 1, 1]], true, { index: 0, price: 1 }, 1)).toBeNull();
  });
});
