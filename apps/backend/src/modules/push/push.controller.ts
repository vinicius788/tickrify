import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PushService } from './push.service';
import { ANALYSIS_ID_PATTERN, AnalysisReadyDto, PushSubscribeDto, PushUnsubscribeDto } from './dto/push-subscription.dto';
import { publicUrl } from '../mail/lifecycle-email';

type AuthenticatedUser = { id?: string; clerkUserId: string };

/** Notificacao no celular. O id vem do token, nunca do corpo. */
@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  @Get('status')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  status(@CurrentUser() user: AuthenticatedUser) {
    return this.push.status(this.requireId(user));
  }

  @Post('subscribe')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  subscribe(@CurrentUser() user: AuthenticatedUser, @Body() body: PushSubscribeDto) {
    return this.push.subscribe({ id: this.requireId(user), clerkUserId: user.clerkUserId }, body);
  }

  @Delete('subscribe')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  unsubscribe(@CurrentUser() user: AuthenticatedUser, @Body() body: PushUnsubscribeDto) {
    return this.push.unsubscribe({ id: this.requireId(user), clerkUserId: user.clerkUserId }, body.endpoint);
  }

  @Post('test')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  test(@CurrentUser() user: AuthenticatedUser) {
    return this.push.test({ id: this.requireId(user), clerkUserId: user.clerkUserId }, publicUrl(process.env.FRONTEND_URL, 'https://tickrify.com'));
  }

  /** Analise em andamento e a pessoa saiu da aba: avisar no celular quando terminar. */
  @Post('analysis-ready')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  requestReady(@CurrentUser() user: AuthenticatedUser, @Body() body: AnalysisReadyDto) {
    return this.push.requestReady(this.requireId(user), body.analysisId);
  }

  @Delete('analysis-ready/:analysisId')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  cancelReady(@CurrentUser() user: AuthenticatedUser, @Param('analysisId') analysisId: string) {
    if (!ANALYSIS_ID_PATTERN.test(String(analysisId))) throw new BadRequestException('Invalid analysis id.');
    return this.push.cancelReady(this.requireId(user), analysisId);
  }

  private requireId(user: AuthenticatedUser): string {
    if (!user?.id) throw new NotFoundException('Account not found. Please sign in again.');
    return user.id;
  }
}
