import { Controller, Get, NotFoundException, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ReferralsService } from './referrals.service';

type AuthenticatedUser = { id?: string; clerkUserId: string };

/** "Indique e ganhe": codigo, link e placar do proprio usuario. O vinculo entra por /affiliates/track e /claim. */
@Controller('referrals')
export class ReferralsController {
  constructor(private readonly referrals: ReferralsService) {}

  @Get('me')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async me(@CurrentUser() user: AuthenticatedUser) {
    if (!user?.id) throw new NotFoundException({ code: 'auth_account_missing', message: 'Account not found. Please sign in again.' });
    return this.referrals.getDashboard(user.id);
  }
}
