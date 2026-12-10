/**
 * Reacao aos eventos High (10/12/2026): calculo, sem duplicar, vela faltando
 * nao grava, Twelve Data nunca, e ouro/forex fora da tela.
 */
import type { StoredCandle } from '../market/candle-store';
import {
  INSERT_REACTION_SQL,
  computeReaction,
  defaultWindowReader,
  isVisibleSymbol,
  loadReactions,
  measuredSymbols,
  resetAgendaReactionsForTest,
  runAgendaReactionVolta,
  type ReactionDeps,
} from './agenda-reactions';
import * as candleStore from '../market/candle-store';

const MIN = 60_000;
const EVENT = Date.parse('2026-12-09T13:30:00Z');

/** Velas de 1m de -15 min a +4h15 com preco subindo 1 por minuto a partir de 100. */
function oneMinute(from = EVENT - 15 * MIN, to = EVENT + 255 * MIN): StoredCandle[] {
  const out: StoredCandle[] = [];
  for (let t = from; t <= to; t += MIN) {
    const i = (t - EVENT) / MIN;
    out.push([t, 100 + i, 101 + i, 99 + i, 101 + i, 0]);
  }
  return out;
}

describe('agenda: calculo da reacao', () => {
  it('abertura da vela do evento ate o fechamento em +5 min, +1h e +4h', () => {
    const r = computeReaction(oneMinute(), EVENT)!;
    expect(r.timeframe).toBe('1m');
    expect(r.basePrice).toBe(100);
    // Fecha a vela que comeca em +4 min (101 + 4) = 105.
    expect(r.move5m).toBe(5);
    expect(r.move1h).toBe(60);
    expect(r.move4h).toBe(240);
    expect(r.pct1h).toBeCloseTo(60);
  });

  it('cai para 5m quando so ha velas de 5m', () => {
    const fives = oneMinute().filter((c) => (c[0] - EVENT) % (5 * MIN) === 0).map((c): StoredCandle => [c[0], c[1], c[2], c[3], c[1] + 5, 0]);
    const r = computeReaction(fives, EVENT)!;
    expect(r.timeframe).toBe('5m');
    expect(r.move5m).toBe(5);
  });

  it('faltou a vela de +4h: nao mede', () => {
    expect(computeReaction(oneMinute(EVENT - 15 * MIN, EVENT + 200 * MIN), EVENT)).toBeNull();
    expect(computeReaction([], EVENT)).toBeNull();
  });
});

describe('agenda: ativos medidos e visiveis', () => {
  it('USD mede ouro, EURUSD, cripto e indice; GBP mede o par dela', () => {
    expect(measuredSymbols('USD')).toEqual(['XAUUSD', 'EURUSD', 'BTCUSDT', 'NAS100']);
    expect(measuredSymbols('GBP')).toEqual(['XAUUSD', 'EURUSD', 'GBPUSD']);
  });

  it('ouro e forex ficam fora da tela ate a licenca; cripto e indice aparecem', () => {
    expect(isVisibleSymbol('XAUUSD')).toBe(false);
    expect(isVisibleSymbol('EURUSD')).toBe(false);
    expect(isVisibleSymbol('BTCUSDT')).toBe(true);
    expect(isVisibleSymbol('NAS100')).toBe(true);
  });
});

describe('agenda: leitor de velas', () => {
  afterEach(() => jest.restoreAllMocks());

  it('ouro/forex: so o armazem, nunca fetchWindow (que chamaria o Twelve Data)', async () => {
    const fetchWindow = jest.spyOn(candleStore, 'fetchWindow');
    const db = { $queryRawUnsafe: jest.fn(async () => []), $executeRawUnsafe: jest.fn() };
    const got = await defaultWindowReader(db as any)('XAUUSD', EVENT, EVENT + 60 * MIN);
    expect(got).toBeNull();
    expect(fetchWindow).not.toHaveBeenCalled();
    expect(db.$queryRawUnsafe).toHaveBeenCalled();
    expect(String((db.$queryRawUnsafe.mock.calls[0] as unknown[])[0])).toContain('"MarketCandle"');
  });

  it('cripto: fonte gratis em 1m', async () => {
    const fetchWindow = jest.spyOn(candleStore, 'fetchWindow').mockResolvedValue({ candles: oneMinute(), source: 'binance', denied: null });
    const db = { $queryRawUnsafe: jest.fn(), $executeRawUnsafe: jest.fn() };
    const got = await defaultWindowReader(db as any)('BTCUSDT', EVENT, EVENT + 60 * MIN);
    expect(fetchWindow).toHaveBeenCalledWith('BTCUSDT', '1m', EVENT, EVENT + 60 * MIN);
    expect(got?.source).toBe('binance');
    expect(db.$queryRawUnsafe).not.toHaveBeenCalled();
  });
});

describe('agenda: volta', () => {
  beforeEach(() => resetAgendaReactionsForTest());
  const NOW = new Date(EVENT + 6 * 60 * MIN);

  function fakeDb(opts: { claim?: number; done?: { symbol: string }[] } = {}) {
    const inserts: unknown[][] = [];
    const db = {
      inserts,
      $executeRawUnsafe: jest.fn(async (sql: string, ...args: unknown[]) => {
        if (sql.includes('"CalendarReactionVolta" ("slotAt")')) return opts.claim ?? 1;
        if (sql === INSERT_REACTION_SQL) inserts.push(args);
        return 1;
      }),
      $queryRawUnsafe: jest.fn(async (sql: string) => {
        if (sql.includes('FROM "tickrify"."CalendarEventArchive"')) return [{ currency: 'USD', title: 'CPI m/m', eventAt: new Date(EVENT) }];
        if (sql.includes('FROM "tickrify"."CalendarEventReaction"')) {
          return (opts.done ?? []).map((d) => ({ currency: 'USD', title: 'CPI m/m', eventAt: new Date(EVENT), symbol: d.symbol }));
        }
        return [];
      }),
    };
    return db;
  }

  const deps = (db: ReturnType<typeof fakeDb>, readWindow: ReactionDeps['readWindow']): ReactionDeps => ({
    db: db as any, readWindow, now: () => NOW, log: () => undefined,
  });

  it('grava so o que tem vela; o resto tenta na proxima volta', async () => {
    const db = fakeDb();
    const readWindow = jest.fn(async (symbol: string) => (symbol === 'BTCUSDT' ? { candles: oneMinute(), source: 'binance', external: true } : null));
    const out = await runAgendaReactionVolta(deps(db, readWindow));
    expect(out).toMatchObject({ ran: true, measured: 1, missing: 3 });
    expect(db.inserts).toHaveLength(1);
    expect(db.inserts[0].slice(0, 4)).toEqual(['USD', 'CPI m/m', new Date(EVENT), 'BTCUSDT']);
    expect(db.inserts[0][6]).toBe(60);
  });

  it('nao mede de novo o que ja esta gravado', async () => {
    const db = fakeDb({ done: [{ symbol: 'BTCUSDT' }, { symbol: 'XAUUSD' }, { symbol: 'EURUSD' }, { symbol: 'NAS100' }] });
    const readWindow = jest.fn();
    const out = await runAgendaReactionVolta(deps(db, readWindow));
    expect(readWindow).not.toHaveBeenCalled();
    expect(out.measured).toBe(0);
  });

  it('a outra instancia ja reservou a janela: nao faz nada', async () => {
    const db = fakeDb({ claim: 0 });
    const readWindow = jest.fn();
    const out = await runAgendaReactionVolta(deps(db, readWindow));
    expect(out.ran).toBe(false);
    expect(readWindow).not.toHaveBeenCalled();
  });

  it('no maximo 3 pedidos de indice por volta, dentro dos 20', async () => {
    const db = fakeDb();
    const days = Array.from({ length: 6 }, (_, i) => ({ currency: 'USD', title: 'CPI m/m', eventAt: new Date(EVENT - i * 24 * 60 * MIN) }));
    db.$queryRawUnsafe.mockImplementation(async (sql: string) => (sql.includes('FROM "tickrify"."CalendarEventArchive"') ? days : []));
    const readWindow = jest.fn(async () => null);
    const out = await runAgendaReactionVolta(deps(db, readWindow));
    const asked = readWindow.mock.calls.map((c) => (c as unknown[])[0]);
    expect(asked.filter((s) => s === 'NAS100')).toHaveLength(3);
    expect(out.indexFetches).toBe(3);
    expect(out.fetches).toBeLessThanOrEqual(20);
  });

  it('erro do leitor fica contido', async () => {
    const db = fakeDb();
    const readWindow = jest.fn(async () => { throw new Error('boom'); });
    const out = await runAgendaReactionVolta(deps(db, readWindow));
    expect(out).toMatchObject({ ran: true, measured: 0, missing: 4 });
  });
});

describe('agenda: leitura para a tela', () => {
  it('esconde ouro/forex e o historico so com 3 ou mais medicoes', async () => {
    const at = new Date(EVENT);
    const db = {
      $executeRawUnsafe: jest.fn(),
      $queryRawUnsafe: jest.fn(async (sql: string) => {
        if (sql.includes('COUNT(*)')) {
          return [
            { currency: 'USD', title: 'CPI m/m', symbol: 'BTCUSDT', n: 3, avgAbs1h: 410.5, maxAbs1h: 800 },
            { currency: 'USD', title: 'CPI m/m', symbol: 'NAS100', n: 2, avgAbs1h: 50, maxAbs1h: 90 },
            { currency: 'USD', title: 'CPI m/m', symbol: 'XAUUSD', n: 9, avgAbs1h: 12, maxAbs1h: 30 },
          ];
        }
        return [
          { currency: 'USD', title: 'CPI m/m', eventAt: at, symbol: 'BTCUSDT', move5m: 1, move1h: -42, move4h: 3, pct1h: -0.05 },
          { currency: 'USD', title: 'CPI m/m', eventAt: at, symbol: 'XAUUSD', move5m: 1, move1h: 2, move4h: 3, pct1h: 0.1 },
        ];
      }),
    };
    const { measured, history } = await loadReactions(db as any, [{ currency: 'USD', title: 'CPI m/m', eventAt: at.toISOString() }], new Date(EVENT + MIN));
    expect(measured.get(`USD|CPI m/m|${at.toISOString()}`)?.map((r) => r.symbol)).toEqual(['BTCUSDT']);
    expect(history.get('USD|CPI m/m')).toEqual([{ symbol: 'BTCUSDT', n: 3, avgAbs1h: 410.5, maxAbs1h: 800 }]);
  });
});
