import { BadRequestException, Injectable, Logger, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { captureServer } from '../../common/analytics/posthog';
import {
  PUSH_BOOT_SQL,
  PUSH_RULES,
  isAllowedPushEndpoint,
  isValidSubscriptionKeys,
  sendToUser,
  subscriptionId,
  vapidConfig,
  type PushFetch,
  type VapidConfig,
} from './web-push';

export type PushStatus = { available: boolean; publicKey: string | null; devices: number };
type User = { id: string; clerkUserId: string };

/**
 * Inscricoes de notificacao no celular (30/11/2026). Um aparelho = uma
 * inscricao; o mesmo aparelho em outra conta passa para a conta nova.
 */
@Injectable()
export class PushService implements OnModuleInit {
  private readonly logger = new Logger(PushService.name);
  private ready = false;
  private readonly vapid: VapidConfig | null = vapidConfig();
  fetchImpl: PushFetch | undefined;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    try {
      for (const sql of PUSH_BOOT_SQL) await this.prisma.$executeRawUnsafe(sql);
      this.ready = true;
    } catch (error) {
      this.logger.warn(`[push] Tabelas indisponiveis: ${error instanceof Error ? error.message : error}`);
      return;
    }
    const configured = !!(process.env.VAPID_PUBLIC_KEY || process.env.VAPID_PRIVATE_KEY);
    this.logger.log(`[push] Tabelas prontas. VAPID: ${this.vapid ? 'ok' : configured ? 'chaves invalidas (desligado)' : 'sem chaves (desligado)'}.`);
  }

  private get available(): boolean {
    return this.ready && !!this.vapid;
  }

  private assertAvailable(): VapidConfig {
    if (!this.available || !this.vapid) {
      throw new ServiceUnavailableException({ code: 'push_unavailable', message: 'Notifications are not available right now.' });
    }
    return this.vapid;
  }

  async status(userId: string): Promise<PushStatus> {
    if (!this.available || !this.vapid) return { available: false, publicKey: null, devices: 0 };
    const [row] = await this.prisma.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS "n" FROM "tickrify"."UserPushSubscription" WHERE "userId" = ${userId}
    `;
    return { available: true, publicKey: this.vapid.publicKey, devices: Number(row?.n ?? 0) };
  }

  async subscribe(user: User, input: { endpoint: string; keys: { p256dh: string; auth: string } }): Promise<PushStatus> {
    this.assertAvailable();
    if (!isAllowedPushEndpoint(input.endpoint) || !isValidSubscriptionKeys(input.keys?.p256dh, input.keys?.auth)) {
      throw new BadRequestException({ code: 'push_invalid_subscription', message: 'This browser subscription is not supported.' });
    }
    const id = subscriptionId(input.endpoint);
    const inserted = await this.prisma.$queryRaw<Array<{ fresh: boolean }>>`
      INSERT INTO "tickrify"."UserPushSubscription" ("id", "userId", "endpoint", "p256dh", "auth")
      VALUES (${id}, ${user.id}, ${input.endpoint}, ${input.keys.p256dh}, ${input.keys.auth})
      ON CONFLICT ("endpoint") DO UPDATE SET "userId" = ${user.id}, "p256dh" = ${input.keys.p256dh}, "auth" = ${input.keys.auth}, "updatedAt" = NOW()
      RETURNING (xmax = 0) AS "fresh"
    `;
    // Teto de aparelhos: o mais antigo sai.
    await this.prisma.$executeRaw`
      DELETE FROM "tickrify"."UserPushSubscription" WHERE "userId" = ${user.id} AND "id" NOT IN (
        SELECT "id" FROM "tickrify"."UserPushSubscription" WHERE "userId" = ${user.id}
        ORDER BY "updatedAt" DESC LIMIT ${PUSH_RULES.maxSubscriptionsPerUser}
      )
    `;
    if (inserted[0]?.fresh) captureServer(user.clerkUserId, 'push_subscribed', {});
    return this.status(user.id);
  }

  async unsubscribe(user: User, endpoint: string): Promise<PushStatus> {
    if (this.ready) {
      const removed = await this.prisma.$executeRaw`
        DELETE FROM "tickrify"."UserPushSubscription" WHERE "userId" = ${user.id} AND "endpoint" = ${endpoint}
      `;
      if (Number(removed) > 0) captureServer(user.clerkUserId, 'push_unsubscribed', {});
    }
    return this.status(user.id);
  }

  /** Notificacao de teste para todos os aparelhos da pessoa. */
  async test(user: User, appUrl: string): Promise<{ sent: number; total: number }> {
    const vapid = this.assertAvailable();
    const res = await sendToUser(
      this.prisma,
      user.id,
      {
        title: 'Notifications are on',
        body: 'You will get a notification here when price reaches a level you are watching.',
        url: `${appUrl.replace(/\/+$/, '')}/dashboard/settings`,
        tag: 'push-test',
      },
      vapid,
      { ttlSeconds: PUSH_RULES.testTtlSeconds, fetchImpl: this.fetchImpl },
    );
    this.logger.log(`[push] teste user=${user.id} sent=${res.sent}/${res.total} status=${res.statuses.join(',') || '-'}`);
    captureServer(user.clerkUserId, 'push_test_sent', { sent: res.sent, total: res.total });
    return { sent: res.sent, total: res.total };
  }
}
