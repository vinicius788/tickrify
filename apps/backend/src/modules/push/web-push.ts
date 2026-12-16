/**
 * Notificacao no celular pelo padrao Web Push (30/11/2026). O site instalado
 * na tela inicial (PWA) recebe o mesmo disparo do Telegram e do e-mail.
 *
 * Sem biblioteca: VAPID (RFC 8292) e criptografia aes128gcm (RFC 8291) com o
 * `crypto` do Node. Conferido contra o pacote `http_ece` fora do repo.
 *
 * Regras:
 * - Sem VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY validas, nada roda e o cartao das
 *   Configuracoes nao aparece. Sem chave de /admin (decisao do dono).
 * - So envia para servicos de push conhecidos (Google, Mozilla, Apple,
 *   Microsoft): o endereco vem do navegador e nunca vira requisicao para outro
 *   lugar (SSRF).
 * - Alerta: mesmas regras do Telegram (6h, nao visto, setup seguido, nao
 *   vencido, 20 por pessoa em 24h, reserva por INSERT antes de enviar). Entra
 *   depois do Telegram e antes do e-mail: chegou por aqui, o e-mail nao sai.
 * - Servico responde 404/410: a inscricao morreu e e apagada.
 * - Analise pronta: o site pede o aviso quando a pessoa sai da aba com a
 *   analise em andamento e cancela quando ela volta. A varredura so LE o
 *   status da analise; o caminho da analise nao muda (CLAUDE.md 1.0).
 */
import { createECDH, createHash, createPrivateKey, createCipheriv, hkdfSync, randomBytes, sign, type KeyObject } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { captureServer } from '../../common/analytics/posthog';
import {
  alertPlanOf,
  formatLevel,
  setupAlertLink,
  tradeAlertCopy,
  tradeAlertInfoOf,
  tradeAlertLink,
  alertLevelLabel,
  type SetupAlertEmailItem,
  type TradeAlertColumns,
} from '../mail/setup-alert-email';
import { armCheckView, weakWatchText } from '../ai/watch-pending';

const HOUR = 60 * 60 * 1000;
export const PUSH_RULES = {
  triggeredWithinMs: 6 * HOUR,
  perPersonPer24h: 20,
  maxSubscriptionsPerUser: 10,
  /** Alerta de preco velho nao serve: o servico descarta depois de 1h. */
  alertTtlSeconds: 3600,
  testTtlSeconds: 600,
  /** Aviso de analise pronta: a varredura roda a cada 5 s; pedido velho some em 1 dia. */
  readySweepMs: 5_000,
  readyTtlSeconds: 900,
  maxEndpointLength: 1024,
} as const;

/** Tabelas por SQL (fora do schema.prisma), no boot da API e na primeira volta do worker. */
export const PUSH_BOOT_SQL = [
  `CREATE TABLE IF NOT EXISTS "tickrify"."UserPushSubscription" (
    "id" TEXT PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "lastSentAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "UserPushSubscription_endpoint_key" ON "tickrify"."UserPushSubscription"("endpoint")`,
  `CREATE INDEX IF NOT EXISTS "UserPushSubscription_userId_idx" ON "tickrify"."UserPushSubscription"("userId")`,
  `CREATE TABLE IF NOT EXISTS "tickrify"."PushAlertSend" (
    "alertId" TEXT PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "sentAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS "PushAlertSend_userId_sentAt_idx" ON "tickrify"."PushAlertSend"("userId", "sentAt")`,
  `CREATE TABLE IF NOT EXISTS "tickrify"."AnalysisReadyPush" (
    "analysisId" TEXT PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "sentAt" TIMESTAMPTZ
  )`,
];

export type VapidConfig = { publicKey: string; privateKey: KeyObject; subject: string };

/**
 * Le e confere as chaves. Publica = ponto P-256 sem compressao (65 bytes),
 * privada = 32 bytes, ambas em base64url (o formato do `web-push generate-vapid-keys`).
 * Par que nao bate devolve null: o servico de push recusaria tudo calado.
 */
export function vapidConfig(env: NodeJS.ProcessEnv = process.env): VapidConfig | null {
  const publicKey = String(env.VAPID_PUBLIC_KEY || '').trim();
  const privateRaw = String(env.VAPID_PRIVATE_KEY || '').trim();
  if (!publicKey || !privateRaw) return null;
  try {
    const pub = Buffer.from(publicKey, 'base64url');
    const priv = Buffer.from(privateRaw, 'base64url');
    if (pub.length !== 65 || pub[0] !== 0x04 || priv.length !== 32) return null;
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(priv);
    if (!ecdh.getPublicKey().equals(pub)) return null;
    const privateKey = createPrivateKey({
      key: { kty: 'EC', crv: 'P-256', d: priv.toString('base64url'), x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33, 65).toString('base64url') },
      format: 'jwk',
    });
    const subject = String(env.VAPID_SUBJECT || '').trim() || 'mailto:support@tickrify.com';
    return { publicKey, privateKey, subject };
  } catch {
    return null;
  }
}

/** Servicos de push dos navegadores. Qualquer outro host e recusado. */
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'];
const PUSH_HOST_SUFFIXES = ['.push.apple.com', '.notify.windows.com', '.push.services.mozilla.com'];

export function isAllowedPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > PUSH_RULES.maxEndpointLength) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/** Chaves do navegador: p256dh = ponto P-256 de 65 bytes, auth = 16 bytes. */
export function isValidSubscriptionKeys(p256dh: unknown, auth: unknown): boolean {
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return false;
  if (!/^[A-Za-z0-9_-]+=*$/.test(p256dh) || !/^[A-Za-z0-9_-]+=*$/.test(auth)) return false;
  const key = Buffer.from(p256dh, 'base64url');
  return key.length === 65 && key[0] === 0x04 && Buffer.from(auth, 'base64url').length === 16;
}

/** Id da inscricao = hash do endereco (o endereco e longo e nao vai para log). */
export function subscriptionId(endpoint: string): string {
  return createHash('sha256').update(endpoint).digest('hex').slice(0, 32);
}

/** Corpo cifrado aes128gcm, um registro so (RFC 8291 + RFC 8188). */
export function encryptPushPayload(
  payload: Buffer,
  p256dh: string,
  auth: string,
  fixed?: { salt: Buffer; serverPrivateKey: Buffer },
): Buffer {
  const uaPublic = Buffer.from(p256dh, 'base64url');
  const authSecret = Buffer.from(auth, 'base64url');
  const ecdh = createECDH('prime256v1');
  if (fixed) ecdh.setPrivateKey(fixed.serverPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const sharedSecret = ecdh.computeSecret(uaPublic);
  const salt = fixed ? fixed.salt : randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // 0x02 = delimitador do ultimo (e unico) registro.
  const encrypted = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, encrypted]);
}

/** JWT ES256 do VAPID, valido por 12h, para a origem do servico de push. */
export function vapidAuthorization(endpoint: string, vapid: VapidConfig, nowMs = Date.now()): string {
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url');
  const claims = Buffer.from(
    JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: vapid.subject }),
  ).toString('base64url');
  const unsigned = `${header}.${claims}`;
  const signature = sign('sha256', Buffer.from(unsigned), { key: vapid.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `vapid t=${unsigned}.${signature}, k=${vapid.publicKey}`;
}

export type PushMessage = { title: string; body: string; url: string; tag: string };
export type PushTarget = { endpoint: string; p256dh: string; auth: string };
export type PushFetch = (url: string, init: { method: string; headers: Record<string, string>; body: Buffer; signal?: AbortSignal }) => Promise<{ status: number }>;
export type PushResult = { ok: boolean; status: number; gone: boolean };

/** Um envio. Nunca lanca; o endereco e as chaves nunca vao para log. */
export async function sendPush(
  target: PushTarget,
  message: PushMessage,
  vapid: VapidConfig,
  options: { ttlSeconds: number; fetchImpl?: PushFetch },
): Promise<PushResult> {
  if (!isAllowedPushEndpoint(target.endpoint) || !isValidSubscriptionKeys(target.p256dh, target.auth)) {
    return { ok: false, status: 0, gone: true };
  }
  try {
    const body = encryptPushPayload(Buffer.from(JSON.stringify(message)), target.p256dh, target.auth);
    const fetchImpl = options.fetchImpl ?? (fetch as unknown as PushFetch);
    const res = await fetchImpl(target.endpoint, {
      method: 'POST',
      headers: {
        Authorization: vapidAuthorization(target.endpoint, vapid),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(options.ttlSeconds),
        Urgency: 'high',
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    return { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
  } catch {
    return { ok: false, status: 0, gone: false };
  }
}

/** Texto curto: a tela do celular corta. O plano completo fica no link. */
export function renderSetupAlertPush(appUrl: string, item: SetupAlertEmailItem): PushMessage {
  if (item.trade) {
    const trade = { ...item, trade: item.trade };
    const copy = tradeAlertCopy(trade);
    return { title: copy.title, body: `${copy.detail} ${copy.advice}`, url: tradeAlertLink(appUrl, trade, 'push'), tag: `alert-${item.alertId}` };
  }
  const asset = `${item.symbol}${item.timeframe ? ` ${item.timeframe}` : ''}`;
  const label = alertLevelLabel(item);
  const weak = item.setupId ? item.plan.weak ?? null : null;
  return {
    title: `${asset} reached ${formatLevel(item.level)}`,
    body: weak
      ? `${label.charAt(0).toUpperCase()}${label.slice(1)}. ${weakWatchText(weak)}`
      : `${label.charAt(0).toUpperCase()}${label.slice(1)}. Re-check the chart before you act. This is not a signal to enter.`,
    url: setupAlertLink(appUrl, item, 'push'),
    tag: `alert-${item.alertId}`,
  };
}

type Subscriptions = Pick<PrismaClient, '$queryRaw' | '$executeRaw'>;

/** Envia para todos os aparelhos da pessoa; apaga os que morreram. Devolve quantos chegaram. */
export async function sendToUser(
  prisma: Subscriptions,
  userId: string,
  message: PushMessage,
  vapid: VapidConfig,
  options: { ttlSeconds: number; fetchImpl?: PushFetch },
): Promise<{ sent: number; total: number; statuses: number[] }> {
  const targets = await prisma.$queryRaw<Array<PushTarget & { id: string }>>`
    SELECT "id", "endpoint", "p256dh", "auth" FROM "tickrify"."UserPushSubscription"
    WHERE "userId" = ${userId} ORDER BY "updatedAt" DESC LIMIT ${PUSH_RULES.maxSubscriptionsPerUser}
  `;
  let sent = 0;
  const statuses: number[] = [];
  for (const target of targets) {
    const res = await sendPush(target, message, vapid, options);
    statuses.push(res.status);
    if (res.ok) {
      sent++;
      await prisma.$executeRaw`UPDATE "tickrify"."UserPushSubscription" SET "lastSentAt" = NOW() WHERE "id" = ${target.id}`.catch(() => undefined);
    } else if (res.gone) {
      await prisma.$executeRaw`DELETE FROM "tickrify"."UserPushSubscription" WHERE "id" = ${target.id}`.catch(() => undefined);
    }
  }
  return { sent, total: targets.length, statuses };
}

type PendingRow = Omit<SetupAlertEmailItem, 'plan' | 'trade'> & TradeAlertColumns & {
  userId: string;
  clerkUserId: string | null;
  analysisResult: unknown;
  analysisRecommendation: string | null;
  armCheck?: unknown;
};

export type SetupAlertPushDeps = {
  prisma: Pick<PrismaClient, '$queryRaw' | '$executeRaw' | '$executeRawUnsafe'>;
  vapid: VapidConfig | null;
  appUrl: string;
  now?: () => Date;
  capture?: typeof captureServer;
  fetchImpl?: PushFetch;
  log(level: 'log' | 'warn', message: string): void;
};

let schemaReady = false;
/** So para teste. */
export const resetPushSchemaForTest = () => { schemaReady = false; };

/** Uma volta, depois do Telegram e antes do e-mail. */
export async function runSetupAlertPushSweep(deps: SetupAlertPushDeps): Promise<{ due: number; sent: number }> {
  if (!deps.vapid) return { due: 0, sent: 0 };
  if (!schemaReady) {
    for (const sql of PUSH_BOOT_SQL) await deps.prisma.$executeRawUnsafe(sql);
    schemaReady = true;
  }
  const now = deps.now ? deps.now() : new Date();
  const capture = deps.capture ?? captureServer;
  const rows = await deps.prisma.$queryRaw<PendingRow[]>`
    SELECT a."id" AS "alertId", a."setupId", a."userId", a."symbol", a."priceSymbol", s."timeframe", a."level", a."label", a."triggeredAt",
      u."clerkUserId", an."result" AS "analysisResult", an."recommendation" AS "analysisRecommendation", a."armCheck",
      a."tradeAlert", a."analysisId", tr."direction" AS "tradeDirection", tr."entryPrice" AS "tradeEntryPrice"
    FROM "tickrify"."SetupAlert" a
    LEFT JOIN "tickrify"."TrackedSetup" s ON s."id" = a."setupId" AND s."userId" = a."userId" AND s."status" = 'tracking'
    JOIN "tickrify"."User" u ON u."id" = a."userId"
    LEFT JOIN "tickrify"."Analysis" an ON an."id" = a."analysisId"
    LEFT JOIN "tickrify"."PushAlertSend" ps ON ps."alertId" = a."id"
    LEFT JOIN "tickrify"."TradeState" tr ON tr."analysisId" = a."analysisId" AND a."tradeAlert" = true
    WHERE a."status" = 'triggered' AND ps."alertId" IS NULL AND a."emailedAt" IS NULL AND a."seenAt" IS NULL
      AND a."triggeredAt" > ${new Date(now.getTime() - PUSH_RULES.triggeredWithinMs)}
      AND (a."setupId" IS NULL OR s."id" IS NOT NULL)
      AND (a."tradeAlert" = false OR tr."status" = 'in_trade')
      AND (a."expiresAt" IS NULL OR a."expiresAt" > ${now})
      AND COALESCE(a."armCheck"->>'status', '') <> 'pending'
      AND EXISTS (SELECT 1 FROM "tickrify"."UserPushSubscription" p WHERE p."userId" = a."userId")
    ORDER BY a."triggeredAt" ASC, a."id" ASC
    LIMIT 200
  `;
  let due = 0;
  let sent = 0;
  for (const row of rows) {
    try {
      const [limits] = await deps.prisma.$queryRaw<Array<{ personRecent: number }>>`
        SELECT COUNT(*)::int AS "personRecent" FROM "tickrify"."PushAlertSend"
        WHERE "userId" = ${row.userId} AND "sentAt" > ${new Date(now.getTime() - 24 * HOUR)}
      `;
      if (Number(limits?.personRecent) >= PUSH_RULES.perPersonPer24h) continue;
      due++;
      const claimed = await deps.prisma.$executeRaw`
        INSERT INTO "tickrify"."PushAlertSend" ("alertId", "userId", "sentAt") VALUES (${row.alertId}, ${row.userId}, ${now})
        ON CONFLICT ("alertId") DO NOTHING
      `;
      if (Number(claimed) !== 1) continue;
      const trade = tradeAlertInfoOf(row);
      const message = renderSetupAlertPush(deps.appUrl, {
        ...row,
        level: Number(row.level),
        plan: alertPlanOf(row.analysisResult, row.analysisRecommendation),
        armCheck: armCheckView(row.armCheck),
        trade,
      });
      const res = await sendToUser(deps.prisma, row.userId, message, deps.vapid, { ttlSeconds: PUSH_RULES.alertTtlSeconds, fetchImpl: deps.fetchImpl });
      if (res.sent > 0) {
        sent++;
        // O e-mail deste alerta nao sai: a pessoa ja foi avisada no celular.
        await deps.prisma.$executeRaw`
          UPDATE "tickrify"."SetupAlert" SET "emailedAt" = ${now}, "updatedAt" = NOW() WHERE "id" = ${row.alertId} AND "emailedAt" IS NULL
        `;
        if (row.clerkUserId) {
          capture(row.clerkUserId, 'setup_alert_push_sent', { alertId: row.alertId, setupId: row.setupId, label: row.label, ...(trade ? { trade: true } : {}), devices: res.sent }, {
            dedupeKey: `setup_alert_push_sent:${row.alertId}`,
          });
        }
      } else {
        await deps.prisma.$executeRaw`DELETE FROM "tickrify"."PushAlertSend" WHERE "alertId" = ${row.alertId}`.catch(() => undefined);
      }
      const latency = Math.max(0, (deps.now ? deps.now() : new Date()).getTime() - row.triggeredAt.getTime());
      deps.log('log', `[push] user=${row.userId} alert=${row.alertId} sent=${res.sent}/${res.total} status=${res.statuses.join(',') || '-'} latency_ms=${latency}`);
    } catch (err) {
      deps.log('warn', `[push] Falha best-effort alert=${row.alertId}: ${(err as Error)?.message ?? err}`);
    }
  }
  return { due, sent };
}

/** Simbolo vindo do resultado gravado: so entra no texto se parecer simbolo. */
export function readySymbol(raw: unknown): string | null {
  const symbol = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return /^[A-Z0-9][A-Z0-9:./_-]{0,23}$/.test(symbol) ? symbol : null;
}

export function renderAnalysisReadyPush(appUrl: string, analysisId: string, symbol: string | null): PushMessage {
  const params = new URLSearchParams({ utm_source: 'push', utm_campaign: 'analysis_ready' });
  return {
    title: symbol ? `Your ${symbol} analysis is ready` : 'Your analysis is ready',
    body: 'Tap to see the read and the plan.',
    url: `${appUrl.replace(/\/+$/, '')}/dashboard/analysis/${encodeURIComponent(analysisId)}?${params}`,
    tag: `analysis-${analysisId}`,
  };
}

/**
 * Uma volta do aviso de analise pronta. A reserva e o proprio UPDATE (duas
 * instancias nunca enviam o mesmo): so a que marcou `sentAt` envia. Analise que
 * falhou fica marcada sem aviso.
 */
export async function runAnalysisReadySweep(deps: {
  prisma: Pick<PrismaClient, '$queryRaw' | '$executeRaw'>;
  vapid: VapidConfig;
  appUrl: string;
  capture?: typeof captureServer;
  fetchImpl?: PushFetch;
  log(level: 'log' | 'warn', message: string): void;
}): Promise<{ sent: number }> {
  const capture = deps.capture ?? captureServer;
  await deps.prisma.$executeRaw`
    DELETE FROM "tickrify"."AnalysisReadyPush" WHERE "createdAt" < NOW() - INTERVAL '1 day'
  `;
  const ready = await deps.prisma.$queryRaw<Array<{ analysisId: string; userId: string; status: string; symbol: string | null; clerkUserId: string | null }>>`
    UPDATE "tickrify"."AnalysisReadyPush" r SET "sentAt" = NOW()
    FROM "tickrify"."Analysis" a, "tickrify"."User" u
    WHERE r."analysisId" = a."id" AND u."id" = r."userId" AND a."userId" = r."userId"
      AND r."sentAt" IS NULL AND a."status" IN ('completed', 'failed')
    RETURNING r."analysisId", r."userId", a."status",
      COALESCE(a."result"->'analysis'->>'symbol', a."result"->>'symbol') AS "symbol", u."clerkUserId"
  `;
  let sent = 0;
  for (const row of ready) {
    if (row.status !== 'completed') continue;
    try {
      const message = renderAnalysisReadyPush(deps.appUrl, row.analysisId, readySymbol(row.symbol));
      const res = await sendToUser(deps.prisma, row.userId, message, deps.vapid, { ttlSeconds: PUSH_RULES.readyTtlSeconds, fetchImpl: deps.fetchImpl });
      if (res.sent > 0) {
        sent++;
        if (row.clerkUserId) capture(row.clerkUserId, 'analysis_ready_push_sent', { analysisId: row.analysisId, devices: res.sent }, { dedupeKey: `analysis_ready_push_sent:${row.analysisId}` });
      }
      deps.log('log', `[push] pronta user=${row.userId} analysis=${row.analysisId} sent=${res.sent}/${res.total}`);
    } catch (err) {
      deps.log('warn', `[push] Falha best-effort pronta analysis=${row.analysisId}: ${(err as Error)?.message ?? err}`);
    }
  }
  return { sent };
}
