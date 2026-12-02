import { HttpException } from '@nestjs/common';
import { computeTradeMirror, mirrorRowsQuery, MIRROR_MIN_SAMPLE, type MirrorRow } from './trade-mirror';
import { TradesService } from './trades.service';

const ME = 'user-me';
let seq = 0;
function row(over: Partial<MirrorRow> = {}): MirrorRow {
  seq += 1;
  return {
    userId: ME,
    createdAt: new Date(Date.UTC(2026, 10, 1 + (seq % 25), 14)),
    verdict: 'tp1',
    symbol: 'BTCUSDT',
    timeframe: '1h',
    volRegime: 'normal',
    watchEntry: false,
    trackStatus: null,
    trackOutcome: null,
    touched: null,
    ...over,
  };
}
const many = (n: number, over: Partial<MirrorRow> = {}) => Array.from({ length: n }, () => row(over));

describe('computeTradeMirror: melhor contexto', () => {
  it('abaixo do minimo nao mostra cartao e diz quantas operacoes faltam', () => {
    const m = computeTradeMirror(ME, [...many(3), ...many(2, { verdict: 'stop' }).slice(0, 1)]);
    expect(m.closed).toBe(4);
    expect(m.bestContext).toBeNull();
    expect(m.contextMissing).toBe(MIRROR_MIN_SAMPLE - 4);
    expect(m.costlyHabit).toBeNull();
    expect(m.habitMissing).toBeGreaterThan(0);
  });

  it('com o minimo escolhe o ativo + tempo de maior taxa e conta so fechadas', () => {
    const rows = [
      ...many(4, { verdict: 'tp1' }), ...many(1, { verdict: 'stop' }),
      ...many(2, { symbol: 'EURUSD', verdict: 'tp2' }), ...many(3, { symbol: 'EURUSD', verdict: 'stop' }),
      ...many(4, { verdict: 'breakeven' }), ...many(4, { verdict: 'open' }), ...many(4, { verdict: null }),
    ];
    const m = computeTradeMirror(ME, rows);
    expect(m.closed).toBe(10);
    expect(m.bestContext).toMatchObject({ symbol: 'BTCUSDT', timeframe: '1h', trades: 5, wins: 4, winRate: 0.8 });
    expect(m.contextMissing).toBe(0);
  });

  it('usa a faixa UTC so quando ela tem amostra e melhora o grupo', () => {
    const at = (h: number) => new Date(Date.UTC(2026, 10, 3, h));
    const rows = [
      ...many(5, { createdAt: at(13) }),
      ...many(5, { createdAt: at(2), verdict: 'stop' }),
    ];
    const m = computeTradeMirror(ME, rows);
    expect(m.bestContext).toMatchObject({ hourBandUtc: 12, trades: 5, wins: 5, winRate: 1 });
  });

  it('conta de outro usuario nunca entra', () => {
    const m = computeTradeMirror(ME, [...many(4), ...many(10, { userId: 'someone-else' })]);
    expect(m.closed).toBe(4);
    expect(m.bestContext).toBeNull();
  });
});

describe('computeTradeMirror: habito mais caro', () => {
  it('aponta o padrao de pior taxa quando ele perde para o resto', () => {
    const rows = [
      ...many(1, { watchEntry: true, verdict: 'tp1' }),
      ...many(4, { watchEntry: true, verdict: 'stop' }),
      ...many(4, { volRegime: 'high', verdict: 'tp1' }),
      ...many(1, { volRegime: 'high', verdict: 'stop' }),
      ...many(5, { verdict: 'tp1' }),
    ];
    const m = computeTradeMirror(ME, rows);
    expect(m.costlyHabit).toMatchObject({ habit: 'watch_entry', trades: 5, wins: 1, winRate: 0.2 });
    expect(m.costlyHabit?.othersWinRate).toBeCloseTo(9 / 10);
    expect(m.habitMissing).toBe(0);
  });

  it('nivel do Watch nao tocado so conta com o rastreador medido', () => {
    const rows = [
      ...many(5, { watchEntry: true, verdict: 'stop', trackStatus: 'tracked', trackOutcome: 'TIMEOUT', touched: false }),
      ...many(5, { watchEntry: true, verdict: 'stop', trackStatus: 'tracked', trackOutcome: 'NO_CANDLES', touched: false }),
      ...many(5, { verdict: 'tp1' }),
    ];
    const m = computeTradeMirror(ME, rows);
    // watch_entry: 10 trades, 0 wins; watch_level_unreached: 5 trades, 0 wins. Empate de taxa vai para a amostra maior.
    expect(m.costlyHabit).toMatchObject({ habit: 'watch_entry', trades: 10, wins: 0 });
  });

  it('habito com taxa igual ou melhor que o resto nao vira cartao', () => {
    const rows = [...many(5, { volRegime: 'high', verdict: 'tp1' }), ...many(5, { verdict: 'stop' })];
    const m = computeTradeMirror(ME, rows);
    expect(m.costlyHabit).toBeNull();
    expect(m.habitMissing).toBe(0);
  });

  it('abaixo do minimo de um dos lados nao compara', () => {
    const rows = [...many(4, { volRegime: 'high', verdict: 'stop' }), ...many(10, { verdict: 'tp1' })];
    expect(computeTradeMirror(ME, rows).costlyHabit).toBeNull();
  });
});

describe('TradesService.mirror', () => {
  it('consulta so as operacoes do proprio usuario', async () => {
    const queryRaw = jest.fn().mockResolvedValue([...many(5), ...many(5, { userId: 'other' })]);
    const service = new TradesService({ $queryRaw: queryRaw } as any, {} as any, {} as any);
    const m = await service.mirror(ME);
    const sql = queryRaw.mock.calls[0][0];
    expect(sql.sql).toContain('WHERE a."userId" = ?');
    expect(sql.values[0]).toBe(ME);
    expect(m.closed).toBe(5);
  });

  it('falha de banco vira 503, nunca um espelho vazio', async () => {
    const service = new TradesService({ $queryRaw: jest.fn().mockRejectedValue(new Error('column missing')) } as any, {} as any, {} as any);
    await expect(service.mirror(ME)).rejects.toBeInstanceOf(HttpException);
  });

  it('a consulta filtra dono, status concluido e resultado fechado', () => {
    const sql = mirrorRowsQuery('abc');
    expect(sql.sql).toMatch(/a\."status" = 'completed' AND a\."userVerdict" IN \('tp1', 'tp2', 'stop'\)/);
    expect(sql.values).toEqual(['abc', 1000]);
  });
});
