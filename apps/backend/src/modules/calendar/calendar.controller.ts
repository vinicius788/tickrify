import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import { PrismaService } from '../database/prisma.service';
import { EconomicCalendarService } from './calendar.service';
import { buildAgendaWeek } from './agenda';
import { buildAgendaLive } from './agenda-monitor';

const SYMBOL_PATTERN = /^[A-Za-z0-9./+-]{2,20}$/;

@Controller('calendar')
export class CalendarController {
  constructor(
    private readonly calendarService: EconomicCalendarService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Public endpoint — no auth required.
   * Returns high/medium impact economic events for the given symbol
   * within the next 24 hours (or a custom window).
   *
   * GET /api/calendar/events?symbol=XAUUSD
   * GET /api/calendar/events?symbol=EURUSD&hours=48
   */
  @Public()
  @Get('events')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async getEvents(
    @Query('symbol') symbol = 'XAUUSD',
    @Query('hours') hours = '24',
  ) {
    const windowHours = Math.min(Math.max(parseInt(hours) || 24, 1), 168);
    const { events, degraded } = await this.calendarService.getEventsForSymbol(symbol, new Date(), windowHours);
    // degraded=true = a busca na fonte falhou nesta tentativa (bug real em
    // 25/08/2026: um array vazio saindo daqui era indistinguível de "sem
    // evento agendado" e a tela mostrava um falso "tudo limpo"). O front
    // precisa deste campo para não afirmar coisa que não checou.
    return { symbol: symbol.toUpperCase(), events, degraded };
  }

  /**
   * Agenda do painel (10/12/2026): a semana inteira, todas as moedas, com
   * cenarios por template e a reacao medida. So leitura; nada daqui vai para a
   * analise. `symbols` = ativos que a tela quer cruzar (ex.: os do Vigiando),
   * alem da lista "My assets" da pessoa, lida aqui.
   *
   * GET /api/calendar/week?symbols=XAUUSD,BTCUSDT
   */
  @Get('week')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async getWeek(@CurrentUser() user: { id?: string } | undefined, @Query('symbols') symbols = '') {
    const extra = [...new Set(String(symbols).split(',').map((s) => s.trim().toUpperCase()).filter((s) => SYMBOL_PATTERN.test(s)))].slice(0, 20);
    return buildAgendaWeek(this.calendarService, this.prisma, await this.myAssets(user?.id), extra, new Date());
  }

  /**
   * Monitor de noticia (15/12/2026): eventos High entre T-10 e T+30 com o estado
   * por ativo. So le o banco (o worker grava); nunca busca vela. A tela consulta
   * a cada 10 s nessa janela e a cada 30 s fora dela.
   *
   * GET /api/calendar/live
   */
  @Get('live')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async getLive() {
    return buildAgendaLive(this.prisma, new Date());
  }

  /** "My assets" da pessoa; tabela ausente ou erro = lista vazia (filtro desligado). */
  private async myAssets(userId: string | undefined): Promise<string[]> {
    if (!userId) return [];
    try {
      const rows = await this.prisma.$queryRaw<Array<{ symbol: string }>>`
        SELECT "symbol" FROM "tickrify"."UserWatchAsset" WHERE "userId" = ${userId} ORDER BY "position" ASC, "symbol" ASC
      `;
      return rows.map((r) => r.symbol);
    } catch {
      return [];
    }
  }
}
