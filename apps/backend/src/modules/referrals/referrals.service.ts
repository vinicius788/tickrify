import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createHash, randomBytes, randomInt } from 'crypto';
import { PrismaService } from '../database/prisma.service';
import { captureServer } from '../../common/analytics/posthog';
import { REFERRAL_BOOT_SQL, REFERRAL_RULES, referralBlock } from './referral-rewards';

/** Sem 0/O, 1/I/L: o codigo e lido em print e digitado. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

export function generateReferralCode(): string {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return out;
}

/** Id de "clique" do link de usuario: so para o navegador guardar o vinculo (o servidor nao grava clique). */
export function userReferralClickId(code: string): string {
  return `u${createHash('sha256').update(`tickrify-user-ref|${code}`).digest('hex').slice(0, 24)}`;
}

export type ReferralClaim = { attributed: boolean; reason?: string };

@Injectable()
export class ReferralsService implements OnModuleInit {
  private readonly logger = new Logger(ReferralsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    try {
      for (const sql of REFERRAL_BOOT_SQL) await this.prisma.$executeRawUnsafe(sql);
      this.logger.log('[referral] Tabelas prontas.');
    } catch (error) {
      this.logger.error('[referral] Nao consegui garantir as tabelas de indicacao.', error);
    }
  }

  /** Dono do codigo de usuario, ou null. Afiliado aprovado nao usa codigo de usuario. */
  async referrerFor(code: string): Promise<string | null> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ userId: string }>>(
      `SELECT c."userId" FROM "tickrify"."ReferralCode" c
        WHERE c."code" = $1
          AND NOT EXISTS (SELECT 1 FROM "tickrify"."Affiliate" a WHERE a."userId" = c."userId" AND a."status" = 'ACTIVE')`,
      code,
    );
    return rows?.[0]?.userId ?? null;
  }

  async isUserCode(code: string): Promise<boolean> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ found: boolean }>>(
      'SELECT EXISTS (SELECT 1 FROM "tickrify"."ReferralCode" WHERE "code" = $1) AS "found"',
      code,
    );
    return rows?.[0]?.found === true;
  }

  /** Codigo do usuario; cria na primeira vez. Nunca repete codigo de afiliado. */
  async ensureCode(userId: string): Promise<string> {
    const existing = await this.prisma.$queryRawUnsafe<Array<{ code: string }>>(
      'SELECT "code" FROM "tickrify"."ReferralCode" WHERE "userId" = $1',
      userId,
    );
    if (existing?.[0]?.code) return existing[0].code;
    for (let attempt = 0; attempt < 6; attempt++) {
      const code = generateReferralCode();
      const clash = await this.prisma.affiliate.findFirst({
        where: { OR: [{ referralCode: code }, { couponCode: code }] },
        select: { id: true },
      });
      if (clash) continue;
      try {
        await this.prisma.$executeRawUnsafe(
          'INSERT INTO "tickrify"."ReferralCode" ("userId", "code") VALUES ($1, $2) ON CONFLICT ("userId") DO NOTHING',
          userId,
          code,
        );
      } catch {
        continue; // codigo repetido (indice unico): sorteia outro
      }
      const saved = await this.prisma.$queryRawUnsafe<Array<{ code: string }>>(
        'SELECT "code" FROM "tickrify"."ReferralCode" WHERE "userId" = $1',
        userId,
      );
      if (saved?.[0]?.code) return saved[0].code;
    }
    throw new Error(`[referral] Nao consegui gerar codigo para ${userId}.`);
  }

  /**
   * Vincula a conta ao dono do codigo. Primeiro vinculo vence; quem ja pagou,
   * quem veio de afiliado, conta repetida e mesma pessoa ou rede ficam fora.
   * Nunca mexe em desconto: o checkout segue sem cupom.
   */
  async claim(userId: string, code: string): Promise<ReferralClaim> {
    const referrerId = await this.referrerFor(code);
    if (!referrerId) return { attributed: false, reason: 'invalid_code' };

    const existing = await this.prisma.$queryRawUnsafe<Array<{ referrerId: string }>>(
      'SELECT "referrerId" FROM "tickrify"."UserReferral" WHERE "referredId" = $1',
      userId,
    );
    if (existing?.[0]) {
      return existing[0].referrerId === referrerId ? { attributed: true } : { attributed: false, reason: 'already_referred' };
    }
    const block = await referralBlock(this.prisma, referrerId, userId);
    if (block) {
      this.logger.log(`[referral] Vinculo recusado para ${userId}: ${block}.`);
      return { attributed: false, reason: block };
    }
    const paid = await this.prisma.subscription.findFirst({
      where: { userId, stripeId: { startsWith: 'sub_' } },
      select: { id: true },
    });
    if (paid) return { attributed: false, reason: 'existing_customer' };

    const inserted = await this.prisma.$executeRawUnsafe(
      `INSERT INTO "tickrify"."UserReferral" ("id", "referrerId", "referredId", "code")
       VALUES ($1, $2, $3, $4) ON CONFLICT ("referredId") DO NOTHING`,
      `ur${randomBytes(12).toString('hex')}`,
      referrerId,
      userId,
      code,
    );
    if (inserted === 0) return this.claim(userId, code);
    this.logger.log(`[referral] Usuario ${userId} indicado por ${referrerId} (${code}).`);
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { clerkUserId: true } });
    if (user?.clerkUserId) {
      captureServer(
        user.clerkUserId,
        'referral_signup_attributed',
        { code, $set_once: { referral_code: code } },
        { dedupeKey: `referral_signup_attributed:${userId}` },
      );
    }
    return { attributed: true };
  }

  /** Painel "Indique e ganhe". Afiliado aprovado ve so o aviso (o link dele e o de afiliado). */
  async getDashboard(userId: string) {
    const affiliate = await this.prisma.affiliate.findUnique({ where: { userId }, select: { status: true } });
    const rules = {
      holdDays: REFERRAL_RULES.holdDays,
      minAnalysisDays: REFERRAL_RULES.minAnalysisDays,
      maxRewardsPerYear: REFERRAL_RULES.maxRewardsPerYear,
    };
    if (affiliate?.status === 'ACTIVE') return { affiliate: true, code: null, stats: null, rules };
    const code = await this.ensureCode(userId);
    const rows = await this.prisma.$queryRawUnsafe<Array<{ subscribed: number; waiting: number; earned: number; held: number }>>(
      `SELECT COUNT(*) FILTER (WHERE "firstPaidAt" IS NOT NULL AND "status" <> 'CANCELLED')::int AS "subscribed",
              COUNT(*) FILTER (WHERE "firstPaidAt" IS NOT NULL AND "status" = 'PENDING')::int AS "waiting",
              COUNT(*) FILTER (WHERE "status" IN ('EARNED', 'GRANTING', 'GRANTED'))::int AS "earned",
              COUNT(*) FILTER (WHERE "status" = 'EARNED')::int AS "held"
         FROM "tickrify"."UserReferral" WHERE "referrerId" = $1`,
      userId,
    );
    const r = rows?.[0];
    return {
      affiliate: false,
      code,
      stats: {
        subscribed: Number(r?.subscribed ?? 0),
        waiting: Number(r?.waiting ?? 0),
        monthsEarned: Number(r?.earned ?? 0),
        monthsHeld: Number(r?.held ?? 0),
      },
      rules,
    };
  }
}
