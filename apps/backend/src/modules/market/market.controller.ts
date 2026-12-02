import { Controller, Get, Query, UnprocessableEntityException, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/decorators/public.decorator';
import { MarketService } from './market.service';
import { ChartCandlesQueryDto } from './dto/chart-candles.dto';
import { AuthGuard } from '../auth/auth.guard';
import { candleMarketOf, recentCandles } from './candle-store';

@Controller('market')
export class MarketController {
  constructor(private readonly marketService: MarketService) {}

  /**
   * Public endpoint — no auth required.
   * Live crypto market context (funding rate, open interest, long/short, Fear & Greed).
   * For non-crypto symbols returns isCrypto=false with null metrics.
   *
   * GET /api/market/context?symbol=BTCUSD
   */
  @Public()
  @Get('context')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async getContext(@Query('symbol') symbol = '') {
    return this.marketService.getContext(symbol);
  }

  /**
   * Velas do "Analisar pelo grafico" (02/12/2026). Logado. So cripto: velas publicas da Binance/OKX, que podem aparecer
   * na tela. Forex e metais vem do Twelve Data, cuja licenca gratis nao deixa
   * mostrar preco ao cliente; indices e acoes nao tem fonte.
   *
   * GET /api/market/candles?symbol=BTCUSDT&timeframe=15m
   */
  @Get('candles')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async getCandles(@Query() query: ChartCandlesQueryDto) {
    const pair = candleMarketOf(query.symbol);
    if (!pair || pair.market !== 'crypto') {
      throw new UnprocessableEntityException({ code: 'chart_asset_unsupported', message: 'Charts are available for crypto pairs for now.' });
    }
    const res = await recentCandles(pair.key, query.timeframe);
    if (!res.candles || res.candles.length === 0) {
      throw new UnprocessableEntityException({ code: 'chart_candles_unavailable', message: 'No candles for this asset right now.' });
    }
    return { symbol: pair.key, timeframe: query.timeframe, candles: res.candles.map(([t, o, h, l, c]) => [t, o, h, l, c]) };
  }
}
