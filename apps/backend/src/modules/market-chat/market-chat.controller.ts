import { BadRequestException, Body, Controller, Get, HttpCode, Logger, Post, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../database/prisma.service';
import { MarketChatDto } from './market-chat.dto';
import { MarketChatService, isDataFailure } from './market-chat.service';

/**
 * POST /market-chat: assinante paga 1 Tick; quem nao assina usa uma das 3
 * perguntas de boas-vindas da conta ou, depois delas, a gratis do dia (UTC). Resposta em text/event-stream (`delta`, `tool`,
 * `done`, `error` e, na gratis, `free` com o contador). Erro de acesso ou de
 * saldo sai ANTES do stream, como JSON normal (402 FREE_QUESTIONS_USED /
 * 400 INSUFFICIENT_TICKS).
 */
@Controller('market-chat')
export class MarketChatController {
  private readonly logger = new Logger(MarketChatController.name);

  constructor(
    private readonly chat: MarketChatService,
    private readonly prisma: PrismaService,
  ) {}

  /** Aba aberta: aquece o cache de velas e responde na hora (202). Nao cobra Tick. */
  @Post('warm')
  @UseGuards(AuthGuard)
  @HttpCode(202)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  warm() {
    this.chat.warm();
    return { ok: true };
  }

  /** Contador das gratis: boas-vindas e a do dia (so as respondidas). */
  @Get('free')
  @UseGuards(AuthGuard)
  async free(@CurrentUser() user: { id?: string; clerkUserId: string }) {
    return this.chat.freeQuota(await this.resolveUserId(user));
  }

  @Post()
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async ask(@CurrentUser() user: { id?: string; clerkUserId: string }, @Body() body: MarketChatDto, @Res() res: Response) {
    const userId = await this.resolveUserId(user);
    if (body.messages[body.messages.length - 1].role !== 'user') throw new BadRequestException('last message must be from the user');

    const charge = await this.chat.charge(userId);

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    let answered = false;
    let dataFailed = false;
    try {
      for await (const ev of this.chat.answer(body.messages, body.lang)) {
        if (ev.type === 'done') answered = true;
        if (ev.type === 'tool' && isDataFailure(ev.result)) dataFailed = true;
        res.write(`data: ${JSON.stringify(ev)}\n\n`);
      }
    } catch (err) {
      this.logger.error(`[market-chat] erro=internal user=${userId} ${String((err as Error)?.message ?? err).slice(0, 200)}`);
      res.write(`data: ${JSON.stringify({ type: 'error', code: 'internal' })}\n\n`);
    } finally {
      const free = await this.chat.settle({ id: userId, clerkUserId: user.clerkUserId }, charge, { answered, dataFailed });
      if (free) res.write(`data: ${JSON.stringify({ type: 'free', ...free })}\n\n`);
      res.end();
    }
  }

  private async resolveUserId(user: { id?: string; clerkUserId: string }): Promise<string> {
    const userId = user.id ?? (await this.prisma.user.findUnique({ where: { clerkUserId: user.clerkUserId }, select: { id: true } }))?.id;
    if (!userId) throw new UnauthorizedException('Authenticated user not found');
    return userId;
  }
}
