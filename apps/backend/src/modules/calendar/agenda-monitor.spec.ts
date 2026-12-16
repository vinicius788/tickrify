/**
 * Monitor de noticia da Agenda (15/12/2026): estados pelas velas, avisos sem
 * duplicar, ouro/forex escondidos e o teto de pedidos por fonte (1 por minuto,
 * 2 com a vela do minuto atrasada), so de T+5 a T+30.
 */
import type { StoredCandle } from '../market/candle-store';
import { REACTION_RULES } from './agenda-reactions';
import * as candleStore from '../market/candle-store';
import {
  MONITOR_RULES,
  defaultCandleReader,
  evaluateReaction,
  loadMonitor,
  monitorSymbols,
  resetAgendaMonitorForTest,
  result1hFields,
  resultAt1h,
  runAgendaMonitorTick,
  sqlMonitorStore,
  type AlertKind,
  type MonitorDeps,
  type MonitorEvent,
  type MonitorRow,
  type MonitorStore,
} from './agenda-monitor';

const MIN = 60_000;
/** Quarta, 08:30 em Nova York: CME aberta. */
const T = Date.parse('2026-12-16T13:30:00Z');
const EVENT: MonitorEvent = { currency: 'USD', title: 'CPI m/m', eventAt: new Date(T) };

type Ohlc = [number, number, number, number];
/** Velas de 1m de T-60 a T+40: base parada em 100 (range 1) e `shape(minuto)` depois de T. */
function candles(shape: (m: number) => Ohlc | null): StoredCandle[] {
  const out: StoredCandle[] = [];
  for (let m = -60; m <= 40; m++) {
    const v = m < 0 ? ([100, 100.5, 99.5, 100] as Ohlc) : shape(m);
    if (v) out.push([T + m * MIN, v[0], v[1], v[2], v[3], 0]);
  }
  return out;
}
/** 1a vela de 5 min forte: cai (ou sobe) 1 por minuto de 100. */
const strong = (dir: 1 | -1) => (m: number): Ohlc | null => {
  if (m >= 5) return null;
  const o = 100 + dir * m;
  const c = o + dir;
  return [o, Math.max(o, c) + 0.1, Math.min(o, c) - 0.1, c];
};
const then = (first: (m: number) => Ohlc | null, after: Record<number, number>, rest: number) => (m: number): Ohlc | null => {
  if (m < 5) return first(m);
  const c = after[m] ?? rest;
  return [c, c + 0.05, c - 0.05, c];
};

describe('agenda-monitor: decisao pelas velas', () => {
  it('SELL confirmado: fechamento de 1m abaixo da minima da 1a vela de 5 min', () => {
    // Vela 5m: abre 100, fecha 95, minima 94,9. Em T+6 fecha 94,5.
    const series = candles(then(strong(-1), { 5: 95.2, 6: 94.5 }, 95.5));
    expect(evaluateReaction(series, T, T + 5 * MIN + 8000)).toMatchObject({ status: 'leaning_sell', level: 94.9, openPrice: 100 });
    const ev = evaluateReaction(series, T, T + 9 * MIN);
    expect(ev.status).toBe('confirmed_sell');
    expect(ev.level).toBe(94.9);
    expect(ev.confirmPrice).toBe(94.5);
    expect(ev.confirmedAt?.getTime()).toBe(T + 7 * MIN);
  });

  it('BUY confirmado: fechamento acima da maxima', () => {
    const series = candles(then(strong(1), { 7: 105.6 }, 104.8));
    expect(evaluateReaction(series, T, T + 6 * MIN).status).toBe('leaning_buy');
    const ev = evaluateReaction(series, T, T + 10 * MIN);
    expect(ev).toMatchObject({ status: 'confirmed_buy', level: 105.1, confirmPrice: 105.6 });
  });

  it('sem direcao: vela pequena (range < 1,5x a media) ou corpo curto', () => {
    const small = candles((m) => (m < 5 ? [100, 100.6, 99.6, 100.4] : [100, 100.1, 99.9, 100]));
    expect(evaluateReaction(small, T, T + 6 * MIN).status).toBe('no_direction');
    // Range grande, mas pavio: corpo 1 de range 5.
    const wick = candles((m) => (m < 5 ? (m === 2 ? [100, 103, 98, 100.2] : [100, 100.3, 99.9, 100.2]) : [100, 100.1, 99.9, 100]));
    expect(evaluateReaction(wick, T, T + 6 * MIN).status).toBe('no_direction');
  });

  it('invalidado: fecha alem do lado oposto antes de confirmar', () => {
    const series = candles(then(strong(-1), { 8: 100.4 }, 96));
    expect(evaluateReaction(series, T, T + 12 * MIN)).toMatchObject({ status: 'invalidated', level: 94.9 });
  });

  it('expirado: tendencia sem confirmar ate T+30', () => {
    const series = candles(then(strong(-1), {}, 96));
    expect(evaluateReaction(series, T, T + 29 * MIN).status).toBe('leaning_sell');
    expect(evaluateReaction(series, T, T + 30 * MIN).status).toBe('expired');
  });

  it('vela ainda aberta nao conta; antes de T+5 fica monitorando', () => {
    const series = candles(then(strong(-1), { 5: 94 }, 96));
    expect(evaluateReaction(series, T, T + 4 * MIN).status).toBe('monitoring');
    // Em T+5:30 a vela de T+5 ainda nao fechou.
    expect(evaluateReaction(series, T, T + 5 * MIN + 30_000).status).toBe('leaning_sell');
  });

  it('faltou vela da 1a de 5 min: monitorando ate T+30, depois expirado', () => {
    const series = candles((m) => (m === 2 ? null : [100, 100.1, 99.9, 100]));
    expect(evaluateReaction(series, T, T + 10 * MIN).status).toBe('monitoring');
    expect(evaluateReaction(series, T, T + 31 * MIN).status).toBe('expired');
  });
});

describe('agenda-monitor: ativos', () => {
  it('ouro e forex escondidos (flag desligada); so BTCUSDT e NAS100 em evento de USD', () => {
    expect(MONITOR_RULES.includeFx).toBe(false);
    expect(monitorSymbols('USD', new Date(T))).toEqual(['BTCUSDT', 'NAS100']);
    expect(monitorSymbols('EUR', new Date(T))).toEqual([]);
    expect(monitorSymbols('USD', new Date(T), true)).toEqual(['XAUUSD', 'EURUSD', 'BTCUSDT', 'NAS100']);
  });

  it('indice sai com a CME fechada (sabado)', () => {
    expect(monitorSymbols('USD', new Date('2026-12-19T15:00:00Z'))).toEqual(['BTCUSDT']);
  });

  it('ouro/forex: o leitor so le o armazem, nunca fetchWindow (Twelve Data)', async () => {
    const fetchWindow = jest.spyOn(candleStore, 'fetchWindow');
    const db = { $queryRawUnsafe: jest.fn(async () => []), $executeRawUnsafe: jest.fn() };
    expect(await defaultCandleReader(db as any)('XAUUSD', T, T + 30 * MIN)).toBeNull();
    expect(fetchWindow).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });
});

// ─── Volta com armazem em memoria ────────────────────────────────────────────

function memoryStore(events: MonitorEvent[], watchers: Array<{ userId: string; symbol: string }>, price1h?: (r: MonitorRow) => number | null) {
  const rows = new Map<string, MonitorRow>();
  const ticks = new Set<number>();
  const attempts = new Map<string, number>();
  const alerts = new Set<string>();
  const key = (r: MonitorRow) => `${r.currency}|${r.title}|${r.eventAt.toISOString()}|${r.symbol}`;
  const store: MonitorStore = {
    ensure: async () => undefined,
    claimTick: async (slot) => (ticks.has(slot.getTime()) ? false : (ticks.add(slot.getTime()), true)),
    claimFetch: async (source, slot) => {
      const k = `${source}|${slot.getTime()}`;
      const n = attempts.get(k) ?? 0;
      if (n >= MONITOR_RULES.maxAttemptsPerMinute) return false;
      attempts.set(k, n + 1);
      return true;
    },
    highEvents: async (from, to) => events.filter((e) => e.eventAt >= from && e.eventAt <= to),
    rows: async (from, to) => [...rows.values()].filter((r) => r.eventAt >= from && r.eventAt <= to),
    save: async (r) => { rows.set(key(r), { ...r }); },
    fillPrice1h: async () => {
      if (!price1h) return;
      for (const r of rows.values()) if (r.price1h === null) r.price1h = price1h(r);
    },
    watchers: async () => watchers,
    claimAlert: async (kind: AlertKind, eventId, userId) => {
      const k = `${kind}|${eventId}|${userId}`;
      return alerts.has(k) ? false : (alerts.add(k), true);
    },
  };
  return { store, rows };
}

/** `lateAt` = minutos (desde T) em que a vela do minuto so chega `lateMs` depois da virada. */
function harness(series: Record<string, StoredCandle[]>, opts: { failAt?: Set<number>; lateAt?: Set<number>; lateMs?: number; price1h?: (r: MonitorRow) => number | null } = {}) {
  let now = T - 15 * MIN;
  const calls: Array<{ symbol: string; at: number }> = [];
  const sent: Array<{ userId: string; title: string }> = [];
  const { store, rows } = memoryStore([EVENT], [
    { userId: 'u1', symbol: 'BTCUSD' },
    { userId: 'u1', symbol: 'BTCUSDT' },
    { userId: 'u2', symbol: 'NQ' },
    { userId: 'u3', symbol: 'XAUUSD' },
  ], opts.price1h);
  const deps: MonitorDeps = {
    store,
    readCandles: async (symbol, _from, to) => {
      calls.push({ symbol, at: now });
      if (opts.failAt?.has(Math.floor((now - T) / MIN))) return null;
      const slot = Math.floor(now / MIN) * MIN;
      const late = opts.lateAt?.has((slot - T) / MIN) && now - slot < (opts.lateMs ?? 6_000);
      return series[symbol].filter((c) => c[0] < to && !(late && c[0] === slot - MIN));
    },
    notify: async (userId, message) => { sent.push({ userId, title: message.title }); return 1; },
    now: () => new Date(now),
    sleep: async (ms) => { now += ms; },
    log: () => undefined,
    appUrl: 'https://tickrify.com',
  };
  const runUntil = async (endMs: number, stepMs: number) => {
    while (now <= endMs) {
      await runAgendaMonitorTick(deps);
      now += stepMs;
    }
  };
  return { deps, calls, sent, rows, runUntil, setNow: (v: number) => { now = v; } };
}

const statusOf = (rows: Map<string, MonitorRow>, symbol: string) => [...rows.values()].find((r) => r.symbol === symbol)?.status;

describe('agenda-monitor: volta', () => {
  const sell = candles(then(strong(-1), { 6: 94.5 }, 95.5));
  const buy = candles(then(strong(1), { 7: 105.6 }, 104.8));

  it('T-10 abre o monitor e avisa uma vez por pessoa; confirmacao manda UM segundo aviso', async () => {
    const h = harness({ BTCUSDT: sell, NAS100: buy });
    await h.runUntil(T + 40 * MIN, 8_000);
    expect(statusOf(h.rows, 'BTCUSDT')).toBe('confirmed_sell');
    expect(statusOf(h.rows, 'NAS100')).toBe('confirmed_buy');
    const pre = h.sent.filter((s) => s.title.includes('in '));
    // u1 (BTC, dois nomes) e u2 (NQ = NAS100); u3 so tem ouro.
    expect(pre.map((s) => s.userId).sort()).toEqual(['u1', 'u2']);
    expect(pre[0].title).toBe('USD CPI m/m in 10 min · BTCUSDT, NAS100');
    const confirm = h.sent.filter((s) => s.title.includes('confirmed'));
    expect(confirm.map((s) => s.userId).sort()).toEqual(['u1', 'u2']);
    expect(confirm.find((s) => s.userId === 'u1')!.title).toContain('BTCUSDT SELL confirmed');
    expect(confirm.find((s) => s.userId === 'u2')!.title).toContain('NAS100 BUY confirmed');
  });

  it('vela do minuto em dia: 1 pedido por minuto por fonte e zero fora de T+5 a T+30', async () => {
    const flat = candles(then(strong(-1), {}, 96));
    const h = harness({ BTCUSDT: flat, NAS100: flat });
    // Volta a cada 7 s (duas instancias, relogio torto): o teto vale por minuto.
    await h.runUntil(T + 45 * MIN, 7_000);
    for (const symbol of ['BTCUSDT', 'NAS100']) {
      const minutes = h.calls.filter((c) => c.symbol === symbol).map((c) => Math.floor(c.at / MIN));
      expect(new Set(minutes).size).toBe(minutes.length);
      for (const at of h.calls.filter((c) => c.symbol === symbol).map((c) => c.at)) {
        expect(at).toBeGreaterThanOrEqual(T + 5 * MIN);
        expect(at).toBeLessThan(T + 31 * MIN);
      }
    }
    expect(statusOf(h.rows, 'BTCUSDT')).toBe('expired');
    expect(statusOf(h.rows, 'NAS100')).toBe('expired');
  });

  it('sem evento na janela: zero pedidos', async () => {
    const h = harness({ BTCUSDT: sell, NAS100: sell });
    h.setNow(T - 3 * 60 * MIN);
    await h.runUntil(T - 11 * MIN, 30_000);
    h.setNow(T + 32 * MIN);
    await h.runUntil(T + 3 * 60 * MIN, 30_000);
    expect(h.calls).toHaveLength(0);
  });

  it('pedido falhou: pula o minuto sem repetir e segue no seguinte', async () => {
    const h = harness({ BTCUSDT: sell, NAS100: buy }, { failAt: new Set([5, 6]) });
    await h.runUntil(T + 12 * MIN, 5_000);
    const btcMinutes = h.calls.filter((c) => c.symbol === 'BTCUSDT').map((c) => Math.floor((c.at - T) / MIN));
    expect(btcMinutes.filter((m) => m === 5)).toHaveLength(1);
    expect(btcMinutes.filter((m) => m === 6)).toHaveLength(1);
    expect(statusOf(h.rows, 'BTCUSDT')).toBe('confirmed_sell');
  });

  it('evento visto so depois de T (worker reiniciou): monitora sem aviso de T-10', async () => {
    const h = harness({ BTCUSDT: sell, NAS100: buy });
    h.setNow(T + 2 * MIN);
    await h.runUntil(T + 20 * MIN, 20_000);
    expect(h.sent.filter((s) => s.title.includes('in '))).toHaveLength(0);
    expect(statusOf(h.rows, 'BTCUSDT')).toBe('confirmed_sell');
  });

  it('vela atrasada: a 2a tentativa (5 s depois, no mesmo minuto) traz a vela e decide', async () => {
    // A vela de T+6 (que confirma o SELL) so chega 4 s depois da virada de T+7.
    const prep = harness({ BTCUSDT: sell, NAS100: buy }, { lateAt: new Set([7]), lateMs: 4_000 });
    await prep.runUntil(T + 6 * MIN + 3_000, 60_000);
    expect(statusOf(prep.rows, 'BTCUSDT')).toBe('leaning_sell');
    prep.setNow(T + 7 * MIN + 3_000);
    const result = await runAgendaMonitorTick(prep.deps);
    // Depois da espera do BTC a vela do NAS100 ja chegou: ele nao precisa da 2a.
    expect(result.retries).toEqual({ binance: 1 });
    expect(statusOf(prep.rows, 'BTCUSDT')).toBe('confirmed_sell');
    const minute7 = prep.calls.filter((c) => Math.floor((c.at - T) / MIN) === 7);
    expect(minute7.map((c) => c.symbol)).toEqual(['BTCUSDT', 'BTCUSDT', 'NAS100']);
    expect(minute7[1].at - minute7[0].at).toBe(MONITOR_RULES.retryDelayMs);
  });

  it('vela sempre atrasada e voltas a cada 7 s: nunca mais de 2 tentativas por minuto por fonte', async () => {
    const all = new Set(Array.from({ length: 50 }, (_, i) => i - 10));
    const h = harness({ BTCUSDT: sell, NAS100: buy }, { lateAt: all, lateMs: 60_000 });
    await h.runUntil(T + 40 * MIN, 7_000);
    for (const symbol of ['BTCUSDT', 'NAS100']) {
      const perMinute = new Map<number, number>();
      for (const c of h.calls.filter((x) => x.symbol === symbol)) {
        const m = Math.floor(c.at / MIN);
        perMinute.set(m, (perMinute.get(m) ?? 0) + 1);
        expect(c.at).toBeGreaterThanOrEqual(T + 5 * MIN);
        expect(c.at).toBeLessThan(T + 31 * MIN);
      }
      expect(Math.max(...perMinute.values())).toBe(2);
    }
  });

  it('pedido que falhou nao ganha 2a tentativa', async () => {
    const h = harness({ BTCUSDT: sell, NAS100: buy }, { failAt: new Set([5]) });
    await h.runUntil(T + 4 * MIN + 3_000, 60_000);
    h.setNow(T + 5 * MIN + 3_000);
    const result = await runAgendaMonitorTick(h.deps);
    expect(result.fetches).toEqual({ binance: 1, hyperliquid: 1 });
    expect(result.retries).toEqual({});
    expect(h.calls.filter((c) => c.symbol === 'BTCUSDT')).toHaveLength(1);
  });
});

// ─── Como a noticia terminou (16/12/2026) ────────────────────────────────────

describe('agenda-monitor: lado da tendencia e resultado em +1h', () => {
  const nowOf = (h: { deps: MonitorDeps }) => h.deps.now().getTime();

  it('leaning e gravado na 1a vela forte e sobrevive ao expired (pela vela e pela volta)', async () => {
    const series = candles(then(strong(-1), {}, 96));
    expect(evaluateReaction(series, T, T + 6 * MIN)).toMatchObject({ status: 'leaning_sell', leaning: 'sell' });
    expect(evaluateReaction(series, T, T + 30 * MIN)).toMatchObject({ status: 'expired', leaning: 'sell' });
    expect(evaluateReaction(candles(then(strong(1), {}, 104)), T, T + 30 * MIN)).toMatchObject({ status: 'expired', leaning: 'buy' });
    // Sem 1a vela ou sem direcao: leaning null.
    expect(evaluateReaction(candles((m) => (m === 2 ? null : [100, 100.1, 99.9, 100])), T, T + 31 * MIN).leaning).toBeNull();
    expect(evaluateReaction(candles((m) => (m < 5 ? [100, 100.6, 99.6, 100.4] : [100, 100.1, 99.9, 100])), T, T + 6 * MIN).leaning).toBeNull();

    // Worker parou depois de T+6 e volta em T+40: a volta fecha em expired sem pedir vela e mantem o lado.
    const h = harness({ BTCUSDT: series, NAS100: series });
    await h.runUntil(T + 6 * MIN, 60_000);
    expect(statusOf(h.rows, 'BTCUSDT')).toBe('leaning_sell');
    const calls = h.calls.length;
    h.setNow(T + 40 * MIN);
    await runAgendaMonitorTick(h.deps);
    const row = [...h.rows.values()].find((r) => r.symbol === 'BTCUSDT')!;
    expect(row).toMatchObject({ status: 'expired', leaning: 'sell', level: 94.9 });
    expect(h.calls.length).toBe(calls);
    expect(nowOf(h)).toBe(T + 40 * MIN);
  });

  it('save no banco: leaning vai como parametro e o upsert nunca apaga o lado ja gravado', async () => {
    const calls: Array<{ sql: string; args: unknown[] }> = [];
    const db = { $executeRawUnsafe: jest.fn(async (sql: string, ...args: unknown[]) => { calls.push({ sql, args }); return 1; }), $queryRawUnsafe: jest.fn() };
    const row = { ...EVENT, symbol: 'BTCUSDT', ...evaluateReaction(candles(then(strong(-1), {}, 96)), T, T + 30 * MIN), price1h: null, source: 'binance' };
    await sqlMonitorStore(db as any).save(row);
    expect(calls[0].sql).toContain('"leaning" = COALESCE(EXCLUDED."leaning", "CalendarEventMonitor"."leaning")');
    expect(calls[0].args[13]).toBe('sell');
  });

  it('resultado a favor: SELL confirmado em 94,9 e preco em +1h 93,1 = +1,8 pts', () => {
    expect(resultAt1h({ status: 'confirmed_sell', level: 94.9, price1h: 93.1 })).toEqual({ points: 1.8, pct: 1.9, favorable: true });
    expect(resultAt1h({ status: 'confirmed_buy', level: 21000, price1h: 21085.5 })).toEqual({ points: 85.5, pct: 0.41, favorable: true });
  });

  it('resultado contra: BUY confirmado em 105,1 e preco em +1h 104 = -1,1 pts', () => {
    expect(resultAt1h({ status: 'confirmed_buy', level: 105.1, price1h: 104 })).toEqual({ points: -1.1, pct: -1.05, favorable: false });
    expect(resultAt1h({ status: 'confirmed_sell', level: 21000, price1h: 21040 })).toEqual({ points: -40, pct: -0.19, favorable: false });
  });

  it('+1h ainda ausente (ou nao confirmado): resultado null', () => {
    expect(resultAt1h({ status: 'confirmed_sell', level: 94.9, price1h: null })).toBeNull();
    expect(resultAt1h({ status: 'expired', level: 94.9, price1h: 93 })).toBeNull();
    expect(resultAt1h({ status: 'invalidated', level: 94.9, price1h: 93 })).toBeNull();
  });

  it('sem +1h: a hora em que o resultado sai e a da reacao medida (evento + settleMs = 4h05), nunca T+1h', () => {
    expect(REACTION_RULES.settleMs).toBe(245 * MIN);
    const eventAt = new Date(T);
    expect(result1hFields({ status: 'confirmed_sell', level: 94.9, price1h: null, eventAt })).toEqual({
      result1h: null, result1hAt: new Date(T + 245 * MIN).toISOString(),
    });
    // Com resultado, ou sem confirmar: sem hora prometida.
    expect(result1hFields({ status: 'confirmed_sell', level: 94.9, price1h: 93.1, eventAt }).result1hAt).toBeNull();
    expect(result1hFields({ status: 'expired', level: 94.9, price1h: null, eventAt }).result1hAt).toBeNull();
  });

  it('GET /week e /live leem leaning e resultado do banco', async () => {
    const base = { currency: 'USD', title: 'CPI m/m', eventAt: new Date(T), barHigh: 100.1, barLow: 94.9, openPrice: 100, confirmPrice: 94.5, source: 'binance' };
    const db = {
      $executeRawUnsafe: jest.fn(),
      $queryRawUnsafe: jest.fn(async () => [
        { ...base, symbol: 'BTCUSDT', status: 'confirmed_sell', leaning: 'sell', level: 94.9, confirmedAt: new Date(T + 7 * MIN), price1h: 93.1 },
        { ...base, symbol: 'NAS100', status: 'expired', leaning: 'buy', level: 105.1, confirmedAt: null, price1h: null },
      ]),
    };
    const out = await loadMonitor(db as any, [{ currency: 'USD', title: 'CPI m/m', eventAt: new Date(T).toISOString() }]);
    const list = [...out.values()][0];
    expect(list.find((m) => m.symbol === 'BTCUSDT')).toMatchObject({ leaning: 'sell', result1h: { points: 1.8, pct: 1.9, favorable: true }, result1hAt: null });
    expect(list.find((m) => m.symbol === 'NAS100')).toMatchObject({ status: 'expired', leaning: 'buy', result1h: null, result1hAt: null });
  });

  it('tabela antiga sem a coluna: o boot so acrescenta "leaning" (nada de recriar) e o save passa a gravar', async () => {
    // Banco de mentira com a tabela de 15/12 (sem leaning).
    const columns = new Set(['currency', 'title', 'eventAt', 'symbol', 'status', 'openPrice', 'barHigh', 'barLow', 'level', 'confirmedAt', 'confirmPrice', 'price1h', 'source', 'createdAt', 'updatedAt']);
    const statements: string[] = [];
    const db = {
      $queryRawUnsafe: jest.fn(),
      $executeRawUnsafe: jest.fn(async (sql: string) => {
        statements.push(sql);
        expect(sql).not.toMatch(/DROP|TRUNCATE/i);
        const add = sql.match(/ALTER TABLE "tickrify"\."CalendarEventMonitor" ADD COLUMN IF NOT EXISTS "(\w+)"/);
        if (add) columns.add(add[1]);
        const insert = sql.match(/INSERT INTO "tickrify"\."CalendarEventMonitor"\s*\(([^)]*)\)/);
        if (insert) for (const c of insert[1].split(',').map((x) => x.trim().replace(/"/g, ''))) {
          if (!columns.has(c)) throw new Error(`column "${c}" does not exist`);
        }
        return 1;
      }),
    };
    resetAgendaMonitorForTest();
    const store = sqlMonitorStore(db as any);
    await store.ensure();
    expect(columns.has('leaning')).toBe(true);
    expect(statements.filter((s) => /CREATE TABLE/.test(s)).every((s) => /IF NOT EXISTS/.test(s))).toBe(true);
    const row = { ...EVENT, symbol: 'BTCUSDT', ...evaluateReaction(candles(then(strong(-1), {}, 96)), T, T + 6 * MIN), price1h: null, source: 'binance' };
    await expect(store.save(row)).resolves.toBeUndefined();
    resetAgendaMonitorForTest();
  });

  it('resultado em +1h nao pede vela: os mesmos pedidos de antes, todos entre T+5 e T+30', async () => {
    const sell = candles(then(strong(-1), { 6: 94.5 }, 95.5));
    const run = async (until: number, price1h?: (r: MonitorRow) => number | null) => {
      const h = harness({ BTCUSDT: sell, NAS100: sell }, { price1h });
      await h.runUntil(until, 60_000);
      return h;
    };
    const sem = await run(T + 45 * MIN);
    // Agora com o price1h preenchido (pela reacao ja medida) e voltas ate T+2h.
    const com = await run(T + 120 * MIN, (r) => (r.status === 'confirmed_sell' ? 93.1 : null));
    expect(com.calls).toEqual(sem.calls);
    for (const c of com.calls) expect(c.at).toBeLessThan(T + 31 * MIN);
    const row = [...com.rows.values()].find((r) => r.symbol === 'BTCUSDT')!;
    expect(row).toMatchObject({ status: 'confirmed_sell', leaning: 'sell', price1h: 93.1 });
    expect(resultAt1h(row)).toEqual({ points: 1.8, pct: 1.9, favorable: true });
  });
});
