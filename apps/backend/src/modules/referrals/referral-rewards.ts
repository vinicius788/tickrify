import Stripe from 'stripe';
import { captureServer } from '../../common/analytics/posthog';
import { isRepeatEmailAccount, isSamePerson, type TrialDb } from '../../common/trial';

/**
 * "Indique e ganhe" (02/12/2026, regra do dono). Todo usuario tem um codigo
 * proprio (`ReferralCode`) e o link tickrify.com/?ref=CODIGO. Indicado ganha
 * nada no checkout: o codigo de usuario NUNCA vira cupom e nunca disputa
 * desconto com afiliado ou promocao.
 *
 * O indicador ganha 1 mes quando as tres condicoes valem juntas:
 * (a) a SOMA do que o indicado pagou de fato (faturas pagas, sem reembolso nem
 *     disputa, sem imposto, em USD) chegou ao preco de lista do mensal;
 * (b) 14 dias desde o pagamento que completou a soma;
 * (c) analises em 5 dias UTC diferentes.
 * Reembolso ou disputa antes do credito cancela a indicacao de vez.
 *
 * Credito = saldo do cliente na Stripe (customer balance), na moeda do
 * cliente, no valor do mes dele (anual/12, semanal x4) limitado ao mensal de
 * lista na mesma moeda. Sem assinatura ativa, fica EARNED e entra quando ele
 * assinar. Teto de 12 por ano (UTC) por indicador.
 *
 * Tabelas por SQL no boot (ReferralsService) e na migracao
 * 20261202120000_user_referral, fora do schema.prisma. A varredura roda so no
 * worker embutido.
 */
export const REFERRAL_RULES = {
  holdDays: 14,
  minAnalysisDays: 5,
  maxRewardsPerYear: 12,
  sweepIntervalMs: 6 * 60 * 60 * 1000,
  /** GRANTING parado alem disto = instancia caiu no meio; a volta reconcilia pela Stripe. */
  grantingStaleMs: 30 * 60 * 1000,
} as const;

export type ReferralStatus = 'PENDING' | 'EARNED' | 'GRANTING' | 'GRANTED' | 'CAPPED' | 'CANCELLED';

const DAY_MS = 24 * 60 * 60 * 1000;

export const REFERRAL_BOOT_SQL = [
  `CREATE TABLE IF NOT EXISTS "tickrify"."ReferralCode" (
    "userId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReferralCode_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "ReferralCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "tickrify"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS "ReferralCode_code_key" ON "tickrify"."ReferralCode"("code")',
  `CREATE TABLE IF NOT EXISTS "tickrify"."UserReferral" (
    "id" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "referredId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "paidUsdCents" INTEGER NOT NULL DEFAULT 0,
    "firstPaidAt" TIMESTAMP(3),
    "qualifiedInvoiceId" TEXT,
    "qualifiedPaidAt" TIMESTAMP(3),
    "earnedAt" TIMESTAMP(3),
    "rewardAmount" INTEGER,
    "rewardCurrency" TEXT,
    "stripeBalanceTxnId" TEXT,
    "grantedAt" TIMESTAMP(3),
    "cancelledReason" TEXT,
    "checkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserReferral_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UserReferral_status_check" CHECK ("status" IN ('PENDING', 'EARNED', 'GRANTING', 'GRANTED', 'CAPPED', 'CANCELLED')),
    CONSTRAINT "UserReferral_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "tickrify"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "UserReferral_referredId_fkey" FOREIGN KEY ("referredId") REFERENCES "tickrify"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS "UserReferral_referredId_key" ON "tickrify"."UserReferral"("referredId")',
  'CREATE INDEX IF NOT EXISTS "UserReferral_referrerId_status_idx" ON "tickrify"."UserReferral"("referrerId", "status")',
  'CREATE INDEX IF NOT EXISTS "UserReferral_status_idx" ON "tickrify"."UserReferral"("status")',
];

// ── Regras puras ────────────────────────────────────────────────────────────

export type PaidInvoice = {
  id: string;
  paidAt: Date;
  /** Valor pago sem imposto, em centavos de USD; null = sem conversao. */
  usdCents: number | null;
  refunded: boolean;
  disputed: boolean;
};

export type ReferralEvaluation =
  | { kind: 'cancel'; reason: string }
  | {
      kind: 'wait' | 'earn';
      paidUsdCents: number;
      firstPaidAt: Date | null;
      qualifiedInvoiceId: string | null;
      qualifiedPaidAt: Date | null;
      missing: Array<'payment' | 'hold' | 'analyses'>;
    };

/** As tres condicoes. Nao olha teto nem assinatura do indicador (isso e na hora do credito). */
export function evaluateReferral(input: {
  invoices: PaidInvoice[];
  monthlyListUsdCents: number;
  analysisDays: number;
  now: Date;
}): ReferralEvaluation {
  const invoices = [...input.invoices].sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime() || a.id.localeCompare(b.id));
  const refunded = invoices.find((i) => i.refunded);
  if (refunded) return { kind: 'cancel', reason: 'refund' };
  if (invoices.some((i) => i.disputed)) return { kind: 'cancel', reason: 'dispute' };

  let sum = 0;
  let qualified: PaidInvoice | null = null;
  const counted = invoices.filter((i) => typeof i.usdCents === 'number' && i.usdCents > 0);
  for (const invoice of counted) {
    sum += invoice.usdCents as number;
    if (!qualified && input.monthlyListUsdCents > 0 && sum >= input.monthlyListUsdCents) qualified = invoice;
  }
  const missing: Array<'payment' | 'hold' | 'analyses'> = [];
  if (!qualified) missing.push('payment');
  else if (input.now.getTime() - qualified.paidAt.getTime() < REFERRAL_RULES.holdDays * DAY_MS) missing.push('hold');
  if (input.analysisDays < REFERRAL_RULES.minAnalysisDays) missing.push('analyses');
  return {
    kind: missing.length === 0 ? 'earn' : 'wait',
    paidUsdCents: sum,
    firstPaidAt: counted[0]?.paidAt ?? null,
    qualifiedInvoiceId: qualified?.id ?? null,
    qualifiedPaidAt: qualified?.paidAt ?? null,
    missing,
  };
}

export type ReferrerPlan = {
  /** Moeda da assinatura (minuscula). */
  currency: string;
  /** Preco de tabela por ciclo, NA moeda da assinatura, em centavos. */
  unitAmount: number;
  interval: 'day' | 'week' | 'month' | 'year';
  intervalCount: number;
  /** Desconto em vigor (ex.: FOUNDER15). */
  discount: { percentOff?: number | null; amountOff?: number | null; currency?: string | null } | null;
};

/** O que o indicador paga por mes hoje (mensal = fatura; anual/12; semanal x4), na moeda dele. */
export function monthlyEquivalent(plan: ReferrerPlan): number {
  let cycle = plan.unitAmount;
  const d = plan.discount;
  if (d?.percentOff && d.percentOff > 0) cycle = Math.floor((cycle * (100 - d.percentOff)) / 100);
  else if (d?.amountOff && d.amountOff > 0 && (!d.currency || d.currency === plan.currency)) cycle -= d.amountOff;
  cycle = Math.max(0, cycle);
  const count = Math.max(1, plan.intervalCount || 1);
  if (plan.interval === 'year') return Math.floor(cycle / (12 * count));
  if (plan.interval === 'week') return Math.floor((cycle * 4) / count);
  if (plan.interval === 'day') return Math.floor((cycle * 30) / count);
  return Math.floor(cycle / count);
}

/** Valor do credito: o menor entre o mes dele e o mensal de lista na mesma moeda. */
export function rewardAmount(plan: ReferrerPlan, monthlyListInCurrency: number): number {
  return Math.max(0, Math.min(monthlyEquivalent(plan), monthlyListInCurrency));
}

// ── Banco e Stripe ──────────────────────────────────────────────────────────

export type ReferralDb = TrialDb & {
  $executeRawUnsafe: (query: string, ...values: unknown[]) => Promise<number>;
};

export type ReferralRow = {
  id: string;
  referrerId: string;
  referredId: string;
  code: string;
  status: ReferralStatus;
  earnedAt: Date | null;
  updatedAt: Date;
};

/** O que a varredura precisa da Stripe (fino de proposito: os testes trocam isto). */
export type ReferralStripe = {
  paidInvoices(customerId: string): Promise<PaidInvoice[]>;
  monthlyListPrice(currency: string): Promise<number | null>;
  referrerPlan(subscriptionId: string): Promise<(ReferrerPlan & { customerId: string; customerCurrency: string }) | null>;
  findCredit(customerId: string, referralId: string): Promise<string | null>;
  createCredit(customerId: string, input: { amount: number; currency: string; referralId: string }): Promise<string>;
};

export type SweepDeps = {
  db: ReferralDb;
  stripe: ReferralStripe;
  now?: Date;
  log?: (level: 'log' | 'warn', message: string) => void;
  capture?: typeof captureServer;
};

/**
 * Por que esta indicacao nao vale (ou null). Checado no vinculo e de novo
 * antes do credito: afiliado aprovado (dos dois lados), conta repetida,
 * mesma pessoa (familia de e-mail) e mesma rede (IP do cadastro).
 */
export async function referralBlock(db: ReferralDb, referrerId: string, referredId: string): Promise<string | null> {
  if (referrerId === referredId) return 'self';
  const rows = await db.$queryRawUnsafe<Array<{ affiliate: boolean; affiliateReferral: boolean; denied: boolean; sameNetwork: boolean }>>(
    `SELECT EXISTS (SELECT 1 FROM "tickrify"."Affiliate" WHERE "userId" = $1 AND "status" = 'ACTIVE') AS "affiliate",
            EXISTS (SELECT 1 FROM "tickrify"."AffiliateReferral" WHERE "userId" = $2) AS "affiliateReferral",
            EXISTS (SELECT 1 FROM "tickrify"."UserTrial" WHERE "userId" = $2
                     AND "denyReason" IN ('repeat_email', 'repeat_network', 'disposable_email')) AS "denied",
            EXISTS (SELECT 1 FROM "tickrify"."UserTrial" a JOIN "tickrify"."UserTrial" b ON a."ipHash" = b."ipHash"
                     WHERE a."userId" = $1 AND b."userId" = $2 AND a."ipHash" IS NOT NULL) AS "sameNetwork"`,
    referrerId,
    referredId,
  );
  const r = rows?.[0];
  if (r?.affiliate) return 'affiliate';
  if (r?.affiliateReferral) return 'affiliate_referral';
  if (r?.denied) return 'repeat_account';
  if (r?.sameNetwork) return 'same_network';
  if (await isSamePerson(db, referrerId, referredId)) return 'same_person';
  if (await isRepeatEmailAccount(db, referredId)) return 'repeat_account';
  return null;
}

async function analysisDays(db: ReferralDb, userId: string): Promise<number> {
  const rows = await db.$queryRawUnsafe<Array<{ n: number | bigint }>>(
    `SELECT COUNT(DISTINCT date_trunc('day', "createdAt"))::int AS n
       FROM "tickrify"."Analysis" WHERE "userId" = $1 AND "status" <> 'failed'`,
    userId,
  );
  return Number(rows?.[0]?.n ?? 0);
}

async function clerkId(db: ReferralDb, userId: string): Promise<string | null> {
  const rows = await db.$queryRawUnsafe<Array<{ clerkUserId: string | null }>>(
    'SELECT "clerkUserId" FROM "tickrify"."User" WHERE "id" = $1',
    userId,
  );
  return rows?.[0]?.clerkUserId ?? null;
}

async function cancel(db: ReferralDb, id: string, reason: string): Promise<void> {
  await db.$executeRawUnsafe(
    `UPDATE "tickrify"."UserReferral" SET "status" = 'CANCELLED', "cancelledReason" = $2, "updatedAt" = NOW()
      WHERE "id" = $1 AND "status" IN ('PENDING', 'EARNED')`,
    id,
    reason,
  );
}

/** Recompensas que contam no teto do ano UTC de `at` (ganhas, guardadas ou creditadas). */
async function rewardsThisYear(db: ReferralDb, referrerId: string, at: Date): Promise<number> {
  const rows = await db.$queryRawUnsafe<Array<{ n: number | bigint }>>(
    `SELECT COUNT(*)::int AS n FROM "tickrify"."UserReferral"
      WHERE "referrerId" = $1 AND "status" IN ('EARNED', 'GRANTING', 'GRANTED')
        AND date_part('year', "earnedAt") = $2`,
    referrerId,
    at.getUTCFullYear(),
  );
  return Number(rows?.[0]?.n ?? 0);
}

/**
 * Uma volta: (1) confere as PENDING na Stripe e no banco; (2) credita as
 * EARNED de quem tem assinatura ativa. Nunca lanca por indicacao: erro de uma
 * fica no log e a proxima volta tenta de novo.
 */
export async function runReferralSweep(deps: SweepDeps): Promise<{ checked: number; earned: number; granted: number; cancelled: number; capped: number }> {
  const now = deps.now ?? new Date();
  const log = deps.log ?? (() => undefined);
  const capture = deps.capture ?? captureServer;
  const out = { checked: 0, earned: 0, granted: 0, cancelled: 0, capped: 0 };

  const monthlyUsd = await deps.stripe.monthlyListPrice('usd');
  if (!monthlyUsd) {
    log('warn', '[referral] Preco mensal em USD indisponivel; volta pulada.');
    return out;
  }

  const pending = await deps.db.$queryRawUnsafe<Array<ReferralRow & { stripeCustomerId: string | null }>>(
    `SELECT r."id", r."referrerId", r."referredId", r."code", r."status", r."earnedAt", r."updatedAt", u."stripeCustomerId"
       FROM "tickrify"."UserReferral" r JOIN "tickrify"."User" u ON u."id" = r."referredId"
      WHERE r."status" = 'PENDING' ORDER BY r."createdAt" ASC LIMIT 200`,
  );
  for (const row of pending) {
    out.checked++;
    try {
      const block = await referralBlock(deps.db, row.referrerId, row.referredId);
      if (block) {
        await cancel(deps.db, row.id, block);
        out.cancelled++;
        log('log', `[referral] ${row.id} cancelada: ${block}.`);
        continue;
      }
      if (!row.stripeCustomerId) continue;
      const evaluation = evaluateReferral({
        invoices: await deps.stripe.paidInvoices(row.stripeCustomerId),
        monthlyListUsdCents: monthlyUsd,
        analysisDays: await analysisDays(deps.db, row.referredId),
        now,
      });
      if (evaluation.kind === 'cancel') {
        await cancel(deps.db, row.id, evaluation.reason);
        out.cancelled++;
        log('log', `[referral] ${row.id} cancelada: ${evaluation.reason}.`);
        continue;
      }
      await deps.db.$executeRawUnsafe(
        `UPDATE "tickrify"."UserReferral" SET "paidUsdCents" = $2, "firstPaidAt" = $3, "qualifiedInvoiceId" = $4,
                "qualifiedPaidAt" = $5, "checkedAt" = $6, "updatedAt" = NOW() WHERE "id" = $1 AND "status" = 'PENDING'`,
        row.id,
        evaluation.paidUsdCents,
        evaluation.firstPaidAt,
        evaluation.qualifiedInvoiceId,
        evaluation.qualifiedPaidAt,
        now,
      );
      if (evaluation.kind !== 'earn') continue;
      const capped = (await rewardsThisYear(deps.db, row.referrerId, now)) >= REFERRAL_RULES.maxRewardsPerYear;
      const changed = await deps.db.$executeRawUnsafe(
        `UPDATE "tickrify"."UserReferral" SET "status" = $2, "earnedAt" = $3, "updatedAt" = NOW()
          WHERE "id" = $1 AND "status" = 'PENDING'`,
        row.id,
        capped ? 'CAPPED' : 'EARNED',
        now,
      );
      if (changed === 0) continue;
      if (capped) {
        out.capped++;
        log('log', `[referral] ${row.id} chegou ao teto de ${REFERRAL_RULES.maxRewardsPerYear} no ano; sem credito.`);
        continue;
      }
      out.earned++;
      log('log', `[referral] ${row.id} ganhou 1 mes para ${row.referrerId} (fatura ${evaluation.qualifiedInvoiceId}).`);
    } catch (error) {
      log('warn', `[referral] Conferencia de ${row.id} falhou: ${error instanceof Error ? error.message : error}`);
    }
  }

  const earned = await deps.db.$queryRawUnsafe<ReferralRow[]>(
    `SELECT "id", "referrerId", "referredId", "code", "status", "earnedAt", "updatedAt" FROM "tickrify"."UserReferral"
      WHERE "status" = 'EARNED' OR ("status" = 'GRANTING' AND "updatedAt" < $1)
      ORDER BY "earnedAt" ASC LIMIT 200`,
    new Date(now.getTime() - REFERRAL_RULES.grantingStaleMs),
  );
  for (const row of earned) {
    try {
      const result = await grantReward(deps, row, now);
      if (result === 'granted') out.granted++;
      else if (result === 'cancelled') out.cancelled++;
      else if (result === 'held') {
        const clerk = await clerkId(deps.db, row.referrerId);
        if (clerk) capture(clerk, 'referral_reward_pending', { referralId: row.id, reason: 'no_active_subscription' }, { dedupeKey: `referral_reward_pending:${row.id}` });
      }
    } catch (error) {
      log('warn', `[referral] Credito de ${row.id} falhou: ${error instanceof Error ? error.message : error}`);
    }
  }
  return out;
}

/**
 * Credito de UMA recompensa. Trava a linha (EARNED -> GRANTING) antes de ir a
 * Stripe; procura o credito ja feito (metadata.referralId) antes de criar; a
 * chave de idempotencia cobre a repeticao em 24h. Falha devolve a EARNED.
 */
export async function grantReward(deps: SweepDeps, row: ReferralRow, now = new Date()): Promise<'granted' | 'held' | 'cancelled'> {
  const log = deps.log ?? (() => undefined);
  const capture = deps.capture ?? captureServer;
  const block = await referralBlock(deps.db, row.referrerId, row.referredId);
  if (block) {
    if (row.status === 'GRANTING') await release(deps.db, row.id);
    await cancel(deps.db, row.id, block);
    log('log', `[referral] ${row.id} cancelada antes do credito: ${block}.`);
    return 'cancelled';
  }

  const subs = await deps.db.$queryRawUnsafe<Array<{ stripeId: string }>>(
    `SELECT "stripeId" FROM "tickrify"."Subscription"
      WHERE "userId" = $1 AND "status" IN ('active', 'trialing') AND "stripeId" LIKE 'sub\\_%'
      ORDER BY "updatedAt" DESC LIMIT 1`,
    row.referrerId,
  );
  const subscriptionId = subs?.[0]?.stripeId;
  if (!subscriptionId) {
    if (row.status === 'GRANTING') await release(deps.db, row.id);
    return 'held';
  }
  const plan = await deps.stripe.referrerPlan(subscriptionId);
  if (!plan) {
    if (row.status === 'GRANTING') await release(deps.db, row.id);
    return 'held';
  }
  // Customer balance e por moeda: credito na moeda do cliente (sem moeda, USD).
  const currency = (plan.customerCurrency || plan.currency || 'usd').toLowerCase();
  const list = await deps.stripe.monthlyListPrice(currency);
  if (!list || currency !== plan.currency) {
    log('warn', `[referral] ${row.id}: sem preco mensal em ${currency.toUpperCase()} para o credito; fica guardado.`);
    if (row.status === 'GRANTING') await release(deps.db, row.id);
    return 'held';
  }
  const amount = rewardAmount(plan, list);
  if (amount <= 0) {
    if (row.status === 'GRANTING') await release(deps.db, row.id);
    return 'held';
  }

  if (row.status === 'EARNED') {
    const locked = await deps.db.$executeRawUnsafe(
      `UPDATE "tickrify"."UserReferral" SET "status" = 'GRANTING', "updatedAt" = NOW() WHERE "id" = $1 AND "status" = 'EARNED'`,
      row.id,
    );
    if (locked === 0) return 'held';
  }

  let txnId: string;
  try {
    txnId =
      (await deps.stripe.findCredit(plan.customerId, row.id)) ??
      (await deps.stripe.createCredit(plan.customerId, { amount, currency, referralId: row.id }));
  } catch (error) {
    await release(deps.db, row.id);
    throw error;
  }
  await deps.db.$executeRawUnsafe(
    `UPDATE "tickrify"."UserReferral" SET "status" = 'GRANTED', "rewardAmount" = $2, "rewardCurrency" = $3,
            "stripeBalanceTxnId" = $4, "grantedAt" = $5, "updatedAt" = NOW()
      WHERE "id" = $1 AND "status" = 'GRANTING'`,
    row.id,
    amount,
    currency,
    txnId,
    now,
  );
  log('log', `[referral] ${row.id}: credito de ${amount} ${currency.toUpperCase()} para ${row.referrerId} (${txnId}).`);
  const clerk = await clerkId(deps.db, row.referrerId);
  if (clerk) {
    capture(clerk, 'referral_reward_granted', { referralId: row.id, amount: amount / 100, currency: currency.toUpperCase() }, { dedupeKey: `referral_reward_granted:${row.id}` });
  }
  return 'granted';
}

async function release(db: ReferralDb, id: string): Promise<void> {
  await db.$executeRawUnsafe(
    `UPDATE "tickrify"."UserReferral" SET "status" = 'EARNED', "updatedAt" = NOW() WHERE "id" = $1 AND "status" = 'GRANTING'`,
    id,
  );
}

// ── Stripe de verdade ───────────────────────────────────────────────────────

function refId(ref: string | { id: string } | null | undefined): string | null {
  if (!ref) return null;
  return typeof ref === 'string' ? ref : ref.id ?? null;
}

/**
 * Adaptador real. Tudo RELIDO na Stripe: faturas pagas com a cobranca
 * (reembolso e disputa), precos com `currency_options`, assinatura com o
 * desconto e o cliente com a moeda.
 */
export function stripeReferralClient(stripe: Stripe, monthlyPriceId: string): ReferralStripe {
  const prices = new Map<string, Stripe.Price>();
  const price = async (id: string) => {
    const hit = prices.get(id);
    if (hit) return hit;
    const fresh = await stripe.prices.retrieve(id, { expand: ['currency_options'] });
    prices.set(id, fresh);
    return fresh;
  };
  const amountIn = (p: Stripe.Price, currency: string): number | null => {
    if (p.currency === currency) return typeof p.unit_amount === 'number' ? p.unit_amount : null;
    const local = p.currency_options?.[currency]?.unit_amount;
    return typeof local === 'number' ? local : null;
  };

  return {
    async paidInvoices(customerId) {
      const out: PaidInvoice[] = [];
      for await (const invoice of stripe.invoices.list({ customer: customerId, status: 'paid', limit: 100, expand: ['data.charge'] })) {
        if (!(invoice.amount_paid > 0)) continue;
        const charge = invoice.charge && typeof invoice.charge !== 'string' ? invoice.charge : null;
        const net = Math.max(0, invoice.amount_paid - (invoice.tax ?? 0));
        let usdCents: number | null = invoice.currency === 'usd' ? net : null;
        if (usdCents === null) {
          const priceId = invoice.lines?.data?.[0]?.price?.id;
          if (priceId) {
            const p = await price(priceId);
            const local = amountIn(p, invoice.currency);
            const usd = amountIn(p, 'usd');
            if (local && usd) usdCents = Math.floor((usd * net) / local);
          }
        }
        out.push({
          id: invoice.id,
          paidAt: new Date((invoice.status_transitions?.paid_at ?? invoice.created) * 1000),
          usdCents,
          refunded: Boolean(charge && (charge.refunded || (charge.amount_refunded ?? 0) > 0)),
          disputed: Boolean(charge?.disputed),
        });
      }
      return out;
    },
    async monthlyListPrice(currency) {
      if (!monthlyPriceId) return null;
      return amountIn(await price(monthlyPriceId), currency.toLowerCase());
    },
    async referrerPlan(subscriptionId) {
      const sub = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['customer'] });
      if (!['active', 'trialing'].includes(sub.status)) return null;
      const item = sub.items.data[0];
      if (!item?.price?.id || !item.price.recurring) return null;
      const unitAmount = amountIn(await price(item.price.id), sub.currency);
      if (unitAmount === null) return null;
      const coupon = sub.discount?.coupon ?? null;
      const customer = typeof sub.customer === 'string' ? await stripe.customers.retrieve(sub.customer) : sub.customer;
      if (!customer || ('deleted' in customer && customer.deleted)) return null;
      return {
        currency: sub.currency,
        unitAmount,
        interval: item.price.recurring.interval,
        intervalCount: item.price.recurring.interval_count,
        discount: coupon ? { percentOff: coupon.percent_off, amountOff: coupon.amount_off, currency: coupon.currency } : null,
        customerId: refId(sub.customer) as string,
        customerCurrency: (customer as Stripe.Customer).currency ?? 'usd',
      };
    },
    async findCredit(customerId, referralId) {
      for await (const txn of stripe.customers.listBalanceTransactions(customerId, { limit: 100 })) {
        if (txn.metadata?.referralId === referralId) return txn.id;
      }
      return null;
    },
    async createCredit(customerId, input) {
      const txn = await stripe.customers.createBalanceTransaction(
        customerId,
        {
          amount: -input.amount,
          currency: input.currency,
          description: 'Tickrify referral reward: 1 free month',
          metadata: { referralId: input.referralId, kind: 'referral_reward' },
        },
        { idempotencyKey: `referral-reward:${input.referralId}` },
      );
      return txn.id;
    },
  };
}
