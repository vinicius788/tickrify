/**
 * Monitor de noticia da Agenda (15/12/2026). SO LE VELAS E GRAVA para a tela da
 * Agenda e os avisos; a analise nao le nada daqui. O feed do ForexFactory nao
 * traz o "actual": a direcao vem da reacao do preco, nunca de ler a noticia.
 *
 * Por evento High com ativo visivel (BTCUSDT, NAS100; ouro/forex so com
 * MONITOR_RULES.includeFx, desligado pela licenca do Twelve Data):
 * - T-10: estado "monitoring" e UM aviso (push/Telegram) para quem tem o ativo
 *   no My assets ou no Vigiando. Chave evento + pessoa.
 * - T+5: 1a vela de 5 min (somada das de 1m). Corpo >= 0,6 do range e range >=
 *   1,5x a media das 12 de 5m anteriores = leaning_buy/leaning_sell, com o nivel
 *   (maxima ou minima dela). Senao no_direction.
 * - T+6 a T+30: fechamento de 1m alem do nivel = confirmed e UM segundo aviso;
 *   fechamento alem do lado oposto antes = invalidated; passou de T+30 = expired.
 * - O lado da 1a vela forte fica em "leaning" (buy/sell) e nunca se perde, nem no
 *   expired. Confirmado ganha o resultado em +1h (resultAt1h) pelo price1h que ja
 *   e gravado da reacao medida: zero pedido de vela a mais. A reacao so e medida
 *   com a vela de +4h fechada, entao o resultado sai em evento + settleMs (result1hAt).
 *
 * Velas: BTCUSDT pela Binance e NAS100 pela Hyperliquid (fetchWindow), 1 pedido
 * por minuto por fonte para TODAS as instancias (reserva no banco pelo minuto),
 * e so de T+5 a T+30 (dentro de T-1 a T+30). Se a vela do minuto ainda nao
 * chegou, UMA 2a tentativa 5 s depois, no mesmo minuto (teto de 2 na reserva).
 * Falhou ou estourou o tempo = pula o minuto. Nunca o Twelve Data.
 *
 * Worker embutido: uma volta 3 s depois de cada minuto fechado, uma instancia por minuto, todo erro
 * contido, timeout em toda chamada. Tabelas por SQL no boot + migracao
 * 20261215120000_calendar_event_monitor.
 */
import type { PrismaClient } from '@prisma/client';
import { flagBool } from '../../common/flags/feature-flags';
import { publicUrl } from '../mail/lifecycle-email';
import { candleMarketOf, fetchWindow, type StoredCandle } from '../market/candle-store';
import { cmeOpen } from '../market/hyperliquid';
import { sendToUser, vapidConfig, type PushMessage } from '../push/web-push';
import { TELEGRAM_ALERT_FLAG, callTelegram, telegramToken } from '../telegram/telegram-alert';
import { REACTION_RULES, VISIBLE_MARKETS, measuredSymbols, storedWindow } from './agenda-reactions';

type Db = Pick<PrismaClient, '$executeRawUnsafe' | '$queryRawUnsafe'>;
type Log = (level: 'log' | 'warn', message: string) => void;

const MINUTE = 60_000;
export const MONITOR_RULES = {
  leadMin: 10,
  firstBarMin: 5,
  windowEndMin: 30,
  bodyRatio: 0.6,
  rangeMultiple: 1.5,
  priorBars: 12,
  fetchTimeoutMs: 15_000,
  /** A volta roda 3 s depois do minuto fechado; vela do minuto ainda ausente = 2a tentativa 5 s depois. */
  tickOffsetMs: 3_000,
  retryDelayMs: 5_000,
  /** Pedidos por fonte em cada minuto: o normal e a 2a tentativa. */
  maxAttemptsPerMinute: 2,
  sendTimeoutMs: 20_000,
  /** Ouro e forex: desligado ate a licenca do Twelve Data (CLAUDE.md 6.2). */
  includeFx: false,
  /** Vigiando: WATCH concluido nestes dias, sem "Esquecer". */
  watchingLookbackMs: 3 * 24 * 60 * MINUTE,
} as const;

export type MonitorStatus =
  | 'monitoring'
  | 'leaning_buy'
  | 'leaning_sell'
  | 'no_direction'
  | 'confirmed_buy'
  | 'confirmed_sell'
  | 'invalidated'
  | 'expired';

const FINAL: ReadonlySet<MonitorStatus> = new Set(['no_direction', 'confirmed_buy', 'confirmed_sell', 'invalidated', 'expired']);
export const isFinalStatus = (s: MonitorStatus) => FINAL.has(s);

/** Ativos monitorados no evento: os medidos da Agenda, so mercados visiveis; indice so com a CME aberta. */
export function monitorSymbols(currency: string, eventAt: Date, includeFx: boolean = MONITOR_RULES.includeFx): string[] {
  return measuredSymbols(currency).filter((symbol) => {
    const market = candleMarketOf(symbol)?.market;
    if (!market) return false;
    if (market === 'fx') return includeFx;
    if (!VISIBLE_MARKETS.includes(market)) return false;
    return market !== 'index' || cmeOpen(eventAt.getTime());
  });
}

/** Fonte de velas do ativo: a reserva de 1 pedido por minuto e por fonte. */
export function sourceOf(symbol: string): 'binance' | 'hyperliquid' | 'store' | null {
  const market = candleMarketOf(symbol)?.market;
  return market === 'crypto' ? 'binance' : market === 'index' ? 'hyperliquid' : market === 'fx' ? 'store' : null;
}

// ─── Decisao pelas velas (pura) ──────────────────────────────────────────────

export type Leaning = 'buy' | 'sell';

export interface Evaluation {
  status: MonitorStatus;
  /** Lado da 1a vela de 5 min forte; null sem ela. */
  leaning: Leaning | null;
  openPrice: number | null;
  barHigh: number | null;
  barLow: number | null;
  level: number | null;
  confirmedAt: Date | null;
  confirmPrice: number | null;
}

interface Bar { open: number; high: number; low: number; close: number; count: number }

function aggregate(candles: StoredCandle[]): Bar | null {
  if (!candles.length) return null;
  return {
    open: candles[0][1],
    high: Math.max(...candles.map((c) => c[2])),
    low: Math.min(...candles.map((c) => c[3])),
    close: candles[candles.length - 1][4],
    count: candles.length,
  };
}

/**
 * Estado do evento para um ativo a partir das velas de 1m ja fechadas em `nowMs`.
 * Deterministica: a mesma janela de velas da sempre o mesmo estado.
 */
export function evaluateReaction(candles: readonly StoredCandle[], eventAtMs: number, nowMs: number): Evaluation {
  const closed = new Map<number, StoredCandle>();
  for (const c of candles) {
    if (c[0] % MINUTE === 0 && c[0] + MINUTE <= nowMs && [c[1], c[2], c[3], c[4]].every(Number.isFinite)) closed.set(c[0], c);
  }
  const at = (ms: number) => closed.get(ms);
  const range = (from: number, count: number) => {
    const out: StoredCandle[] = [];
    for (let i = 0; i < count; i++) {
      const c = at(from + i * MINUTE);
      if (c) out.push(c);
    }
    return out;
  };
  const openPrice = at(eventAtMs)?.[1] ?? null;
  const end = eventAtMs + MONITOR_RULES.windowEndMin * MINUTE;
  const base: Evaluation = { status: 'monitoring', leaning: null, openPrice, barHigh: null, barLow: null, level: null, confirmedAt: null, confirmPrice: null };

  const firstEnd = eventAtMs + MONITOR_RULES.firstBarMin * MINUTE;
  if (nowMs < firstEnd) return base;
  const first = aggregate(range(eventAtMs, MONITOR_RULES.firstBarMin));
  if (!first || first.count < MONITOR_RULES.firstBarMin) return { ...base, status: nowMs >= end ? 'expired' : 'monitoring' };

  const prior: Bar[] = [];
  for (let i = MONITOR_RULES.priorBars; i >= 1; i--) {
    const bar = aggregate(range(eventAtMs - i * 5 * MINUTE, 5));
    if (bar) prior.push(bar);
  }
  const withBar = { ...base, barHigh: first.high, barLow: first.low };
  if (prior.length < MONITOR_RULES.priorBars) return { ...withBar, status: 'no_direction' };
  const avgRange = prior.reduce((s, b) => s + (b.high - b.low), 0) / prior.length;
  const barRange = first.high - first.low;
  const body = Math.abs(first.close - first.open);
  const strong = barRange > 0 && body >= MONITOR_RULES.bodyRatio * barRange && barRange >= MONITOR_RULES.rangeMultiple * avgRange;
  if (!strong || first.close === first.open) return { ...withBar, status: 'no_direction' };

  const buy = first.close > first.open;
  const level = buy ? first.high : first.low;
  const opposite = buy ? first.low : first.high;
  const leaned: Evaluation = { ...withBar, leaning: buy ? 'buy' : 'sell', level };
  for (let t = firstEnd; t < end; t += MINUTE) {
    const c = at(t);
    if (!c) continue;
    const close = c[4];
    if (buy ? close > level : close < level) {
      return { ...leaned, status: buy ? 'confirmed_buy' : 'confirmed_sell', confirmedAt: new Date(t + MINUTE), confirmPrice: close };
    }
    if (buy ? close < opposite : close > opposite) return { ...leaned, status: 'invalidated' };
  }
  return { ...leaned, status: nowMs >= end ? 'expired' : buy ? 'leaning_buy' : 'leaning_sell' };
}

// ─── Armazem ─────────────────────────────────────────────────────────────────

export const MONITOR_SQL = [
  `CREATE TABLE IF NOT EXISTS "tickrify"."CalendarEventMonitor" (
    "currency" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "eventAt" TIMESTAMPTZ NOT NULL,
    "symbol" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "openPrice" DOUBLE PRECISION,
    "barHigh" DOUBLE PRECISION,
    "barLow" DOUBLE PRECISION,
    "level" DOUBLE PRECISION,
    "confirmedAt" TIMESTAMPTZ,
    "confirmPrice" DOUBLE PRECISION,
    "price1h" DOUBLE PRECISION,
    "source" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY ("currency", "title", "eventAt", "symbol")
  )`,
  `CREATE INDEX IF NOT EXISTS "CalendarEventMonitor_eventAt_idx" ON "tickrify"."CalendarEventMonitor"("eventAt")`,
  // 16/12/2026: a tabela ja existe em producao sem a coluna. Migracao 20261216150000_calendar_monitor_leaning.
  `ALTER TABLE "tickrify"."CalendarEventMonitor" ADD COLUMN IF NOT EXISTS "leaning" TEXT`,
  `CREATE TABLE IF NOT EXISTS "tickrify"."CalendarMonitorAlert" (
    "kind" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sentAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY ("kind", "eventId", "userId")
  )`,
  `CREATE TABLE IF NOT EXISTS "tickrify"."CalendarMonitorTick" (
    "slotAt" TIMESTAMPTZ PRIMARY KEY,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS "tickrify"."CalendarMonitorFetch" (
    "source" TEXT NOT NULL,
    "slotAt" TIMESTAMPTZ NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY ("source", "slotAt")
  )`,
];

export interface MonitorEvent { currency: string; title: string; eventAt: Date }
export interface MonitorRow extends MonitorEvent, Evaluation {
  symbol: string;
  price1h: number | null;
  source: string | null;
}
export type AlertKind = 'pre' | 'confirm';

export interface MonitorStore {
  ensure(): Promise<void>;
  /** Uma instancia por minuto. */
  claimTick(slotAt: Date): Promise<boolean>;
  /** Tentativa de pedido da fonte no minuto, para todas as instancias: no maximo maxAttemptsPerMinute. */
  claimFetch(source: string, slotAt: Date): Promise<boolean>;
  highEvents(from: Date, to: Date): Promise<MonitorEvent[]>;
  rows(from: Date, to: Date): Promise<MonitorRow[]>;
  save(row: MonitorRow): Promise<void>;
  /** Preco em +1h tirado da reacao ja medida (agenda-reactions), sem pedido novo. */
  fillPrice1h(): Promise<void>;
  watchers(): Promise<Array<{ userId: string; symbol: string }>>;
  claimAlert(kind: AlertKind, eventId: string, userId: string): Promise<boolean>;
}

let tablesReady = false;
/** So para teste. */
export const resetAgendaMonitorForTest = () => { tablesReady = false; };

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export function sqlMonitorStore(db: Db): MonitorStore {
  return {
    async ensure() {
      if (tablesReady) return;
      for (const sql of MONITOR_SQL) await db.$executeRawUnsafe(sql);
      tablesReady = true;
    },
    async claimTick(slotAt) {
      const n = await db.$executeRawUnsafe(
        `INSERT INTO "tickrify"."CalendarMonitorTick" ("slotAt") VALUES ($1) ON CONFLICT ("slotAt") DO NOTHING`,
        slotAt,
      );
      if (Number(n) === 1) {
        await db.$executeRawUnsafe(`DELETE FROM "tickrify"."CalendarMonitorTick" WHERE "slotAt" < NOW() - INTERVAL '2 days'`);
        await db.$executeRawUnsafe(`DELETE FROM "tickrify"."CalendarMonitorFetch" WHERE "slotAt" < NOW() - INTERVAL '2 days'`);
      }
      return Number(n) === 1;
    },
    async claimFetch(source, slotAt) {
      const n = await db.$executeRawUnsafe(
        `INSERT INTO "tickrify"."CalendarMonitorFetch" ("source", "slotAt") VALUES ($1, $2)
         ON CONFLICT ("source", "slotAt") DO UPDATE SET "attempts" = "CalendarMonitorFetch"."attempts" + 1
         WHERE "CalendarMonitorFetch"."attempts" < $3`,
        source, slotAt, MONITOR_RULES.maxAttemptsPerMinute,
      );
      return Number(n) === 1;
    },
    async highEvents(from, to) {
      const rows = (await db.$queryRawUnsafe(
        `SELECT "currency", "title", "eventAt" FROM "tickrify"."CalendarEventArchive"
         WHERE "impact" = 'High' AND "eventAt" >= $1 AND "eventAt" <= $2 ORDER BY "eventAt" ASC`,
        from, to,
      )) as Array<{ currency: string; title: string; eventAt: Date }>;
      return rows.map((r) => ({ currency: r.currency, title: r.title, eventAt: new Date(r.eventAt) }));
    },
    async rows(from, to) {
      const rows = (await db.$queryRawUnsafe(
        `SELECT * FROM "tickrify"."CalendarEventMonitor" WHERE "eventAt" >= $1 AND "eventAt" <= $2`,
        from, to,
      )) as Array<Record<string, unknown>>;
      return rows.map(toRow);
    },
    async save(r) {
      await db.$executeRawUnsafe(
        `INSERT INTO "tickrify"."CalendarEventMonitor"
          ("currency", "title", "eventAt", "symbol", "status", "openPrice", "barHigh", "barLow", "level", "confirmedAt", "confirmPrice", "price1h", "source", "leaning")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ON CONFLICT ("currency", "title", "eventAt", "symbol") DO UPDATE SET
           "status" = EXCLUDED."status", "openPrice" = EXCLUDED."openPrice", "barHigh" = EXCLUDED."barHigh",
           "leaning" = COALESCE(EXCLUDED."leaning", "CalendarEventMonitor"."leaning"),
           "barLow" = EXCLUDED."barLow", "level" = EXCLUDED."level", "confirmedAt" = EXCLUDED."confirmedAt",
           "confirmPrice" = EXCLUDED."confirmPrice", "source" = EXCLUDED."source", "updatedAt" = NOW()`,
        r.currency, r.title, r.eventAt, r.symbol, r.status, r.openPrice, r.barHigh, r.barLow, r.level,
        r.confirmedAt, r.confirmPrice, r.price1h, r.source, r.leaning,
      );
    },
    async fillPrice1h() {
      await db.$executeRawUnsafe(
        `UPDATE "tickrify"."CalendarEventMonitor" m SET "price1h" = r."basePrice" + r."move1h", "updatedAt" = NOW()
         FROM "tickrify"."CalendarEventReaction" r
         WHERE m."price1h" IS NULL AND m."eventAt" > NOW() - INTERVAL '4 days'
           AND r."currency" = m."currency" AND r."title" = m."title" AND r."eventAt" = m."eventAt" AND r."symbol" = m."symbol"`,
      );
    },
    async watchers() {
      const rows = (await db.$queryRawUnsafe(
        `SELECT "userId", "symbol" FROM "tickrify"."UserWatchAsset"
         UNION
         SELECT a."userId", COALESCE(a."result"->'analysis'->>'symbol', a."result"->>'symbol') AS "symbol"
         FROM "tickrify"."Analysis" a
         WHERE a."status" = 'completed' AND a."createdAt" > $1 AND a."result"->>'signalState' = 'WATCH'
           AND NOT EXISTS (SELECT 1 FROM "tickrify"."WatchDismissal" d WHERE d."userId" = a."userId" AND d."analysisId" = a."id")`,
        new Date(Date.now() - MONITOR_RULES.watchingLookbackMs),
      )) as Array<{ userId: string; symbol: string | null }>;
      return rows.filter((r) => r.symbol).map((r) => ({ userId: r.userId, symbol: String(r.symbol) }));
    },
    async claimAlert(kind, eventId, userId) {
      const n = await db.$executeRawUnsafe(
        `INSERT INTO "tickrify"."CalendarMonitorAlert" ("kind", "eventId", "userId") VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        kind, eventId, userId,
      );
      return Number(n) === 1;
    },
  };
}

function toRow(r: Record<string, unknown>): MonitorRow {
  return {
    currency: String(r.currency),
    title: String(r.title),
    eventAt: new Date(r.eventAt as Date),
    symbol: String(r.symbol),
    status: r.status as MonitorStatus,
    leaning: r.leaning === 'buy' || r.leaning === 'sell' ? r.leaning : null,
    openPrice: num(r.openPrice),
    barHigh: num(r.barHigh),
    barLow: num(r.barLow),
    level: num(r.level),
    confirmedAt: r.confirmedAt ? new Date(r.confirmedAt as Date) : null,
    confirmPrice: num(r.confirmPrice),
    price1h: num(r.price1h),
    source: r.source ? String(r.source) : null,
  };
}

// ─── Velas e avisos ──────────────────────────────────────────────────────────

export type CandleReader = (symbol: string, fromMs: number, toMs: number) => Promise<StoredCandle[] | null>;
export type Notify = (userId: string, message: PushMessage) => Promise<number>;

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    timer.unref?.();
    work.then(
      (v) => { clearTimeout(timer); resolve(v); },
      () => { clearTimeout(timer); resolve(null); },
    );
  });
}

/** Cripto e indice: um fetchWindow de 1m. Ouro/forex (so com includeFx): so o armazem. */
export function defaultCandleReader(db: Db): CandleReader {
  return async (symbol, fromMs, toMs) => {
    const market = candleMarketOf(symbol)?.market;
    if (market === 'fx') {
      const candles = await withTimeout(storedWindow(db, candleMarketOf(symbol)!.key, fromMs, toMs), MONITOR_RULES.fetchTimeoutMs);
      return candles?.length ? candles : null;
    }
    if (market !== 'crypto' && market !== 'index') return null;
    const fetched = await withTimeout(fetchWindow(symbol, '1m', fromMs, toMs), MONITOR_RULES.fetchTimeoutMs);
    return fetched?.candles?.length ? fetched.candles : null;
  };
}

/** Push e Telegram, os mesmos envios dos alertas do Vigiando. Devolve quantos canais chegaram. */
export function defaultNotifier(db: Db & Pick<PrismaClient, '$queryRaw' | '$executeRaw'>): Notify {
  const vapid = vapidConfig();
  const token = telegramToken();
  return async (userId, message) => {
    let sent = 0;
    if (vapid) {
      const res = await withTimeout(sendToUser(db, userId, message, vapid, { ttlSeconds: 1800 }), MONITOR_RULES.sendTimeoutMs);
      if (res && res.sent > 0) sent++;
    }
    if (token && flagBool(TELEGRAM_ALERT_FLAG)) {
      const rows = (await db.$queryRawUnsafe(
        `SELECT "chatId" FROM "tickrify"."UserTelegram" WHERE "userId" = $1 AND "chatId" IS NOT NULL`,
        userId,
      )) as Array<{ chatId: string }>;
      if (rows[0]?.chatId) {
        const res = await callTelegram(token, 'sendMessage', {
          chat_id: rows[0].chatId,
          text: `${message.title}\n${message.body}`,
          reply_markup: { inline_keyboard: [[{ text: 'Open calendar', url: message.url }]] },
        });
        if (res.ok) sent++;
      }
    }
    return sent;
  };
}

const formatLevel = (v: number) => String(Number(v.toFixed(Math.abs(v) >= 100 ? 2 : 5)));
export const monitorEventId = (e: MonitorEvent) => `${e.currency}|${e.title}|${e.eventAt.toISOString()}`;

export function preAlertMessage(appUrl: string, e: MonitorEvent, symbols: string[], minutes: number): PushMessage {
  return {
    title: `${e.currency} ${e.title} in ${minutes} min · ${symbols.join(', ')}`,
    body: 'High-impact event. The calendar will show the direction of the price reaction.',
    url: `${appUrl}/dashboard/agenda?from=monitor`,
    tag: `agenda-pre-${monitorEventId(e)}`,
  };
}

export function confirmAlertMessage(appUrl: string, e: MonitorEvent, symbol: string, buy: boolean, level: number): PushMessage {
  return {
    title: `${e.currency} ${e.title}: ${symbol} ${buy ? 'BUY' : 'SELL'} confirmed`,
    body: `1-minute close ${buy ? 'above' : 'below'} ${formatLevel(level)}. Direction of the price reaction, not a forecast. News can spike both ways.`,
    url: `${appUrl}/dashboard/agenda?from=monitor`,
    tag: `agenda-confirm-${monitorEventId(e)}`,
  };
}

// ─── Volta ───────────────────────────────────────────────────────────────────

export interface MonitorDeps {
  store: MonitorStore;
  readCandles: CandleReader;
  notify: Notify;
  now: () => Date;
  /** Espera da 2a tentativa (o teste avanca o relogio). */
  sleep: (ms: number) => Promise<void>;
  log: Log;
  appUrl: string;
}

export interface TickResult {
  ran: boolean;
  created: number;
  updated: number;
  preAlerts: number;
  confirmAlerts: number;
  fetches: Record<string, number>;
  retries: Record<string, number>;
}

const rowKey = (r: { currency: string; title: string; eventAt: Date; symbol: string }) => `${r.currency}|${r.title}|${r.eventAt.toISOString()}|${r.symbol}`;

async function alertWatchers(
  deps: MonitorDeps,
  kind: AlertKind,
  event: MonitorEvent,
  symbols: string[],
  message: PushMessage,
): Promise<number> {
  const keys = new Set(symbols);
  const users = new Set<string>();
  for (const w of await deps.store.watchers()) {
    const key = candleMarketOf(w.symbol)?.key;
    if (key && keys.has(key)) users.add(w.userId);
  }
  let sent = 0;
  for (const userId of users) {
    try {
      if (!(await deps.store.claimAlert(kind, monitorEventId(event), userId))) continue;
      sent += (await deps.notify(userId, message)) > 0 ? 1 : 0;
    } catch (err) {
      deps.log('warn', `[agenda-monitor] aviso ${kind} user=${userId}: ${(err as Error)?.message ?? err}`);
    }
  }
  return sent;
}

/** Uma volta por minuto. Nunca lanca. */
export async function runAgendaMonitorTick(deps: MonitorDeps): Promise<TickResult> {
  const out: TickResult = { ran: false, created: 0, updated: 0, preAlerts: 0, confirmAlerts: 0, fetches: {}, retries: {} };
  const nowMs = deps.now().getTime();
  const slot = Math.floor(nowMs / MINUTE) * MINUTE;
  const { leadMin, firstBarMin, windowEndMin } = MONITOR_RULES;
  try {
    await deps.store.ensure();
    if (!(await deps.store.claimTick(new Date(slot)))) return out;
    out.ran = true;
    const from = new Date(slot - (windowEndMin + 1) * MINUTE);
    const to = new Date(slot + leadMin * MINUTE);
    const events = await deps.store.highEvents(from, to);
    // Linhas de ate 6h atras: worker parado no meio da janela ainda fecha em "expired".
    const rows = new Map((await deps.store.rows(new Date(slot - 6 * 60 * MINUTE), to)).map((r) => [rowKey(r), r]));

    for (const e of events) {
      const at = e.eventAt.getTime();
      const rel = slot - at;
      const symbols = monitorSymbols(e.currency, e.eventAt);
      if (!symbols.length || rel < -leadMin * MINUTE || rel > windowEndMin * MINUTE) continue;
      for (const symbol of symbols) {
        const key = rowKey({ ...e, symbol });
        if (rows.has(key)) continue;
        const row: MonitorRow = {
          ...e, symbol, status: 'monitoring', leaning: null, openPrice: null, barHigh: null, barLow: null, level: null,
          confirmedAt: null, confirmPrice: null, price1h: null, source: sourceOf(symbol),
        };
        await deps.store.save(row);
        rows.set(key, row);
        out.created++;
      }
      if (rel < 0) {
        const minutes = Math.max(1, Math.round((at - nowMs) / MINUTE));
        out.preAlerts += await alertWatchers(deps, 'pre', e, symbols, preAlertMessage(deps.appUrl, e, symbols, minutes));
      }
    }

    // Linhas abertas por ativo: um pedido por fonte cobre todos os eventos do minuto.
    const open = [...rows.values()].filter((r) => !isFinalStatus(r.status));
    const bySymbol = new Map<string, MonitorRow[]>();
    for (const r of open) {
      const rel = slot - r.eventAt.getTime();
      if (rel > windowEndMin * MINUTE) {
        await deps.store.save({ ...r, status: 'expired' });
        out.updated++;
        continue;
      }
      if (rel < firstBarMin * MINUTE) continue;
      bySymbol.set(r.symbol, [...(bySymbol.get(r.symbol) ?? []), r]);
    }
    for (const [symbol, list] of bySymbol) {
      const source = sourceOf(symbol);
      if (!source || !(await deps.store.claimFetch(source, new Date(slot)))) continue;
      out.fetches[source] = (out.fetches[source] ?? 0) + 1;
      const earliest = Math.min(...list.map((r) => r.eventAt.getTime()));
      const from = earliest - MONITOR_RULES.priorBars * 5 * MINUTE;
      let candles = await deps.readCandles(symbol, from, nowMs).catch(() => null);
      if (!candles) continue;
      let evalMs = nowMs;
      // A vela que fechou no inicio deste minuto ainda nao chegou: uma 2a tentativa, no mesmo minuto.
      if (!candles.some((c) => c[0] === slot - MINUTE)) {
        await deps.sleep(MONITOR_RULES.retryDelayMs);
        evalMs = deps.now().getTime();
        if (Math.floor(evalMs / MINUTE) * MINUTE === slot && (await deps.store.claimFetch(source, new Date(slot)))) {
          out.retries[source] = (out.retries[source] ?? 0) + 1;
          const again = await deps.readCandles(symbol, from, evalMs).catch(() => null);
          if (again) candles = again;
        }
      }
      for (const r of list) {
        const ev = evaluateReaction(candles, r.eventAt.getTime(), evalMs);
        const changed = ev.status !== r.status || ev.openPrice !== r.openPrice || ev.level !== r.level;
        if (!changed) continue;
        await deps.store.save({ ...r, ...ev });
        out.updated++;
        if ((ev.status === 'confirmed_buy' || ev.status === 'confirmed_sell') && ev.level !== null) {
          const message = confirmAlertMessage(deps.appUrl, r, symbol, ev.status === 'confirmed_buy', ev.level);
          out.confirmAlerts += await alertWatchers(deps, 'confirm', r, [symbol], message);
        }
      }
    }

    await deps.store.fillPrice1h();
    if (events.length || open.length) {
      deps.log('log', `[agenda-monitor] volta: eventos=${events.length} novas=${out.created} mudaram=${out.updated} avisos=${out.preAlerts}/${out.confirmAlerts} pedidos=${JSON.stringify(out.fetches)} 2a=${JSON.stringify(out.retries)}`);
    }
  } catch (err) {
    deps.log('warn', `[agenda-monitor] volta falhou: ${(err as Error)?.message ?? err}`);
  }
  return out;
}

/** Liga o job no worker embutido: uma volta por minuto, 3 s depois do minuto fechado, uma por vez. */
export function startAgendaMonitor(opts: { db: Db & Pick<PrismaClient, '$queryRaw' | '$executeRaw'>; log: Log }): void {
  const deps: MonitorDeps = {
    store: sqlMonitorStore(opts.db),
    readCandles: defaultCandleReader(opts.db),
    notify: defaultNotifier(opts.db),
    now: () => new Date(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.()),
    log: opts.log,
    appUrl: publicUrl(process.env.FRONTEND_URL, 'https://tickrify.com'),
  };
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runAgendaMonitorTick(deps);
    } finally {
      running = false;
    }
  };
  const delay = MINUTE - (Date.now() % MINUTE) + MONITOR_RULES.tickOffsetMs;
  setTimeout(() => {
    void tick();
    setInterval(() => void tick(), MINUTE).unref();
  }, delay).unref();
}

// ─── Leitura para a Agenda (so banco, nunca vela) ────────────────────────────

export interface Result1h {
  /** Variacao do nivel de confirmacao ao preco em +1h, a favor do lado do sinal (negativo = contra). */
  points: number;
  pct: number;
  favorable: boolean;
}

export interface MonitorView {
  symbol: string;
  status: MonitorStatus;
  leaning: Leaning | null;
  level: number | null;
  openPrice: number | null;
  confirmedAt: string | null;
  /** So confirmado com o preco em +1h ja gravado; senao null. */
  result1h: Result1h | null;
  /**
   * Confirmado ainda sem resultado: hora em que ele sai. O price1h so chega com a
   * reacao medida, que espera a vela de +4h (REACTION_RULES.settleMs). Senao null.
   */
  result1hAt: string | null;
}

const round = (v: number, digits: number) => Number(v.toFixed(digits));

/** Resultado em +1h do confirmado, so com o que ja esta gravado (level e price1h). */
export function resultAt1h(r: Pick<MonitorRow, 'status' | 'level' | 'price1h'>): Result1h | null {
  const side = r.status === 'confirmed_buy' ? 1 : r.status === 'confirmed_sell' ? -1 : 0;
  if (!side || r.level === null || r.price1h === null || !(r.level > 0) || !Number.isFinite(r.price1h)) return null;
  const move = (r.price1h - r.level) * side;
  return { points: round(move, Math.abs(r.level) >= 100 ? 2 : 5), pct: round((move / r.level) * 100, 2), favorable: move >= 0 };
}

/** Resultado em +1h e, enquanto ele nao sai, a hora em que sai (evento + settleMs da reacao). */
export function result1hFields(r: Pick<MonitorRow, 'status' | 'level' | 'price1h' | 'eventAt'>): Pick<MonitorView, 'result1h' | 'result1hAt'> {
  const result1h = resultAt1h(r);
  const confirmed = r.status === 'confirmed_buy' || r.status === 'confirmed_sell';
  return {
    result1h,
    result1hAt: confirmed && !result1h ? new Date(r.eventAt.getTime() + REACTION_RULES.settleMs).toISOString() : null,
  };
}

/** Linhas do monitor dos eventos pedidos, so ativos monitoraveis. Tabela ausente ou erro = vazio. */
export async function loadMonitor(db: Db, events: Array<{ currency: string; title: string; eventAt: string }>): Promise<Map<string, MonitorView[]>> {
  const out = new Map<string, MonitorView[]>();
  if (!events.length) return out;
  try {
    const rows = (await db.$queryRawUnsafe(
      `SELECT m.* FROM "tickrify"."CalendarEventMonitor" m
       JOIN unnest($1::text[], $2::text[], $3::timestamptz[]) AS e(c, t, a) ON m."currency" = e.c AND m."title" = e.t AND m."eventAt" = e.a`,
      events.map((e) => e.currency), events.map((e) => e.title), events.map((e) => e.eventAt),
    )) as Array<Record<string, unknown>>;
    for (const raw of rows) {
      const r = toRow(raw);
      if (!monitorSymbols(r.currency, r.eventAt).includes(r.symbol)) continue;
      const id = monitorEventId(r);
      out.set(id, [...(out.get(id) ?? []), {
        symbol: r.symbol, status: r.status, leaning: r.leaning, level: r.level, openPrice: r.openPrice,
        confirmedAt: r.confirmedAt ? r.confirmedAt.toISOString() : null,
        ...result1hFields(r),
      }]);
    }
  } catch {
    /* tabela ainda nao existe: sem monitor */
  }
  return out;
}

export interface LiveEvent {
  id: string;
  currency: string;
  title: string;
  eventAt: string;
  symbols: string[];
  monitor: MonitorView[];
}

/** GET /calendar/live: eventos High entre T-10 e T+30, lidos so do banco. */
export async function buildAgendaLive(db: Db, now: Date): Promise<{ generatedAt: string; events: LiveEvent[] }> {
  let events: MonitorEvent[] = [];
  try {
    events = await sqlMonitorStore(db).highEvents(
      new Date(now.getTime() - MONITOR_RULES.windowEndMin * MINUTE),
      new Date(now.getTime() + MONITOR_RULES.leadMin * MINUTE),
    );
  } catch {
    events = [];
  }
  const withSymbols = events
    .map((e) => ({ e, symbols: monitorSymbols(e.currency, e.eventAt) }))
    .filter((x) => x.symbols.length > 0);
  const monitor = await loadMonitor(db, withSymbols.map(({ e }) => ({ currency: e.currency, title: e.title, eventAt: e.eventAt.toISOString() })));
  return {
    generatedAt: now.toISOString(),
    events: withSymbols.map(({ e, symbols }) => {
      const id = monitorEventId(e);
      return { id, currency: e.currency, title: e.title, eventAt: e.eventAt.toISOString(), symbols, monitor: monitor.get(id) ?? [] };
    }),
  };
}
