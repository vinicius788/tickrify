/**
 * Reacao do preco aos eventos High (Agenda, 10/12/2026). SO MEDE E GRAVA para a
 * tela da Agenda; a analise nao le. Para cada evento High ja passado do
 * CalendarEventArchive, mede XAUUSD, EURUSD, o par da moeda (e, em evento de
 * USD, BTCUSDT e NAS100) em +5 min, +1h e +4h, em pontos e em %.
 *
 * Velas: NUNCA o Twelve Data (decisao do dono). Ouro e forex so com velas ja
 * guardadas no MarketCandle (leitura direta, sem buscar); cripto pela Binance e
 * indice pela Hyperliquid (fontes gratis sem cota) via `fetchWindow`. Faltou
 * vela = nao grava, tenta na volta seguinte enquanto o evento tiver ate 3 dias.
 *
 * Licenca do Twelve Data (CLAUDE.md 6.2): medicao de ouro, prata e forex e
 * gravada mas NAO sai na tela; so cripto e indice aparecem (VISIBLE_MARKETS).
 *
 * Worker embutido: uma volta por vez, uma instancia por janela de 15 min
 * (reserva pela chave da janela), todo erro contido, timeout em toda chamada.
 * Tabelas por SQL no boot + migracao 20261210120000_calendar_event_reaction.
 */
import type { PrismaClient } from '@prisma/client';
import { candleMarketOf, fetchWindow, type CandleMarket, type StoredCandle } from '../market/candle-store';

type Db = Pick<PrismaClient, '$executeRawUnsafe' | '$queryRawUnsafe'>;
type Log = (level: 'log' | 'warn', message: string) => void;

const MINUTE = 60_000;
export const REACTION_RULES = {
  horizonsMin: [5, 60, 240] as const,
  /** Vela que fecha em +4h precisa estar fechada; folga de 5 min. */
  settleMs: (240 + 5) * MINUTE,
  /** Depois disso o armazem (500 velas) ja nao cobre: desiste. */
  maxAgeMs: 3 * 24 * 60 * MINUTE,
  /** Pedidos externos (Binance/Hyperliquid) por volta. */
  maxFetchesPerVolta: 20,
  /** Pedidos de indice (Hyperliquid) por volta, dentro dos 20: o peso por minuto e da analise. */
  maxIndexFetchesPerVolta: 3,
  fetchTimeoutMs: 20_000,
  tickMs: 15 * MINUTE,
  firstTickMs: 21 * MINUTE,
  /** Tempos tentados, do mais fino: o evento e o horizonte precisam cair na grade. */
  timeframes: [['1m', MINUTE], ['5m', 5 * MINUTE], ['15m', 15 * MINUTE]] as const,
  /** Linha "nas ultimas N vezes" so com isto de medicoes do mesmo evento. */
  minHistory: 3,
} as const;

/** Mercados que a tela mostra. Ouro/forex ('fx') entram quando o dono liberar a licenca. */
export const VISIBLE_MARKETS: readonly CandleMarket[] = ['crypto', 'index'];
export const isVisibleSymbol = (symbol: string) => {
  const m = candleMarketOf(symbol)?.market;
  return Boolean(m && VISIBLE_MARKETS.includes(m));
};

const PAIR_OF: Record<string, string> = {
  GBP: 'GBPUSD', JPY: 'USDJPY', CHF: 'USDCHF', AUD: 'AUDUSD', NZD: 'NZDUSD', CAD: 'USDCAD',
};

/** Ativos medidos por evento: ouro, EURUSD, o par da moeda; USD tambem cripto e indice. */
export function measuredSymbols(currency: string): string[] {
  const list = ['XAUUSD', 'EURUSD'];
  if (PAIR_OF[currency]) list.push(PAIR_OF[currency]);
  if (currency === 'USD') list.push('BTCUSDT', 'NAS100');
  return list;
}

export const REACTION_SQL = [
  `CREATE TABLE IF NOT EXISTS "tickrify"."CalendarEventReaction" (
    "currency" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "eventAt" TIMESTAMPTZ NOT NULL,
    "symbol" TEXT NOT NULL,
    "basePrice" DOUBLE PRECISION NOT NULL,
    "move5m" DOUBLE PRECISION NOT NULL,
    "move1h" DOUBLE PRECISION NOT NULL,
    "move4h" DOUBLE PRECISION NOT NULL,
    "pct5m" DOUBLE PRECISION NOT NULL,
    "pct1h" DOUBLE PRECISION NOT NULL,
    "pct4h" DOUBLE PRECISION NOT NULL,
    "timeframe" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "measuredAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY ("currency", "title", "eventAt", "symbol")
  )`,
  `CREATE INDEX IF NOT EXISTS "CalendarEventReaction_title_idx" ON "tickrify"."CalendarEventReaction"("currency", "title")`,
  `CREATE TABLE IF NOT EXISTS "tickrify"."CalendarReactionVolta" (
    "slotAt" TIMESTAMPTZ PRIMARY KEY,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
];

let tablesReady = false;
/** So para teste. */
export const resetAgendaReactionsForTest = () => { tablesReady = false; };

async function ensureTables(db: Db): Promise<void> {
  if (tablesReady) return;
  for (const sql of REACTION_SQL) await db.$executeRawUnsafe(sql);
  tablesReady = true;
}

// ─── Calculo ────────────────────────────────────────────────────────────────

export interface Reaction {
  basePrice: number;
  move5m: number; move1h: number; move4h: number;
  pct5m: number; pct1h: number; pct4h: number;
  timeframe: string;
}

/**
 * Variacao a partir da abertura da vela do horario do evento ate o fechamento
 * da vela que termina em +5 min, +1h e +4h. Usa o tempo mais fino em que o
 * evento cai na grade e as tres velas existem; faltou qualquer uma = null.
 */
export function computeReaction(candles: readonly StoredCandle[], eventAtMs: number): Reaction | null {
  const byOpen = new Map<number, StoredCandle>();
  for (const c of candles) byOpen.set(c[0], c);
  for (const [tf, step] of REACTION_RULES.timeframes) {
    if (eventAtMs % step !== 0) continue;
    const base = byOpen.get(eventAtMs);
    if (!base || !(base[1] > 0)) continue;
    const ends = REACTION_RULES.horizonsMin.map((h) => (h * MINUTE) % step === 0 ? byOpen.get(eventAtMs + h * MINUTE - step) : undefined);
    if (ends.some((c) => !c || !Number.isFinite(c[4]))) continue;
    const open = base[1];
    const [m5, m1h, m4h] = ends.map((c) => (c as StoredCandle)[4] - open);
    const pct = (m: number) => (m / open) * 100;
    return { basePrice: open, move5m: m5, move1h: m1h, move4h: m4h, pct5m: pct(m5), pct1h: pct(m1h), pct4h: pct(m4h), timeframe: tf };
  }
  return null;
}

// ─── Velas (so leitura) ─────────────────────────────────────────────────────

/** Ouro/forex: so o que ja esta guardado no armazem. Leitura direta, nunca busca. */
export async function storedWindow(db: Db, key: string, fromMs: number, toMs: number): Promise<StoredCandle[]> {
  const out: StoredCandle[] = [];
  for (const [tf] of REACTION_RULES.timeframes) {
    const rows = (await db.$queryRawUnsafe(
      `SELECT "openTime", "open", "high", "low", "close" FROM "tickrify"."MarketCandle"
       WHERE "symbol" = $1 AND "timeframe" = $2 AND "openTime" >= $3::timestamp(3) AND "openTime" <= $4::timestamp(3)
       ORDER BY "openTime" ASC`,
      key, tf, new Date(fromMs).toISOString(), new Date(toMs).toISOString(),
    )) as { openTime: Date; open: number; high: number; low: number; close: number }[];
    if (rows.length) return rows.map((r) => [new Date(r.openTime).getTime(), r.open, r.high, r.low, r.close, 0]);
  }
  return out;
}

export type WindowReader = (symbol: string, fromMs: number, toMs: number) => Promise<{ candles: StoredCandle[]; source: string; external: boolean } | null>;

/** Cripto e indice pela fonte gratis (1m); ouro e forex so do armazem. B3 e sem fonte: nada. */
export function defaultWindowReader(db: Db): WindowReader {
  return async (symbol, fromMs, toMs) => {
    const pair = candleMarketOf(symbol);
    if (!pair) return null;
    if (pair.market === 'fx') {
      const candles = await storedWindow(db, pair.key, fromMs, toMs);
      return candles.length ? { candles, source: 'store', external: false } : null;
    }
    if (pair.market !== 'crypto' && pair.market !== 'index') return null;
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), REACTION_RULES.fetchTimeoutMs).unref?.());
    const fetched = await Promise.race([fetchWindow(symbol, '1m', fromMs, toMs), timeout]);
    return fetched?.candles?.length ? { candles: fetched.candles, source: fetched.source ?? pair.market, external: true } : null;
  };
}

// ─── Volta ───────────────────────────────────────────────────────────────────

export interface ReactionDeps {
  db: Db;
  readWindow: WindowReader;
  now: () => Date;
  log: Log;
}

async function claimSlot(db: Db, slotAt: Date): Promise<boolean> {
  const inserted = await db.$executeRawUnsafe(
    `INSERT INTO "tickrify"."CalendarReactionVolta" ("slotAt") VALUES ($1) ON CONFLICT ("slotAt") DO NOTHING`,
    slotAt,
  );
  return Number(inserted) === 1;
}

export const INSERT_REACTION_SQL = `INSERT INTO "tickrify"."CalendarEventReaction"
  ("currency", "title", "eventAt", "symbol", "basePrice", "move5m", "move1h", "move4h", "pct5m", "pct1h", "pct4h", "timeframe", "source")
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
  ON CONFLICT ("currency", "title", "eventAt", "symbol") DO NOTHING`;

/** Uma volta. Nunca lanca. */
export async function runAgendaReactionVolta(deps: ReactionDeps): Promise<{ ran: boolean; measured: number; missing: number; fetches: number; indexFetches: number }> {
  const out = { ran: false, measured: 0, missing: 0, fetches: 0, indexFetches: 0 };
  const now = deps.now();
  try {
    await ensureTables(deps.db);
    const slotAt = new Date(Math.floor(now.getTime() / REACTION_RULES.tickMs) * REACTION_RULES.tickMs);
    if (!(await claimSlot(deps.db, slotAt))) return out;
    out.ran = true;
    await deps.db.$executeRawUnsafe(`DELETE FROM "tickrify"."CalendarReactionVolta" WHERE "slotAt" < NOW() - INTERVAL '7 days'`);

    const events = (await deps.db.$queryRawUnsafe(
      `SELECT "currency", "title", "eventAt" FROM "tickrify"."CalendarEventArchive"
       WHERE "impact" = 'High' AND "eventAt" <= $1 AND "eventAt" >= $2 ORDER BY "eventAt" ASC`,
      new Date(now.getTime() - REACTION_RULES.settleMs), new Date(now.getTime() - REACTION_RULES.maxAgeMs),
    )) as { currency: string; title: string; eventAt: Date }[];
    const done = (await deps.db.$queryRawUnsafe(
      `SELECT "currency", "title", "eventAt", "symbol" FROM "tickrify"."CalendarEventReaction" WHERE "eventAt" >= $1`,
      new Date(now.getTime() - REACTION_RULES.maxAgeMs),
    )) as { currency: string; title: string; eventAt: Date; symbol: string }[];
    const doneKeys = new Set(done.map((r) => `${r.currency}|${r.title}|${new Date(r.eventAt).toISOString()}|${r.symbol}`));

    for (const e of events) {
      const at = new Date(e.eventAt).getTime();
      for (const symbol of measuredSymbols(e.currency)) {
        if (doneKeys.has(`${e.currency}|${e.title}|${new Date(at).toISOString()}|${symbol}`)) continue;
        const market = candleMarketOf(symbol)?.market;
        const external = market !== 'fx';
        const index = market === 'index';
        if (external && out.fetches >= REACTION_RULES.maxFetchesPerVolta) { out.missing += 1; continue; }
        if (index && out.indexFetches >= REACTION_RULES.maxIndexFetchesPerVolta) { out.missing += 1; continue; }
        try {
          if (external) out.fetches += 1;
          if (index) out.indexFetches += 1;
          const win = await deps.readWindow(symbol, at - 15 * MINUTE, at + 240 * MINUTE + 15 * MINUTE);
          const reaction = win ? computeReaction(win.candles, at) : null;
          if (!reaction || !win) { out.missing += 1; continue; }
          await deps.db.$executeRawUnsafe(
            INSERT_REACTION_SQL,
            e.currency, e.title, new Date(at), symbol, reaction.basePrice,
            reaction.move5m, reaction.move1h, reaction.move4h, reaction.pct5m, reaction.pct1h, reaction.pct4h,
            reaction.timeframe, win.source,
          );
          out.measured += 1;
        } catch (err) {
          out.missing += 1;
          deps.log('warn', `[agenda] ${symbol} ${e.currency} ${e.title}: ${(err as Error)?.message ?? err}`);
        }
      }
    }
    deps.log('log', `[agenda] volta: eventos=${events.length} medidas=${out.measured} faltando=${out.missing} pedidos=${out.fetches} indice=${out.indexFetches}`);
  } catch (err) {
    deps.log('warn', `[agenda] volta falhou: ${(err as Error)?.message ?? err}`);
  }
  return out;
}

/** Liga o job no worker embutido. Uma volta por vez. */
export function startAgendaReactions(opts: { db: Db; log: Log }): void {
  const deps: ReactionDeps = { db: opts.db, readWindow: defaultWindowReader(opts.db), now: () => new Date(), log: opts.log };
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runAgendaReactionVolta(deps);
    } finally {
      running = false;
    }
  };
  setTimeout(() => {
    void tick();
    setInterval(() => void tick(), REACTION_RULES.tickMs).unref();
  }, REACTION_RULES.firstTickMs).unref();
}

// ─── Leitura para a Agenda ──────────────────────────────────────────────────

export interface ReactionView { symbol: string; move5m: number; move1h: number; move4h: number; pct1h: number }
export interface HistoryView { symbol: string; n: number; avgAbs1h: number; maxAbs1h: number }

/**
 * Medicoes dos eventos pedidos (so mercados visiveis) e o historico do mesmo
 * evento (moeda + titulo) antes de `before`, so com n >= minHistory.
 * Tabela ainda inexistente ou erro = vazio (a tela nao inventa numero).
 */
export async function loadReactions(
  db: Db,
  events: { currency: string; title: string; eventAt: string }[],
  before: Date,
): Promise<{ measured: Map<string, ReactionView[]>; history: Map<string, HistoryView[]> }> {
  const measured = new Map<string, ReactionView[]>();
  const history = new Map<string, HistoryView[]>();
  if (!events.length) return { measured, history };
  try {
    const rows = (await db.$queryRawUnsafe(
      `SELECT r."currency", r."title", r."eventAt", r."symbol", r."move5m", r."move1h", r."move4h", r."pct1h"
       FROM "tickrify"."CalendarEventReaction" r
       JOIN unnest($1::text[], $2::text[], $3::timestamptz[]) AS e(c, t, a) ON r."currency" = e.c AND r."title" = e.t AND r."eventAt" = e.a`,
      events.map((e) => e.currency), events.map((e) => e.title), events.map((e) => e.eventAt),
    )) as { currency: string; title: string; eventAt: Date; symbol: string; move5m: number; move1h: number; move4h: number; pct1h: number }[];
    for (const r of rows) {
      if (!isVisibleSymbol(r.symbol)) continue;
      const key = `${r.currency}|${r.title}|${new Date(r.eventAt).toISOString()}`;
      const list = measured.get(key) ?? [];
      list.push({ symbol: r.symbol, move5m: r.move5m, move1h: r.move1h, move4h: r.move4h, pct1h: r.pct1h });
      measured.set(key, list);
    }
    const pairs = [...new Map(events.map((e) => [`${e.currency}|${e.title}`, e])).values()];
    const hist = (await db.$queryRawUnsafe(
      `SELECT r."currency", r."title", r."symbol", COUNT(*)::int AS n,
              AVG(ABS(r."move1h"))::float8 AS "avgAbs1h", MAX(ABS(r."move1h"))::float8 AS "maxAbs1h"
       FROM "tickrify"."CalendarEventReaction" r
       JOIN unnest($1::text[], $2::text[]) AS e(c, t) ON r."currency" = e.c AND r."title" = e.t
       WHERE r."eventAt" < $3
       GROUP BY r."currency", r."title", r."symbol"`,
      pairs.map((e) => e.currency), pairs.map((e) => e.title), before,
    )) as { currency: string; title: string; symbol: string; n: number; avgAbs1h: number; maxAbs1h: number }[];
    for (const h of hist) {
      if (!isVisibleSymbol(h.symbol) || Number(h.n) < REACTION_RULES.minHistory) continue;
      const key = `${h.currency}|${h.title}`;
      const list = history.get(key) ?? [];
      list.push({ symbol: h.symbol, n: Number(h.n), avgAbs1h: Number(h.avgAbs1h), maxAbs1h: Number(h.maxAbs1h) });
      history.set(key, list);
    }
  } catch {
    /* tabela ainda nao existe: sem medicao */
  }
  return { measured, history };
}
