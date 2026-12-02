/**
 * "Seu mes no Tickrify" (02/12/2026): recap do mes fechado anterior (UTC), so
 * da propria conta, compartilhavel no card do painel nos 7 primeiros dias do
 * mes. So leitura de colunas gravadas, nada do motor. Fechada e acerto seguem
 * a regra do "Seu espelho" (`isClosed`/`isWin` em trade-mirror.ts); taxa so com
 * MIRROR_MIN_SAMPLE fechadas. R da melhor operacao = R:R planejado do alvo
 * marcado (o mesmo do Diario). Nunca valor em dinheiro.
 *
 * Aviso uma vez por mes por pessoa (`UserNotice`, common/user-notice.ts): push
 * e Telegram aqui; e-mail so pelo ciclo de vida (lifecycle-email.ts), para quem
 * nao tem nenhum dos dois, com teto diario pela cota da Resend.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { normalizeSymbol } from '../../common/utils/analysis-normalizer';
import { captureServer } from '../../common/analytics/posthog';
import { claimNotice, ensureUserNoticeTable, recordNoticeChannels } from '../../common/user-notice';
import { sendToUser, type PushFetch, type PushMessage, type VapidConfig } from '../push/web-push';
import { callTelegram, type TelegramFetch } from '../telegram/telegram-alert';
import type { LifecycleCandidate } from '../mail/lifecycle-email';
import { analysisSymbolSql, MIRROR_MIN_SAMPLE, isClosed, isWin } from './trade-mirror';

const HOUR = 60 * 60 * 1000;

export const RECAP_RULES = {
  /** O card aparece (e o aviso sai) do dia 1 ao dia 7 do mes, em UTC. */
  showDays: 7,
  minClosedForRate: MIRROR_MIN_SAMPLE,
  /** Aviso so a partir das 13h UTC: manha nas Americas, tarde na Europa. */
  noticeFromHourUtc: 13,
  noticeBatch: 100,
  noticeTtlSeconds: 24 * 3600,
  /** E-mails do recap por 24h (a Resend gratis da 100/dia para TUDO). */
  emailsPer24h: 30,
  emailBatch: 15,
  maxRows: 5000,
} as const;

export const RECAP_NOTICE_KIND = 'monthly_recap';

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export interface RecapMonth {
  start: Date;
  end: Date;
  /** "2026-11" */
  key: string;
  /** "November" */
  name: string;
}

/** Mes fechado anterior a `now`, em UTC. */
export function recapMonth(now: Date): RecapMonth {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return {
    start,
    end,
    key: `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, '0')}`,
    name: MONTH_NAMES[start.getUTCMonth()],
  };
}

export const isRecapWindow = (now: Date) => now.getUTCDate() <= RECAP_RULES.showDays;

export interface RecapRow {
  userId: string;
  symbol: string | null;
  verdict: string | null;
  rrTp1: number | null;
  rrTp2: number | null;
}

export interface MonthlyRecap {
  month: string;
  analyses: number;
  setupsFollowed: number;
  closed: number;
  wins: number;
  /** null abaixo de `minClosedForRate` fechadas. */
  winRate: number | null;
  minClosedForRate: number;
  topSymbol: { symbol: string; analyses: number } | null;
  /** Melhor operacao no alvo, em R planejado; null sem nenhuma com R valido. */
  bestTrade: { symbol: string | null; r: number } | null;
}

const symbolOf = (raw: string | null) => {
  const symbol = raw ? normalizeSymbol(raw) : '';
  return symbol && symbol !== 'UNKNOWN' && symbol !== 'N/A' ? symbol : null;
};

/** null = nenhuma analise no mes (o card nao aparece). */
export function computeMonthlyRecap(userId: string, month: string, rows: readonly RecapRow[], setupsFollowed: number): MonthlyRecap | null {
  // Defesa extra: a consulta ja filtra pelo dono.
  const own = rows.filter((r) => r.userId === userId);
  if (own.length === 0) return null;

  const counts = new Map<string, number>();
  for (const row of own) {
    const symbol = symbolOf(row.symbol);
    if (symbol) counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];

  const closed = own.filter((r) => isClosed(r.verdict));
  const wins = closed.filter((r) => isWin(r.verdict));
  let bestTrade: MonthlyRecap['bestTrade'] = null;
  for (const row of wins) {
    const r = Number(row.verdict === 'tp2' ? row.rrTp2 : row.rrTp1);
    if (!Number.isFinite(r) || r <= 0) continue;
    if (!bestTrade || r > bestTrade.r) bestTrade = { symbol: symbolOf(row.symbol), r: Math.round(r * 100) / 100 };
  }

  return {
    month,
    analyses: own.length,
    setupsFollowed: Math.max(0, Math.floor(Number(setupsFollowed) || 0)),
    closed: closed.length,
    wins: wins.length,
    winRate: closed.length >= RECAP_RULES.minClosedForRate ? wins.length / closed.length : null,
    minClosedForRate: RECAP_RULES.minClosedForRate,
    topSymbol: top ? { symbol: top[0], analyses: top[1] } : null,
    bestTrade,
  };
}

/** Mesma leitura do R:R gravado que a /accuracy usa (numero no JSON, nunca texto). */
const rrSql = (field: 'riskRewardTp1' | 'riskRewardTp2') => {
  const key = Prisma.raw(`'${field}'`);
  return Prisma.sql`CASE
    WHEN jsonb_typeof(a."result"->'analysis'->${key}) = 'number' THEN (a."result"->'analysis'->>${key})::float8
    WHEN jsonb_typeof(a."result"->${key}) = 'number' THEN (a."result"->>${key})::float8
  END`;
};

/** Analises concluidas da pessoa no mes. */
export function recapRowsQuery(userId: string, month: RecapMonth): Prisma.Sql {
  return Prisma.sql`
    SELECT a."userId", ${analysisSymbolSql()} AS "symbol", a."userVerdict" AS "verdict",
           ${rrSql('riskRewardTp1')} AS "rrTp1", ${rrSql('riskRewardTp2')} AS "rrTp2"
      FROM "tickrify"."Analysis" a
     WHERE a."userId" = ${userId} AND a."status" = 'completed'
       AND a."createdAt" >= ${month.start} AND a."createdAt" < ${month.end}
     LIMIT ${RECAP_RULES.maxRows}
  `;
}

/** Setups que a pessoa comecou a seguir no mes. */
export function recapSetupsQuery(userId: string, month: RecapMonth): Prisma.Sql {
  return Prisma.sql`
    SELECT COUNT(*)::int AS "n" FROM "tickrify"."TrackedSetup"
     WHERE "userId" = ${userId} AND "createdAt" >= ${month.start} AND "createdAt" < ${month.end}
  `;
}

// ── Aviso ───────────────────────────────────────────────────────────────────

export function recapLink(appUrl: string, source: 'push' | 'telegram' | 'email'): string {
  const params = new URLSearchParams({ utm_source: source, utm_medium: 'notification', utm_campaign: 'monthly_recap' });
  return `${appUrl.replace(/\/+$/, '')}/dashboard?${params}`;
}

/** Texto do aviso: ingles, sem numero, sem prometer resultado. */
export function renderRecapNotice(appUrl: string, month: RecapMonth): PushMessage {
  return {
    title: `Your ${month.name} recap is ready`,
    body: 'What you analyzed, the setups you followed and the outcomes you marked, ready to share.',
    url: recapLink(appUrl, 'push'),
    tag: `recap-${month.key}`,
  };
}

/** Quem ve o recap: a rota passa pela trava do gratis; travado nao e avisado. */
export async function canSeeRecap(
  prisma: Pick<PrismaClient, 'subscription'>,
  userId: string,
  settledExhausted: (userId: string) => Promise<boolean>,
): Promise<boolean> {
  if (!(await settledExhausted(userId))) return true;
  return Boolean(await prisma.subscription.findFirst({ where: { userId, status: { in: ['active', 'trialing'] } }, select: { id: true } }));
}

export type RecapNoticeDeps = {
  prisma: Pick<PrismaClient, '$queryRaw' | '$executeRaw' | '$executeRawUnsafe'>;
  vapid: VapidConfig | null;
  telegramToken: string | null;
  canSee(userId: string): Promise<boolean>;
  appUrl: string;
  now?: () => Date;
  capture?: typeof captureServer;
  pushFetch?: PushFetch;
  telegramFetch?: TelegramFetch;
  log(level: 'log' | 'warn', message: string): void;
};

/** Uma volta do aviso por push e Telegram. Assinante primeiro. */
export async function runRecapNoticeSweep(deps: RecapNoticeDeps): Promise<{ due: number; sent: number }> {
  const now = deps.now ? deps.now() : new Date();
  if (!isRecapWindow(now) || now.getUTCHours() < RECAP_RULES.noticeFromHourUtc) return { due: 0, sent: 0 };
  if (!deps.vapid && !deps.telegramToken) return { due: 0, sent: 0 };
  await ensureUserNoticeTable(deps.prisma);
  const capture = deps.capture ?? captureServer;
  const month = recapMonth(now);
  const withPush = Boolean(deps.vapid);
  const withTelegram = Boolean(deps.telegramToken);
  const rows = await deps.prisma.$queryRaw<Array<{ userId: string; clerkUserId: string | null; chatId: string | null; hasPush: boolean }>>`
    SELECT u."id" AS "userId", u."clerkUserId", t."chatId",
           EXISTS (SELECT 1 FROM "tickrify"."UserPushSubscription" p WHERE p."userId" = u."id") AS "hasPush"
      FROM "tickrify"."User" u
      LEFT JOIN "tickrify"."UserTelegram" t ON t."userId" = u."id" AND t."chatId" IS NOT NULL
     WHERE EXISTS (
             SELECT 1 FROM "tickrify"."Analysis" a
              WHERE a."userId" = u."id" AND a."status" = 'completed'
                AND a."createdAt" >= ${month.start} AND a."createdAt" < ${month.end}
           )
       AND ((${withTelegram} AND t."chatId" IS NOT NULL)
            OR (${withPush} AND EXISTS (SELECT 1 FROM "tickrify"."UserPushSubscription" p WHERE p."userId" = u."id")))
       AND NOT EXISTS (
             SELECT 1 FROM "tickrify"."UserNotice" n
              WHERE n."userId" = u."id" AND n."kind" = ${RECAP_NOTICE_KIND} AND n."period" = ${month.key}
           )
     ORDER BY EXISTS (
             SELECT 1 FROM "tickrify"."Subscription" s WHERE s."userId" = u."id" AND s."status" IN ('active', 'trialing')
           ) DESC, u."id"
     LIMIT ${RECAP_RULES.noticeBatch}
  `;
  const message = renderRecapNotice(deps.appUrl, month);
  let sent = 0;
  for (const row of rows) {
    try {
      const visible = await deps.canSee(row.userId);
      if (!(await claimNotice(deps.prisma, row.userId, RECAP_NOTICE_KIND, month.key))) continue;
      const channels: string[] = [];
      if (visible && deps.vapid && row.hasPush) {
        const res = await sendToUser(deps.prisma, row.userId, message, deps.vapid, { ttlSeconds: RECAP_RULES.noticeTtlSeconds, fetchImpl: deps.pushFetch });
        if (res.sent > 0) channels.push('push');
      }
      if (visible && deps.telegramToken && row.chatId) {
        const res = await callTelegram(deps.telegramToken, 'sendMessage', {
          chat_id: row.chatId,
          text: `${message.title}.\n\n${message.body}`,
          reply_markup: { inline_keyboard: [[{ text: 'See your recap', url: recapLink(deps.appUrl, 'telegram') }]] },
        }, deps.telegramFetch);
        if (res.ok) channels.push('telegram');
        else if (res.status === 403) {
          await deps.prisma.$executeRaw`
            UPDATE "tickrify"."UserTelegram" SET "chatId" = NULL, "linkedAt" = NULL, "updatedAt" = NOW() WHERE "userId" = ${row.userId}
          `.catch(() => undefined);
        }
      }
      // Travado ou sem entrega: a linha fica com lista vazia e a pessoa nao entra de novo no mes.
      await recordNoticeChannels(deps.prisma, row.userId, RECAP_NOTICE_KIND, month.key, channels);
      if (channels.length > 0) {
        sent++;
        if (row.clerkUserId) {
          capture(row.clerkUserId, 'recap_notified', { month: month.key, channels }, { dedupeKey: `recap_notified:${row.userId}:${month.key}` });
        }
      }
      deps.log('log', `[recap] aviso user=${row.userId} month=${month.key} visible=${visible ? 1 : 0} channels=${channels.join(',') || 'none'}`);
    } catch (err) {
      deps.log('warn', `[recap] Falha best-effort user=${row.userId}: ${(err as Error)?.message ?? err}`);
    }
  }
  return { due: rows.length, sent };
}

/**
 * Candidatos ao e-mail do recap (ciclo de vida): teve analise no mes, nao tem
 * push nem Telegram (esses ja recebem o aviso por la), ainda nao recebeu o do
 * mes. Assinante primeiro, depois quem mais analisou. Respeita o teto de 24h.
 */
export async function loadRecapEmailCandidates(
  prisma: Pick<PrismaClient, '$queryRaw'>,
  canSee: (userId: string) => Promise<boolean>,
  now: Date,
): Promise<LifecycleCandidate[]> {
  if (!isRecapWindow(now) || now.getUTCHours() < RECAP_RULES.noticeFromHourUtc) return [];
  const month = recapMonth(now);
  const action = recapEmailAuditAction(month.key);
  const [{ n: recent }] = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS "n" FROM "tickrify"."AdminAudit"
     WHERE "action" LIKE ${'lifecycle:monthly_recap:%'} AND "createdAt" > ${new Date(now.getTime() - 24 * HOUR)}
  `;
  const room = Math.min(RECAP_RULES.emailBatch, RECAP_RULES.emailsPer24h - Number(recent ?? 0));
  if (room <= 0) return [];
  const rows = await prisma.$queryRaw<Array<{ userId: string; email: string; name: string | null; clerkUserId: string | null; analyses: number }>>`
    SELECT u."id" AS "userId", u."email", u."name", u."clerkUserId", COUNT(a."id")::int AS "analyses"
      FROM "tickrify"."User" u
      JOIN "tickrify"."Analysis" a ON a."userId" = u."id" AND a."status" = 'completed'
                                  AND a."createdAt" >= ${month.start} AND a."createdAt" < ${month.end}
     WHERE u."email" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "tickrify"."UserPushSubscription" p WHERE p."userId" = u."id")
       AND NOT EXISTS (SELECT 1 FROM "tickrify"."UserTelegram" t WHERE t."userId" = u."id" AND t."chatId" IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM "tickrify"."AdminAudit" x WHERE x."targetUserId" = u."id" AND x."action" = ${action})
     GROUP BY u."id"
     ORDER BY EXISTS (
             SELECT 1 FROM "tickrify"."Subscription" s WHERE s."userId" = u."id" AND s."status" IN ('active', 'trialing')
           ) DESC, COUNT(a."id") DESC, u."id"
     LIMIT ${room * 3}
  `;
  const out: LifecycleCandidate[] = [];
  for (const row of rows) {
    if (out.length >= room) break;
    if (!(await canSee(row.userId))) continue;
    out.push({
      userId: row.userId,
      email: row.email,
      name: row.name,
      clerkUserId: row.clerkUserId,
      auditAction: action,
      recap: { month: month.key, monthName: month.name, analyses: Number(row.analyses) },
    });
  }
  return out;
}

export const recapEmailAuditAction = (monthKey: string) => `lifecycle:${RECAP_NOTICE_KIND}:${monthKey}`;
