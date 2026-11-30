import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PushService } from './push.service';
import { PushSubscribeDto, PushUnsubscribeDto } from './dto/push-subscription.dto';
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

  private requireId(user: AuthenticatedUser): string {
    if (!user?.id) throw new NotFoundException('Account not found. Please sign in again.');
    return user.id;
  }
}
