import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { CHART_PROMO, __resetChartPromoForTests, chartCreditIds, chartCreditsLeft, chartPromoActive, claimChartCredit } from './chart-promo';
import { getFreeQuota } from './free-quota';
import { buildClientContext } from '../modules/ai/ai.service';
import { CreateAnalysisDto } from '../modules/ai/dto/create-analysis.dto';
import { ChartCandlesQueryDto } from '../modules/market/dto/chart-candles.dto';
import { MarketController } from '../modules/market/market.controller';
import { recentCandles as recentCandlesMock } from '../modules/market/candle-store';

jest.mock('../modules/market/candle-store', () => ({
  ...jest.requireActual('../modules/market/candle-store'),
  recentCandles: jest.fn(),
}));
const recentCandles = recentCandlesMock as jest.Mock;

const BEFORE = new Date('2026-12-15T12:00:00Z');
const AFTER = new Date('2027-01-01T03:00:00Z');

describe('creditos de teste do grafico (02/12/2026)', () => {
  beforeEach(() => __resetChartPromoForTests());

  it('valem ate 31/12 23:59 de Brasilia, 5 por conta', () => {
    expect(CHART_PROMO.perUser).toBe(5);
    expect(chartPromoActive(BEFORE)).toBe(true);
    expect(chartPromoActive(new Date('2027-01-01T02:59:59.000Z'))).toBe(true);
    expect(chartPromoActive(AFTER)).toBe(false);
  });

  it('saldo: 5 menos os usados; depois da data, zero', async () => {
    const raw = jest.fn(async (sql: string) => (sql.includes('to_regclass') ? [{ ok: true }] : [{ analysisId: 'a1' }, { analysisId: 'a2' }])) as any;
    await expect(chartCreditsLeft(raw, 'u1', BEFORE)).resolves.toBe(3);
    await expect(chartCreditsLeft(raw, 'u1', AFTER)).resolves.toBe(0);
  });

  it('tabela ausente ou banco fora: nenhum credito conta (a cota segue como antes)', async () => {
    await expect(chartCreditIds(jest.fn(async () => [{ ok: false }]) as any, 'u1')).resolves.toEqual([]);
    __resetChartPromoForTests();
    await expect(chartCreditIds(jest.fn(async () => { throw new Error('down'); }) as any, 'u1')).resolves.toEqual([]);
    await expect(chartCreditIds(undefined, 'u1')).resolves.toEqual([]);
  });

  it('reserva: trava a conta, conta os usados e recusa no limite ou depois da data', async () => {
    const tx = (used: number) => ({
      $executeRawUnsafe: jest.fn(async () => 1),
      $queryRawUnsafe: jest.fn(async () => [{ n: used }]),
    });
    const free = tx(4);
    await expect(claimChartCredit(free as any, 'u1', BEFORE)).resolves.toBe(true);
    expect(free.$executeRawUnsafe).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', 'chart-credit:u1');
    await expect(claimChartCredit(tx(5) as any, 'u1', BEFORE)).resolves.toBe(false);
    const late = tx(0);
    await expect(claimChartCredit(late as any, 'u1', AFTER)).resolves.toBe(false);
    expect(late.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it('cota gratis: analise paga com credito fica fora de todas as contagens', async () => {
    const rows = [
      { id: 'a1', status: 'completed', recommendation: 'BUY' },
      { id: 'a2', status: 'completed', recommendation: 'BUY' },
      { id: 'a3', status: 'completed', recommendation: 'BUY' },
    ];
    const prisma = {
      user: { findUnique: jest.fn(async () => ({ freeQuotaResetAt: null })) },
      analysis: {
        count: jest.fn(async ({ where }: { where: any }) =>
          rows.filter((r) => {
            if (where.id?.notIn?.includes(r.id)) return false;
            if (typeof where.status === 'string' && r.status !== where.status) return false;
            if (where.status?.not && r.status === where.status.not) return false;
            if (where.status?.notIn?.includes(r.status)) return false;
            if (where.recommendation?.in && !where.recommendation.in.includes(r.recommendation)) return false;
            return true;
          }).length),
      },
      $queryRawUnsafe: jest.fn(async (sql: string) => {
        if (sql.includes(`to_regclass('"tickrify"."ChartCredit"')`)) return [{ ok: true }];
        if (sql.includes('FROM "tickrify"."ChartCredit"')) return [{ analysisId: 'a3' }];
        return [];
      }),
    };
    const q = await getFreeQuota(prisma as any, 'u1');
    expect(q).toMatchObject({ signalsUsed: 2, totalUsed: 2, exhausted: false });
  });

  it('origem so vale com ativo de cripto; forex ou sem dica viram envio normal', () => {
    expect(buildClientContext({ hintSymbol: 'BTCUSDT', hintTimeframe: '15m', origin: 'chart' })).toEqual({ source: 'web', hintSymbol: 'BTCUSDT', hintTimeframe: '15m', origin: 'chart' });
    expect(buildClientContext({ hintSymbol: 'XAUUSD', hintTimeframe: '15m', origin: 'chart' })).toEqual({ source: 'web', hintSymbol: 'XAUUSD', hintTimeframe: '15m' });
    expect(buildClientContext({ origin: 'chart' })).toBeNull();
  });

  it('DTOs contra o ValidationPipe real: campos fechados', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    await expect(pipe.transform({ symbol: 'BTCUSDT', timeframe: '15m' }, { type: 'query', metatype: ChartCandlesQueryDto })).resolves.toMatchObject({ symbol: 'BTCUSDT' });
    await expect(pipe.transform({ symbol: 'BTC USDT;', timeframe: '15m' }, { type: 'query', metatype: ChartCandlesQueryDto })).rejects.toBeDefined();
    await expect(pipe.transform({ symbol: 'BTCUSDT', timeframe: '2h' }, { type: 'query', metatype: ChartCandlesQueryDto })).rejects.toBeDefined();
    await expect(pipe.transform({ origin: 'chart', hintSymbol: 'BTCUSDT' }, { type: 'body', metatype: CreateAnalysisDto })).resolves.toMatchObject({ origin: 'chart' });
    await expect(pipe.transform({ origin: 'screenshot' }, { type: 'body', metatype: CreateAnalysisDto })).rejects.toBeDefined();
  });
});

describe('GET /market/candles (grafico do Tickrify)', () => {
  const controller = new MarketController({} as any);

  it('cripto: devolve as velas sem o volume, pela chave do armazem', async () => {
    recentCandles.mockResolvedValue({ candles: [[1, 10, 12, 9, 11, 500], [2, 11, 13, 10, 12, 600]], source: 'binance', denied: null });
    await expect(controller.getCandles({ symbol: 'btcusd', timeframe: '15m' })).resolves.toEqual({
      symbol: 'BTCUSDT', timeframe: '15m', candles: [[1, 10, 12, 9, 11], [2, 11, 13, 10, 12]],
    });
    expect(recentCandles).toHaveBeenCalledWith('BTCUSDT', '15m');
  });

  it('forex, ouro ou ativo sem fonte: 422 sem buscar nada (licenca do Twelve Data)', async () => {
    recentCandles.mockClear();
    await expect(controller.getCandles({ symbol: 'XAUUSD', timeframe: '15m' })).rejects.toMatchObject({ response: { code: 'chart_asset_unsupported' } });
    await expect(controller.getCandles({ symbol: 'NAS100', timeframe: '15m' })).rejects.toMatchObject({ response: { code: 'chart_asset_unsupported' } });
    expect(recentCandles).not.toHaveBeenCalled();
  });

  it('fonte sem velas: 422 com motivo', async () => {
    recentCandles.mockResolvedValue({ candles: null, source: null, denied: null });
    await expect(controller.getCandles({ symbol: 'ETHUSDT', timeframe: '1h' })).rejects.toMatchObject({ response: { code: 'chart_candles_unavailable' } });
  });
});
