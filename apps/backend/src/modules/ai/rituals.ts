/**
 * Rituais de retorno (02/12/2026), so leitura de dados gravados, nada do motor
 * e nenhuma IA:
 *   - Resumo semanal (`weekly_digest`): domingo a partir das 19h no fuso da
 *     pessoa (sem fuso: 21h UTC). Analises dos ultimos 7 dias, resultados
 *     marcados nelas, o destaque do "Seu espelho" e os Watches ainda abertos.
 *     Push e Telegram aqui; e-mail pelo ciclo de vida (lifecycle-email.ts), so
 *     para quem nao tem nenhum dos dois, dentro da cota da Resend. Semana sem
 *     analise nao manda nada (e, por isso, todo e-mail vai para quem usou nos
 *     ultimos 14 dias).
 *   - Niveis do dia (`premarket_levels`): uma mensagem por pessoa por dia com
 *     os niveis do My assets (watch-assets.ts), na abertura do mercado do
 *     ativo: cripto 08h no fuso da pessoa, forex e metal 08h de Londres (dia
 *     util). So push e Telegram. Velas pela reserva do monitor no Twelve Data;
 *     fonte recusou = as gravadas; sem velas = o ativo fica fora.
 * A pessoa liga e desliga cada um em Configuracoes (colunas do User, NULL =
 * ligado). Dedupe por pessoa, tipo e periodo em `UserNotice`.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { captureServer } from '../../common/analytics/posthog';
import { claimNotice, ensureUserNoticeTable, recordNoticeChannels } from '../../common/user-notice';
import { localDate, localHour, validTimezone } from '../../common/trial';
import { sendToUser, type PushFetch, type PushMessage, type VapidConfig } from '../push/web-push';
import { callTelegram, type TelegramFetch } from '../telegram/telegram-alert';
import { formatLevel } from '../mail/setup-alert-email';
import type { LifecycleCandidate } from '../mail/lifecycle-email';
import { candleMarketOf, recentCandles } from '../market/candle-store';
import { computeTradeMirror, isClosed, isWin, mirrorRowsQuery, type MirrorHabit, type MirrorRow, type TradeMirror } from './trade-mirror';
import { WATCH_ASSET_RULES, dayLevels, type DayLevels } from './watch-assets';
import { loadWatchContexts, watchSummaryOf } from './watch-pending';
import { WATCHING_RULES } from './setup-alerts.service';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export const RITUAL_RULES = {
  digestLocalHour: 19,
  /** Sem fuso gravado: domingo 21h UTC. */
  digestUtcHour: 21,
  digestLookbackMs: 7 * DAY,
  premarketLocalHour: 8,
  /** Abertura + 3h: depois disso o dia ja andou e a mensagem nao sai. */
  premarketWindowHours: 3,
  /** Velas gravadas mais velhas que isto nao viram nivel do dia (sexta -> segunda cabe). */
  premarketMaxCandleAgeMs: 4 * DAY,
  batch: 300,
  pushTtlSeconds: 12 * 3600,
  /** E-mails do resumo por 24h e por volta. */
  digestEmailsPer24h: 25,
  digestEmailBatch: 10,
  /** Resend gratis = 100/dia para TUDO; 20 ficam para boas-vindas, pagamento e avisos. */
  resendDaily: 100,
  resendReserve: 20,
} as const;

export const WEEKLY_DIGEST_KIND = 'weekly_digest';
export const PREMARKET_KIND = 'premarket_levels';
export type RitualKind = typeof WEEKLY_DIGEST_KIND | typeof PREMARKET_KIND;

export const RITUAL_LANGS = ['en', 'pt', 'es', 'fr', 'de', 'ja'] as const;
export type RitualLang = (typeof RITUAL_LANGS)[number];
export const ritualLang = (value: unknown): RitualLang => (RITUAL_LANGS.includes(value as RitualLang) ? (value as RitualLang) : 'en');

// ── Horario ─────────────────────────────────────────────────────────────────

export function localWeekday(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short' }).format(date);
}

/** Periodo do resumo (o domingo local, "2026-12-06") ou null fora do horario. */
export function digestPeriod(now: Date, timezone: string | null): string | null {
  const tz = validTimezone(timezone);
  const zone = tz ?? 'UTC';
  if (localWeekday(now, zone) !== 'Sun') return null;
  if (localHour(now, zone) < (tz ? RITUAL_RULES.digestLocalHour : RITUAL_RULES.digestUtcHour)) return null;
  return localDate(now, zone);
}

const inOpenWindow = (now: Date, zone: string) => {
  const h = localHour(now, zone);
  return h >= RITUAL_RULES.premarketLocalHour && h < RITUAL_RULES.premarketLocalHour + RITUAL_RULES.premarketWindowHours;
};
const londonWeekday = (now: Date) => !['Sat', 'Sun'].includes(localWeekday(now, 'Europe/London'));

/**
 * Niveis do dia: periodo (data local da pessoa) e os mercados que entram, ou
 * null fora da abertura. Sai na primeira abertura do dia entre os ativos dela;
 * forex e metal so entram em dia util de Londres.
 */
export function premarketDue(now: Date, timezone: string | null, markets: ReadonlySet<string>): { period: string; markets: Set<string> } | null {
  const zone = validTimezone(timezone) ?? 'UTC';
  const fxOpen = londonWeekday(now);
  const included = new Set<string>();
  if (markets.has('crypto')) included.add('crypto');
  if (markets.has('fx') && fxOpen) included.add('fx');
  if (included.size === 0) return null;
  const due = (included.has('crypto') && inOpenWindow(now, zone)) || (included.has('fx') && inOpenWindow(now, 'Europe/London'));
  return due ? { period: localDate(now, zone), markets: included } : null;
}

// ── Resumo semanal ──────────────────────────────────────────────────────────

export type DigestHighlight =
  | { kind: 'context'; asset: string; wins: number; trades: number }
  | { kind: 'habit'; habit: MirrorHabit; wins: number; trades: number };

export interface WeeklyDigest {
  analyses: number;
  wins: number;
  stops: number;
  openWatches: number;
  highlight: DigestHighlight | null;
}

/** null = semana sem analise (nada sai). Fechada e acerto pela regra do espelho. */
export function computeWeeklyDigest(
  userId: string,
  weekRows: ReadonlyArray<{ userId: string; verdict: string | null }>,
  mirror: TradeMirror | null,
  openWatches: number,
): WeeklyDigest | null {
  const own = weekRows.filter((r) => r.userId === userId);
  if (own.length === 0) return null;
  const closed = own.filter((r) => isClosed(r.verdict));
  const wins = closed.filter((r) => isWin(r.verdict)).length;
  let highlight: DigestHighlight | null = null;
  if (mirror?.bestContext) {
    const c = mirror.bestContext;
    highlight = { kind: 'context', asset: `${c.symbol} ${c.timeframe}`, wins: c.wins, trades: c.trades };
  } else if (mirror?.costlyHabit) {
    const h = mirror.costlyHabit;
    highlight = { kind: 'habit', habit: h.habit, wins: h.wins, trades: h.trades };
  }
  return { analyses: own.length, wins, stops: closed.length - wins, openWatches: Math.max(0, openWatches), highlight };
}

/** WATCH valendo (sem toque, validade no futuro, nao dispensado): a mesma regra da aba Watching. */
async function countOpenWatches(prisma: Pick<PrismaClient, '$queryRaw'>, userId: string, now: Date): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ id: string; recommendation: string | null; result: unknown; createdAt: Date }>>`
    SELECT "id", "recommendation", "result", "createdAt" FROM "tickrify"."Analysis"
     WHERE "userId" = ${userId} AND "status" = 'completed' AND "createdAt" > ${new Date(now.getTime() - WATCHING_RULES.lookbackMs)}
       AND "result"->>'signalState' = 'WATCH'
       AND NOT EXISTS (SELECT 1 FROM "tickrify"."WatchDismissal" d WHERE d."userId" = ${userId} AND d."analysisId" = "Analysis"."id")
     LIMIT 100
  `;
  if (rows.length === 0) return 0;
  const contexts = await loadWatchContexts(prisma, rows.map((r) => r.id));
  return rows.filter((row) => {
    const watch = watchSummaryOf(row.result, row.recommendation, row.createdAt, contexts.get(row.id));
    return watch?.outcome === 'pending' && watch.expiresAt !== null && Date.parse(watch.expiresAt) > now.getTime();
  }).length;
}

export async function loadWeeklyDigest(prisma: Pick<PrismaClient, '$queryRaw'>, userId: string, now: Date): Promise<WeeklyDigest | null> {
  const week = await prisma.$queryRaw<Array<{ userId: string; verdict: string | null }>>`
    SELECT a."userId", a."userVerdict" AS "verdict" FROM "tickrify"."Analysis" a
     WHERE a."userId" = ${userId} AND a."status" = 'completed' AND a."createdAt" > ${new Date(now.getTime() - RITUAL_RULES.digestLookbackMs)}
     LIMIT 1000
  `;
  if (week.length === 0) return null;
  const mirrorRows = await prisma.$queryRaw<MirrorRow[]>(mirrorRowsQuery(userId));
  const openWatches = await countOpenWatches(prisma, userId, now).catch(() => 0);
  return computeWeeklyDigest(userId, week, computeTradeMirror(userId, mirrorRows), openWatches);
}

type Plural = { one: string; other: string };
type DigestCopy = {
  title: string;
  analyses: Plural;
  results: string;
  noResults: string;
  context: string;
  habit: string;
  habits: Record<MirrorHabit, string>;
  watches: Plural;
  ownMarks: string;
  button: string;
  hello: string;
};
type PremarketCopy = { title: string; above: string; below: string; footer: string; button: string };

const DIGEST_COPY: Record<RitualLang, DigestCopy> = {
  en: {
    title: 'Your week on Tickrify',
    analyses: { one: '1 analysis this week.', other: '{n} analyses this week.' },
    results: 'Outcomes you marked: {w} at target, {s} at stop.',
    noResults: 'No outcomes marked this week yet.',
    context: 'Your best context so far: {asset}, {w} of {t} closed trades at target.',
    habit: 'Your costliest habit so far: {habit}, {w} of {t} closed trades at target.',
    habits: { watch_entry: 'entering on a Watch', watch_level_unreached: 'entering a Watch before its level', high_volatility: 'trading in high volatility' },
    watches: { one: '1 Watch is still open.', other: '{n} Watches are still open.' },
    ownMarks: 'Numbers from your own marks, not a forecast.',
    button: 'Open your dashboard',
    hello: 'Hi',
  },
  pt: {
    title: 'Sua semana no Tickrify',
    analyses: { one: '1 análise nesta semana.', other: '{n} análises nesta semana.' },
    results: 'Resultados que você marcou: {w} no alvo, {s} no stop.',
    noResults: 'Nenhum resultado marcado nesta semana ainda.',
    context: 'Seu melhor contexto até agora: {asset}, {w} de {t} operações fechadas no alvo.',
    habit: 'Seu hábito mais caro até agora: {habit}, {w} de {t} operações fechadas no alvo.',
    habits: { watch_entry: 'entrar num Watch', watch_level_unreached: 'entrar num Watch antes do nível', high_volatility: 'operar com volatilidade alta' },
    watches: { one: '1 Watch ainda aberto.', other: '{n} Watches ainda abertos.' },
    ownMarks: 'Números das suas próprias marcações, não uma previsão.',
    button: 'Abrir o painel',
    hello: 'Olá',
  },
  es: {
    title: 'Tu semana en Tickrify',
    analyses: { one: '1 análisis esta semana.', other: '{n} análisis esta semana.' },
    results: 'Resultados que marcaste: {w} en objetivo, {s} en stop.',
    noResults: 'Aún no marcaste resultados esta semana.',
    context: 'Tu mejor contexto hasta ahora: {asset}, {w} de {t} operaciones cerradas en objetivo.',
    habit: 'Tu hábito más caro hasta ahora: {habit}, {w} de {t} operaciones cerradas en objetivo.',
    habits: { watch_entry: 'entrar en un Watch', watch_level_unreached: 'entrar en un Watch antes del nivel', high_volatility: 'operar con volatilidad alta' },
    watches: { one: '1 Watch sigue abierto.', other: '{n} Watches siguen abiertos.' },
    ownMarks: 'Cifras de tus propias marcas, no una previsión.',
    button: 'Abrir el panel',
    hello: 'Hola',
  },
  fr: {
    title: 'Votre semaine sur Tickrify',
    analyses: { one: '1 analyse cette semaine.', other: '{n} analyses cette semaine.' },
    results: 'Résultats marqués : {w} à l’objectif, {s} au stop.',
    noResults: 'Aucun résultat marqué cette semaine pour l’instant.',
    context: 'Votre meilleur contexte jusqu’ici : {asset}, {w} sur {t} trades clôturés à l’objectif.',
    habit: 'Votre habitude la plus coûteuse jusqu’ici : {habit}, {w} sur {t} trades clôturés à l’objectif.',
    habits: { watch_entry: 'entrer sur un Watch', watch_level_unreached: 'entrer sur un Watch avant son niveau', high_volatility: 'trader en forte volatilité' },
    watches: { one: '1 Watch encore ouvert.', other: '{n} Watches encore ouverts.' },
    ownMarks: 'Chiffres tirés de vos propres marquages, pas une prévision.',
    button: 'Ouvrir le tableau de bord',
    hello: 'Bonjour',
  },
  de: {
    title: 'Deine Woche bei Tickrify',
    analyses: { one: '1 Analyse diese Woche.', other: '{n} Analysen diese Woche.' },
    results: 'Von dir markierte Ergebnisse: {w} am Ziel, {s} am Stop.',
    noResults: 'Diese Woche noch keine Ergebnisse markiert.',
    context: 'Dein bester Kontext bisher: {asset}, {w} von {t} geschlossenen Trades am Ziel.',
    habit: 'Deine teuerste Gewohnheit bisher: {habit}, {w} von {t} geschlossenen Trades am Ziel.',
    habits: { watch_entry: 'Einstieg in einen Watch', watch_level_unreached: 'Einstieg in einen Watch vor dem Level', high_volatility: 'Trading bei hoher Volatilität' },
    watches: { one: '1 Watch ist noch offen.', other: '{n} Watches sind noch offen.' },
    ownMarks: 'Zahlen aus deinen eigenen Markierungen, keine Prognose.',
    button: 'Dashboard öffnen',
    hello: 'Hallo',
  },
  ja: {
    title: 'Tickrifyでの今週',
    analyses: { one: '今週の分析は1件。', other: '今週の分析は{n}件。' },
    results: 'あなたが記録した結果: 目標到達{w}件、ストップ{s}件。',
    noResults: '今週はまだ結果が記録されていません。',
    context: 'これまでで最も良い条件: {asset}、決済済み{t}件中{w}件が目標到達。',
    habit: 'これまでで最もコストの高い習慣: {habit}、決済済み{t}件中{w}件が目標到達。',
    habits: { watch_entry: 'Watchでのエントリー', watch_level_unreached: 'レベル到達前のWatchエントリー', high_volatility: '高ボラティリティでの取引' },
    watches: { one: 'Watchがまだ1件オープン中です。', other: 'Watchがまだ{n}件オープン中です。' },
    ownMarks: 'あなた自身の記録による数字で、予測ではありません。',
    button: 'ダッシュボードを開く',
    hello: 'こんにちは',
  },
};

const PREMARKET_COPY: Record<RitualLang, PremarketCopy> = {
  en: { title: "Today's levels", above: 'above {v}', below: 'below {v}', footer: 'Levels from the candles, not a signal. Re-check the chart before you act.', button: 'See my assets' },
  pt: { title: 'Níveis do dia', above: 'acima {v}', below: 'abaixo {v}', footer: 'Níveis calculados pelas velas, não é sinal. Confira o gráfico antes de agir.', button: 'Ver meus ativos' },
  es: { title: 'Niveles del día', above: 'arriba {v}', below: 'abajo {v}', footer: 'Niveles calculados con las velas, no es una señal. Revisa el gráfico antes de actuar.', button: 'Ver mis activos' },
  fr: { title: 'Niveaux du jour', above: 'au-dessus {v}', below: 'en dessous {v}', footer: 'Niveaux calculés à partir des bougies, pas un signal. Revérifiez le graphique avant d’agir.', button: 'Voir mes actifs' },
  de: { title: 'Levels für heute', above: 'darüber {v}', below: 'darunter {v}', footer: 'Levels aus den Kerzen berechnet, kein Signal. Prüfe den Chart, bevor du handelst.', button: 'Meine Assets ansehen' },
  ja: { title: '今日のレベル', above: '上 {v}', below: '下 {v}', footer: 'ローソク足から計算したレベルで、シグナルではありません。行動する前にチャートを確認してください。', button: 'マイ銘柄を見る' },
};

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_m, key: string) => String(values[key] ?? ''));
const plural = (p: Plural, n: number) => fill(n === 1 ? p.one : p.other, { n });

export function ritualLink(appUrl: string, kind: RitualKind, source: 'push' | 'telegram' | 'email'): string {
  const params = new URLSearchParams({ ritual: kind, utm_source: source, utm_medium: 'notification', utm_campaign: kind });
  return `${appUrl.replace(/\/+$/, '')}/dashboard?${params}`;
}

/** Texto do resumo: linhas curtas, sem dinheiro, sem prometer resultado. */
export function renderDigestCopy(lang: RitualLang, digest: WeeklyDigest): { title: string; lines: string[]; button: string; hello: string } {
  const c = DIGEST_COPY[lang];
  const lines = [plural(c.analyses, digest.analyses)];
  lines.push(digest.wins + digest.stops > 0 ? fill(c.results, { w: digest.wins, s: digest.stops }) : c.noResults);
  const h = digest.highlight;
  if (h?.kind === 'context') lines.push(`${fill(c.context, { asset: h.asset, w: h.wins, t: h.trades })} ${c.ownMarks}`);
  if (h?.kind === 'habit') lines.push(`${fill(c.habit, { habit: c.habits[h.habit], w: h.wins, t: h.trades })} ${c.ownMarks}`);
  if (digest.openWatches > 0) lines.push(plural(c.watches, digest.openWatches));
  return { title: c.title, lines, button: c.button, hello: c.hello };
}

export interface PremarketAsset {
  symbol: string;
  timeframe: string;
  levels: Pick<DayLevels, 'above' | 'below'>;
}

export function renderPremarketCopy(lang: RitualLang, assets: readonly PremarketAsset[]): { title: string; lines: string[]; footer: string; button: string } {
  const c = PREMARKET_COPY[lang];
  const lines = assets.map((a) => {
    const sides = [
      a.levels.above ? fill(c.above, { v: formatLevel(a.levels.above.price) }) : null,
      a.levels.below ? fill(c.below, { v: formatLevel(a.levels.below.price) }) : null,
    ].filter(Boolean);
    return `${a.symbol} ${a.timeframe}: ${sides.join(', ')}`;
  });
  return { title: c.title, lines, footer: c.footer, button: c.button };
}

// ── Entrega (push e Telegram) ───────────────────────────────────────────────

type Db = Pick<PrismaClient, '$queryRaw' | '$executeRaw' | '$executeRawUnsafe'>;

export type RitualDeps = {
  prisma: Db;
  vapid: VapidConfig | null;
  telegramToken: string | null;
  /** Conta travada no gratis nao recebe (o painel tambem esconde). */
  canSee(userId: string): Promise<boolean>;
  appUrl: string;
  now?: () => Date;
  capture?: typeof captureServer;
  pushFetch?: PushFetch;
  telegramFetch?: TelegramFetch;
  log(level: 'log' | 'warn', message: string): void;
};

type Recipient = { userId: string; clerkUserId: string | null; chatId: string | null; hasPush: boolean };

async function deliver(
  deps: RitualDeps,
  row: Recipient,
  message: PushMessage,
  telegram: { text: string; button: string; url: string },
): Promise<string[]> {
  const channels: string[] = [];
  if (deps.vapid && row.hasPush) {
    const res = await sendToUser(deps.prisma, row.userId, message, deps.vapid, { ttlSeconds: RITUAL_RULES.pushTtlSeconds, fetchImpl: deps.pushFetch });
    if (res.sent > 0) channels.push('push');
  }
  if (deps.telegramToken && row.chatId) {
    const res = await callTelegram(deps.telegramToken, 'sendMessage', {
      chat_id: row.chatId,
      text: telegram.text,
      reply_markup: { inline_keyboard: [[{ text: telegram.button, url: telegram.url }]] },
    }, deps.telegramFetch);
    if (res.ok) channels.push('telegram');
    else if (res.status === 403) {
      await deps.prisma.$executeRaw`
        UPDATE "tickrify"."UserTelegram" SET "chatId" = NULL, "linkedAt" = NULL, "updatedAt" = NOW() WHERE "userId" = ${row.userId}
      `.catch(() => undefined);
    }
  }
  return channels;
}

function reportSent(deps: RitualDeps, row: Recipient, event: string, period: string, channels: string[], extra: Record<string, unknown>) {
  if (!row.clerkUserId) return;
  const capture = deps.capture ?? captureServer;
  for (const channel of channels) {
    capture(row.clerkUserId, event, { channel, period, ...extra }, { dedupeKey: `${event}:${row.userId}:${period}:${channel}` });
  }
}

const channelFilter = (withPush: boolean, withTelegram: boolean) => Prisma.sql`
  ((${withTelegram} AND t."chatId" IS NOT NULL)
   OR (${withPush} AND EXISTS (SELECT 1 FROM "tickrify"."UserPushSubscription" p WHERE p."userId" = u."id")))`;

type DigestRow = Recipient & { lang: string | null; timezone: string | null; enabled: boolean | null };

export type DigestSweepDeps = RitualDeps & {
  /** Trocado no teste. */
  loadDigest?: (userId: string, now: Date) => Promise<WeeklyDigest | null>;
};

/** Uma volta do resumo semanal por push e Telegram. */
export async function runWeeklyDigestSweep(deps: DigestSweepDeps): Promise<{ due: number; sent: number }> {
  const now = deps.now ? deps.now() : new Date();
  if (!deps.vapid && !deps.telegramToken) return { due: 0, sent: 0 };
  await ensureUserNoticeTable(deps.prisma);
  const loadDigest = deps.loadDigest ?? ((userId: string, at: Date) => loadWeeklyDigest(deps.prisma, userId, at));
  const rows = await deps.prisma.$queryRaw<DigestRow[]>`
    SELECT u."id" AS "userId", u."clerkUserId", u."languagePreference" AS "lang", u."ritualWeeklyDigest" AS "enabled",
           COALESCE(u."timezone", tr."timezone") AS "timezone", t."chatId",
           EXISTS (SELECT 1 FROM "tickrify"."UserPushSubscription" p WHERE p."userId" = u."id") AS "hasPush"
      FROM "tickrify"."User" u
      LEFT JOIN "tickrify"."UserTrial" tr ON tr."userId" = u."id"
      LEFT JOIN "tickrify"."UserTelegram" t ON t."userId" = u."id" AND t."chatId" IS NOT NULL
     WHERE EXISTS (
             SELECT 1 FROM "tickrify"."Analysis" a
              WHERE a."userId" = u."id" AND a."status" = 'completed' AND a."createdAt" > ${new Date(now.getTime() - RITUAL_RULES.digestLookbackMs)}
           )
       AND ${channelFilter(Boolean(deps.vapid), Boolean(deps.telegramToken))}
       AND NOT EXISTS (
             SELECT 1 FROM "tickrify"."UserNotice" n
              WHERE n."userId" = u."id" AND n."kind" = ${WEEKLY_DIGEST_KIND} AND n."createdAt" > ${new Date(now.getTime() - 2 * DAY)}
           )
     ORDER BY EXISTS (
             SELECT 1 FROM "tickrify"."Subscription" s WHERE s."userId" = u."id" AND s."status" IN ('active', 'trialing')
           ) DESC, u."id"
     LIMIT ${RITUAL_RULES.batch}
  `;
  let due = 0;
  let sent = 0;
  for (const row of rows) {
    if (row.enabled === false) continue;
    const period = digestPeriod(now, row.timezone);
    if (!period) continue;
    try {
      const digest = await loadDigest(row.userId, now);
      if (!digest) continue;
      due++;
      if (!(await deps.canSee(row.userId))) continue;
      if (!(await claimNotice(deps.prisma, row.userId, WEEKLY_DIGEST_KIND, period))) continue;
      const copy = renderDigestCopy(ritualLang(row.lang), digest);
      const channels = await deliver(deps, row, {
        title: copy.title,
        body: copy.lines.join(' '),
        url: ritualLink(deps.appUrl, WEEKLY_DIGEST_KIND, 'push'),
        tag: `digest-${period}`,
      }, { text: `${copy.title}\n\n${copy.lines.join('\n')}`, button: copy.button, url: ritualLink(deps.appUrl, WEEKLY_DIGEST_KIND, 'telegram') });
      await recordNoticeChannels(deps.prisma, row.userId, WEEKLY_DIGEST_KIND, period, channels);
      if (channels.length > 0) sent++;
      reportSent(deps, row, 'weekly_digest_sent', period, channels, { analyses: digest.analyses });
      deps.log('log', `[rituals] digest user=${row.userId} period=${period} channels=${channels.join(',') || 'none'}`);
    } catch (err) {
      deps.log('warn', `[rituals] Falha no resumo user=${row.userId}: ${(err as Error)?.message ?? err}`);
    }
  }
  return { due, sent };
}

// ── Niveis do dia ───────────────────────────────────────────────────────────

type PremarketRow = Recipient & {
  lang: string | null;
  timezone: string | null;
  enabled: boolean | null;
  isSubscriber: boolean;
  symbol: string;
  timeframe: string;
};

export type PremarketSweepDeps = RitualDeps & {
  /** Trocado no teste; o padrao le o armazem com a reserva do monitor. */
  levels?: (symbol: string, timeframe: string, nowMs: number) => Promise<DayLevels | null>;
};

/** Niveis do dia de um ativo: velas frescas pela reserva do monitor, senao as gravadas; velha demais = null. */
export async function storedDayLevels(symbol: string, timeframe: string, nowMs: number): Promise<DayLevels | null> {
  const got = await recentCandles(symbol, timeframe, 'monitor', nowMs, { maxAgeMs: WATCH_ASSET_RULES.maxAgeMs }).catch(() => null);
  if (!got?.candles) return null;
  const levels = dayLevels(got.candles, timeframe, nowMs);
  if (!levels || nowMs - levels.candleAt > RITUAL_RULES.premarketMaxCandleAgeMs) return null;
  return levels;
}

/** Uma volta dos niveis do dia. Uma mensagem por pessoa por dia, so com os ativos dela. */
export async function runPremarketLevelsSweep(deps: PremarketSweepDeps): Promise<{ due: number; sent: number }> {
  const now = deps.now ? deps.now() : new Date();
  if (!deps.vapid && !deps.telegramToken) return { due: 0, sent: 0 };
  await ensureUserNoticeTable(deps.prisma);
  const levelsOf = deps.levels ?? storedDayLevels;
  const rows = await deps.prisma.$queryRaw<PremarketRow[]>`
    SELECT u."id" AS "userId", u."clerkUserId", u."languagePreference" AS "lang", u."ritualPremarket" AS "enabled",
           COALESCE(u."timezone", tr."timezone") AS "timezone", t."chatId",
           EXISTS (SELECT 1 FROM "tickrify"."UserPushSubscription" p WHERE p."userId" = u."id") AS "hasPush",
           EXISTS (SELECT 1 FROM "tickrify"."Subscription" s WHERE s."userId" = u."id" AND s."status" IN ('active', 'trialing')) AS "isSubscriber",
           w."symbol", w."timeframe"
      FROM "tickrify"."UserWatchAsset" w
      JOIN "tickrify"."User" u ON u."id" = w."userId"
      LEFT JOIN "tickrify"."UserTrial" tr ON tr."userId" = u."id"
      LEFT JOIN "tickrify"."UserTelegram" t ON t."userId" = u."id" AND t."chatId" IS NOT NULL
     WHERE ${channelFilter(Boolean(deps.vapid), Boolean(deps.telegramToken))}
       AND NOT EXISTS (
             SELECT 1 FROM "tickrify"."UserNotice" n
              WHERE n."userId" = u."id" AND n."kind" = ${PREMARKET_KIND} AND n."createdAt" > ${new Date(now.getTime() - 16 * HOUR)}
           )
     ORDER BY u."id", w."position" ASC, w."symbol" ASC
     LIMIT ${RITUAL_RULES.batch * WATCH_ASSET_RULES.maxAssets.subscriber}
  `;
  const byUser = new Map<string, PremarketRow[]>();
  for (const row of rows) byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row]);

  const cache = new Map<string, Promise<DayLevels | null>>();
  const levelsCached = (symbol: string, timeframe: string) => {
    const key = `${symbol}|${timeframe}`;
    if (!cache.has(key)) cache.set(key, levelsOf(symbol, timeframe, now.getTime()).catch(() => null));
    return cache.get(key)!;
  };

  let due = 0;
  let sent = 0;
  for (const [userId, list] of byUser) {
    const head = list[0];
    if (head.enabled === false) continue;
    // Mesmo teto da tela: quem deixou de assinar segue so com os primeiros.
    const max = head.isSubscriber ? WATCH_ASSET_RULES.maxAssets.subscriber : WATCH_ASSET_RULES.maxAssets.free;
    const own = list.filter((r) => r.userId === userId).slice(0, max)
      .map((r) => ({ ...r, market: candleMarketOf(r.symbol)?.market ?? null }))
      .filter((r) => r.market === 'crypto' || r.market === 'fx');
    const window = premarketDue(now, head.timezone, new Set(own.map((r) => r.market as string)));
    if (!window) continue;
    try {
      const assets: PremarketAsset[] = [];
      for (const r of own.filter((x) => window.markets.has(x.market as string))) {
        const levels = await levelsCached(r.symbol, r.timeframe);
        if (levels && (levels.above || levels.below)) assets.push({ symbol: r.symbol, timeframe: r.timeframe, levels });
      }
      // Sem velas para nenhum ativo: nada sai e a proxima volta tenta de novo, dentro da janela.
      if (assets.length === 0) continue;
      due++;
      if (!(await deps.canSee(userId))) continue;
      if (!(await claimNotice(deps.prisma, userId, PREMARKET_KIND, window.period))) continue;
      const copy = renderPremarketCopy(ritualLang(head.lang), assets);
      const channels = await deliver(deps, head, {
        title: copy.title,
        body: copy.lines.join('; '),
        url: ritualLink(deps.appUrl, PREMARKET_KIND, 'push'),
        tag: `premarket-${window.period}`,
      }, { text: `${copy.title}\n\n${copy.lines.join('\n')}\n\n${copy.footer}`, button: copy.button, url: ritualLink(deps.appUrl, PREMARKET_KIND, 'telegram') });
      await recordNoticeChannels(deps.prisma, userId, PREMARKET_KIND, window.period, channels);
      if (channels.length > 0) sent++;
      reportSent(deps, head, 'premarket_levels_sent', window.period, channels, { assets: assets.length });
      deps.log('log', `[rituals] premarket user=${userId} period=${window.period} assets=${assets.length} channels=${channels.join(',') || 'none'}`);
    } catch (err) {
      deps.log('warn', `[rituals] Falha nos niveis user=${userId}: ${(err as Error)?.message ?? err}`);
    }
  }
  return { due, sent };
}

// ── E-mail do resumo (ciclo de vida) ────────────────────────────────────────

export const digestEmailAuditAction = (period: string) => `lifecycle:${WEEKLY_DIGEST_KIND}:${period}`;

/**
 * E-mails que a Resend ja aceitou nas ultimas 24h e deixaram marca: ciclo de
 * vida, campanha, "o que aconteceu com a sua analise" e alerta de nivel.
 */
async function emailsLast24h(prisma: Pick<PrismaClient, '$queryRaw'>, now: Date): Promise<{ all: number; digest: number }> {
  const since = new Date(now.getTime() - DAY);
  const [audits] = await prisma.$queryRaw<Array<{ all: number; digest: number }>>`
    SELECT COUNT(*)::int AS "all",
           COUNT(*) FILTER (WHERE "action" LIKE ${`lifecycle:${WEEKLY_DIGEST_KIND}:%`})::int AS "digest"
      FROM "tickrify"."AdminAudit"
     WHERE "createdAt" > ${since}
       AND ("action" LIKE 'lifecycle:%' OR "action" LIKE 'campaign:%' OR "action" LIKE 'analysis_result:%')
  `;
  const [alerts] = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS "n" FROM "tickrify"."SetupAlert" WHERE "emailedAt" > ${since}
  `.catch(() => [{ n: 0 }]);
  return { all: Number(audits?.all ?? 0) + Number(alerts?.n ?? 0), digest: Number(audits?.digest ?? 0) };
}

/** Quantos e-mails do resumo cabem agora: teto proprio e o que sobra da cota diaria da Resend. */
export function digestEmailRoom(sent: { all: number; digest: number }): number {
  return Math.max(0, Math.min(
    RITUAL_RULES.digestEmailBatch,
    RITUAL_RULES.digestEmailsPer24h - sent.digest,
    RITUAL_RULES.resendDaily - RITUAL_RULES.resendReserve - sent.all,
  ));
}

/**
 * Candidatos ao e-mail do resumo: domingo a noite no fuso, ritual ligado,
 * analise na semana, sem push nem Telegram (esses recebem por la). Assinante
 * primeiro, depois quem mais analisou; o resto fica sem e-mail nesta semana.
 */
export async function loadDigestEmailCandidates(
  prisma: Pick<PrismaClient, '$queryRaw'>,
  canSee: (userId: string) => Promise<boolean>,
  now: Date,
  loadDigest: (userId: string, now: Date) => Promise<WeeklyDigest | null> = (userId, at) => loadWeeklyDigest(prisma, userId, at),
): Promise<LifecycleCandidate[]> {
  // Domingo 19h em algum fuso cai entre domingo e segunda em UTC.
  if (!['Sun', 'Mon'].includes(localWeekday(now, 'UTC'))) return [];
  const room = digestEmailRoom(await emailsLast24h(prisma, now));
  if (room <= 0) return [];
  const rows = await prisma.$queryRaw<Array<{ userId: string; email: string; name: string | null; clerkUserId: string | null; lang: string | null; timezone: string | null; enabled: boolean | null }>>`
    SELECT u."id" AS "userId", u."email", u."name", u."clerkUserId", u."languagePreference" AS "lang",
           u."ritualWeeklyDigest" AS "enabled", COALESCE(u."timezone", tr."timezone") AS "timezone"
      FROM "tickrify"."User" u
      JOIN "tickrify"."Analysis" a ON a."userId" = u."id" AND a."status" = 'completed'
                                  AND a."createdAt" > ${new Date(now.getTime() - RITUAL_RULES.digestLookbackMs)}
      LEFT JOIN "tickrify"."UserTrial" tr ON tr."userId" = u."id"
     WHERE u."email" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "tickrify"."UserPushSubscription" p WHERE p."userId" = u."id")
       AND NOT EXISTS (SELECT 1 FROM "tickrify"."UserTelegram" t WHERE t."userId" = u."id" AND t."chatId" IS NOT NULL)
       AND NOT EXISTS (
             SELECT 1 FROM "tickrify"."AdminAudit" x
              WHERE x."targetUserId" = u."id" AND x."action" LIKE ${`lifecycle:${WEEKLY_DIGEST_KIND}:%`} AND x."createdAt" > ${new Date(now.getTime() - 2 * DAY)}
           )
     GROUP BY u."id", tr."timezone"
     ORDER BY EXISTS (
             SELECT 1 FROM "tickrify"."Subscription" s WHERE s."userId" = u."id" AND s."status" IN ('active', 'trialing')
           ) DESC, COUNT(a."id") DESC, u."id"
     LIMIT ${room * 5}
  `;
  const out: LifecycleCandidate[] = [];
  for (const row of rows) {
    if (out.length >= room) break;
    if (row.enabled === false) continue;
    const period = digestPeriod(now, row.timezone);
    if (!period) continue;
    const digest = await loadDigest(row.userId, now);
    if (!digest || !(await canSee(row.userId))) continue;
    const copy = renderDigestCopy(ritualLang(row.lang), digest);
    out.push({
      userId: row.userId,
      email: row.email,
      name: row.name,
      clerkUserId: row.clerkUserId,
      auditAction: digestEmailAuditAction(period),
      digest: { period, analyses: digest.analyses, subject: copy.title, paragraphs: copy.lines, cta: copy.button, hello: copy.hello },
    });
  }
  return out;
}
