import { TradesService } from './trades.service';

// B2 synthetic service fixtures: no real account/order/candle history or database.
const NOW = new Date('2026-10-22T12:00:00Z');
const pendingAt = new Date('2026-10-14T12:00:00Z');
function fixture(status = 'pending_order', at = pendingAt, timeline = [{ status: 'pending_order', at: at.toISOString() }]) {
  let stored: any = { analysisId: 'synthetic-analysis', status, direction: 'BUY', symbol: 'TEST', timeframe: '1h',
    entryPrice: null, plannedEntry: 100, stopLoss: 95, target: 110, pendingAt: at, closeReason: null, timeline };
  const analysis = { id: stored.analysisId, createdAt: at, status: 'completed', recommendation: 'BUY',
    result: { analysis: { symbol: 'TEST', timeframe: '1h', entry: 100, entryType: 'limit', stopLoss: 95, takeProfit1: 110 } } };
  const prisma = {
    analysis: { findFirst: jest.fn().mockImplementation(async () => analysis) },
    $queryRawUnsafe: jest.fn().mockImplementation(async (sql: string) => sql.includes('FROM "tickrify"."TradeState"') ? [stored] : []),
    $executeRawUnsafe: jest.fn().mockImplementation(async (sql: string, ...args: any[]) => {
      if (sql.includes('INSERT INTO "tickrify"."TradeState"')) {
        stored = { ...stored, status: args[2], closeReason: args[12], timeline: JSON.parse(args[13]) };
      }
      return 1;
    }),
  };
  const service = new TradesService(prisma as any, {} as any, {} as any);
  (service as any).ready = true; // No boot, DDL, network, model or real DB.
  return { service, prisma, analysis, stored: () => stored };
}

describe('B2 synthetic temporal state: expiration response', () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(NOW));
  afterEach(() => jest.useRealTimers());

  it('returns the same expiration event already persisted, on the very first view', async () => {
    const f = fixture();
    const original = JSON.stringify(f.stored());
    const previous = f.stored();
    const first = await f.service.view('synthetic-user', 'synthetic-analysis');
    expect(first.status).toBe('expired');
    expect(first.timeline).toEqual(f.stored().timeline);
    expect(first.timeline.at(-1)).toEqual({ status: 'expired', at: NOW.toISOString(), closeReason: 'cancelled' });
    expect(JSON.stringify(previous)).toBe(original);
    expect(f.prisma.$executeRawUnsafe).toHaveBeenCalledTimes(2);
    const verdictWrite = f.prisma.$executeRawUnsafe.mock.calls[1];
    expect(verdictWrite.slice(1)).toEqual(['synthetic-analysis', 'synthetic-user', 'no_fill', NOW]);
    const reload = await f.service.view('synthetic-user', 'synthetic-analysis');
    expect(first).toEqual(reload);
    expect(f.prisma.$executeRawUnsafe).toHaveBeenCalledTimes(2);
  });

  it('returns the persisted 50-event cap, including expiration, without an extra database read', async () => {
    const timeline = Array.from({ length: 50 }, (_, i) => ({ status: 'pending_order', at: new Date(pendingAt.getTime() + i).toISOString() }));
    const f = fixture('pending_order', pendingAt, timeline);
    const view = await f.service.view('synthetic-user', 'synthetic-analysis');
    expect(view.timeline).toEqual(f.stored().timeline);
    expect(view.timeline).toHaveLength(50);
    expect(view.timeline.at(-1)?.status).toBe('expired');
    expect(f.prisma.$queryRawUnsafe).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['pending_order', new Date(NOW.getTime() - 7 * 86400000 + 1)],
    ['in_trade', pendingAt],
    ['cancelled', pendingAt],
  ])('preserves %s without introducing expiration by price or a new expiry rule', async (status, at) => {
    const f = fixture(status, at);
    const view = await f.service.view('synthetic-user', 'synthetic-analysis');
    expect(view.status).toBe(status);
    expect(view.timeline).toEqual(f.stored().timeline);
    expect(f.prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  });

  it('keeps the existing administrative expiry boundary at exactly seven days', async () => {
    const f = fixture('pending_order', new Date(NOW.getTime() - 7 * 86400000));
    expect((await f.service.view('synthetic-user', 'synthetic-analysis')).status).toBe('expired');
  });

  it('does not treat a WAIT with retained levels as a pre-approved order', async () => {
    const f = fixture();
    f.analysis.recommendation = 'WAIT';
    await expect(f.service.view('synthetic-user', 'synthetic-analysis')).rejects.toMatchObject({ response: { code: 'not_a_trade' } });
    expect(f.prisma.$queryRawUnsafe).not.toHaveBeenCalled();
    expect(f.prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  });
});

describe('WATCH com entrada registrada vira operacao (01/12/2026)', () => {
  const ENTRY = { plan: 'level', direction: 'long', entry: 74480, stopLoss: 74310, takeProfit1: 74710, rr: 1.35, at: '2026-12-01T15:00:00.000Z' };
  function watchFixture() {
    let stored: any = null;
    const inserts: any[][] = [];
    const analysis = {
      id: 'watch-analysis', createdAt: new Date('2026-12-01T14:00:00Z'), status: 'completed', recommendation: 'WAIT',
      result: {
        signalState: 'WATCH',
        analysis: { symbol: 'BTCUSDT', timeframe: '15m' },
        watchPlan: { direction: 'long', zoneLow: 74440, zoneHigh: 74500, invalidation: 74300, target1: 74710, target2: null, validForCandles: 6, trigger: 'pullback', triggerType: 'zone_reaction' },
        watchLevels: { entry: 74470, stopLoss: 74310, takeProfit1: 74710, takeProfit2: null, tp1R: 1.5, riskAtr: 1.3 },
      },
    };
    const prisma = {
      analysis: { findFirst: jest.fn(async () => analysis) },
      $queryRawUnsafe: jest.fn(async (sql: string) => {
        if (sql.includes('SELECT "watchEntry"')) return [{ watchEntry: ENTRY }];
        if (sql.includes('FROM "tickrify"."TradeState"')) return stored ? [stored] : [];
        return [];
      }),
      $executeRawUnsafe: jest.fn(async (sql: string, ...args: any[]) => {
        if (sql.includes('INSERT INTO "tickrify"."TradeState"')) {
          inserts.push(args);
          stored = { analysisId: args[0], status: args[2], direction: args[3], symbol: args[4], timeframe: args[5], entryPrice: args[6] ?? stored?.entryPrice ?? null,
            plannedEntry: args[7], stopLoss: args[8], target: args[9], pendingAt: null, closeReason: args[12], timeline: JSON.parse(args[13]) };
        }
        return 1;
      }),
      // Alertas (syncTradeAlerts / tradeAlertsOf): SQL em template.
      $queryRaw: jest.fn(async () => []),
      $executeRaw: jest.fn(async () => 0),
    };
    const service = new TradesService(prisma as any, {} as any, {} as any);
    (service as any).ready = true;
    return { service, prisma, inserts, stored: () => stored };
  }

  it('"I entered": estado aberto com direcao, stop e alvo da entrada gravada e o preco digitado; os alertas acompanham', async () => {
    const f = watchFixture();
    await f.service.syncFromVerdict('u1', 'watch-analysis', 'open', 74480);
    expect(f.inserts).toHaveLength(1);
    const [id, user, status, direction, symbol, , entryPrice, plannedEntry, stopLoss, target] = f.inserts[0];
    expect([id, user, status, direction, symbol, entryPrice, plannedEntry, stopLoss, target]).toEqual(['watch-analysis', 'u1', 'in_trade', 'BUY', 'BTCUSDT', 74480, 74470, 74310, 74710]);
    // Alertas conferidos logo depois de gravar (o TradeState e lido pelo syncTradeAlerts).
    expect(f.prisma.$queryRaw).toHaveBeenCalled();
    // O resultado nao e gravado de volta (quem marcou foi o setWatchEntry).
    expect(f.prisma.$executeRawUnsafe.mock.calls.some((call: any[]) => String(call[0]).includes('"userVerdict"'))).toBe(false);
  });

  it('preco corrigido com a operacao aberta: grava o preco novo; mesmo preco nao grava nada', async () => {
    const f = watchFixture();
    await f.service.syncFromVerdict('u1', 'watch-analysis', 'open', 74480);
    await f.service.syncFromVerdict('u1', 'watch-analysis', 'open', 74480);
    expect(f.inserts).toHaveLength(1);
    await f.service.syncFromVerdict('u1', 'watch-analysis', 'open', 74490);
    expect(f.inserts).toHaveLength(2);
    expect(f.inserts[1][6]).toBe(74490);
  });

  it('desfazer a entrada: o estado volta a sugerido (e os alertas sao cancelados)', async () => {
    const f = watchFixture();
    await f.service.syncFromVerdict('u1', 'watch-analysis', 'open', 74480);
    await f.service.syncFromVerdict('u1', 'watch-analysis', null);
    expect(f.stored().status).toBe('suggested');
  });

  it('o painel mostra a operacao do WATCH com o plano da entrada', async () => {
    const f = watchFixture();
    await f.service.syncFromVerdict('u1', 'watch-analysis', 'open', 74480);
    const view = await f.service.view('u1', 'watch-analysis');
    expect(view).toMatchObject({ status: 'in_trade', direction: 'BUY', entryPrice: 74480, plannedEntry: 74470, stopLoss: 74310, target: 74710, alerts: [], alertsAvailable: true });
  });
});

describe('grafico novo: analise recente do mesmo ativo (01/12/2026; operacao aberta saiu em 19/12/2026)', () => {
  const PNG = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(64).fill(0)]).toString('base64')}`;
  const OPEN = { analysisId: 'open-xau', status: 'in_trade', direction: 'BUY', symbol: 'XAUUSD', timeframe: '15m', entryPrice: 4150, plannedEntry: 4150,
    stopLoss: 4120, target: 4180, pendingAt: null, closeReason: null, timeline: [], updatedAt: new Date('2026-12-01T20:00:00Z'), since: new Date('2026-12-01T19:30:00Z') };
  const RECENT = { id: 'recent-xau', createdAt: new Date('2026-12-01T21:52:00Z'), symbol: 'FX:XAUUSD', timeframe: '15m', signalState: 'WATCH' };

  function matchFixture(opts: { open?: unknown[]; recent?: unknown[]; read?: () => Promise<string | null> }) {
    const prisma = {
      analysis: { findFirst: jest.fn() },
      $queryRawUnsafe: jest.fn(async (sql: string) => {
        if (sql.includes('FROM "tickrify"."TradeState"')) return opts.open ?? [];
        if (sql.includes('FROM "tickrify"."Analysis"')) return opts.recent ?? [];
        return [];
      }),
      $executeRawUnsafe: jest.fn(async () => 1),
    };
    const adapter = { readChartSymbol: jest.fn(opts.read ?? (async () => 'XAUUSD')) };
    const service = new TradesService(prisma as any, adapter as any, {} as any);
    (service as any).ready = true;
    return { service, prisma, adapter };
  }

  it('sem analise nas ultimas 2h: nem le a imagem, mesmo com operacao aberta do mesmo ativo', async () => {
    const f = matchFixture({ open: [OPEN] });
    await expect(f.service.matchRecent('u1', undefined, PNG)).resolves.toEqual({ symbol: null, recent: [] });
    expect(f.adapter.readChartSymbol).not.toHaveBeenCalled();
  });

  it('analise do mesmo ativo ha poucos minutos vira a sugestao de atualizar, mesmo sem operacao aberta', async () => {
    const f = matchFixture({ recent: [RECENT, { ...RECENT, id: 'recent-btc', symbol: 'BTCUSDT' }] });
    const res = await f.service.matchRecent('u1', undefined, PNG);
    expect(res.recent).toEqual([{ analysisId: 'recent-xau', symbol: 'FX:XAUUSD', timeframe: '15m', createdAt: '2026-12-01T21:52:00.000Z', signalState: 'WATCH' }]);
    expect(res).not.toHaveProperty('matches');
    const sql = String(f.prisma.$queryRawUnsafe.mock.calls.find(([s]: [string]) => String(s).includes('"Analysis"'))?.[0]);
    expect(sql).toContain(`"status" = 'completed' AND "isDemo" = false`);
  });

  it('operacao aberta (GET /trades/open): a janela conta de quando abriu e a resposta traz essa data', async () => {
    const f = matchFixture({ open: [OPEN] });
    const res = await f.service.listOpen('u1');
    expect(res).toEqual([expect.objectContaining({ analysisId: 'open-xau', since: '2026-12-01T19:30:00.000Z' })]);
    const sql = String(f.prisma.$queryRawUnsafe.mock.calls.find(([s]: [string]) => String(s).includes('"TradeState"'))?.[0]);
    expect(sql).toContain('COALESCE("openedAt", "pendingAt", "createdAt") > NOW()');
    expect(sql).not.toContain('"updatedAt" > NOW()');
  });

  it('ativo escolhido pela pessoa dispensa a leitura do print', async () => {
    const f = matchFixture({ recent: [RECENT] });
    const res = await f.service.matchRecent('u1', undefined, PNG, 'XAUUSD');
    expect(f.adapter.readChartSymbol).not.toHaveBeenCalled();
    expect(res.recent).toHaveLength(1);
  });

  it('outro ativo ou leitura que falha: nada para perguntar', async () => {
    const other = matchFixture({ open: [OPEN], recent: [RECENT], read: async () => 'EURUSD' });
    await expect(other.service.matchRecent('u1', undefined, PNG)).resolves.toMatchObject({ recent: [] });
    const failed = matchFixture({ recent: [RECENT], read: async () => { throw new Error('model down'); } });
    await expect(failed.service.matchRecent('u1', undefined, PNG)).resolves.toEqual({ symbol: null, recent: [] });
  });

  it('leitura lenta: desiste em 8 s e segue como analise nova', async () => {
    jest.useFakeTimers();
    try {
      const f = matchFixture({ recent: [RECENT], read: () => new Promise(() => undefined) });
      const pending = f.service.matchRecent('u1', undefined, PNG);
      await jest.advanceTimersByTimeAsync(8_000);
      await expect(pending).resolves.toEqual({ symbol: null, recent: [] });
    } finally {
      jest.useRealTimers();
    }
  });
});
