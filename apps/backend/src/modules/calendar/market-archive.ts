/**
 * Arquivo de noticias e calendario (07/12/2026). SO GRAVA: nada da analise le
 * estas tabelas. Serve para medir depois, cruzando pelo horario com o
 * AnalysisTrack, se analise feita perto de evento High ou com manchete ruim
 * perde mais.
 *
 * - CalendarEventArchive: todo evento que o EconomicCalendarService ja devolve
 *   (High/Medium), lido so pelo metodo publico, numa instancia propria (cache
 *   separado do adapter). Chave moeda + titulo + horario.
 * - MarketBriefing: de hora em hora, manchetes da ultima hora pelo GDELT DOC 2.0
 *   por classe e UMA chamada ao Haiku 5.5 (o modelo mais barato em uso) que
 *   classifica o risco so pelas manchetes recebidas. Sem manchete, sem chave,
 *   teto de custo ou erro = risco null com motivo, nunca "normal".
 *
 * Roda no worker embutido: uma volta por vez, uma instancia por hora (reserva
 * pela chave da hora), todo erro contido, timeout em toda chamada de rede.
 * Tabelas por SQL no boot + migracao 20261207180000_market_archive, fora do
 * schema.prisma. GDELT exige citar a fonte (gdeltproject.org) ao usar os dados.
 */
import type { PrismaClient } from '@prisma/client';
import { computeCost } from '../ai/model-cost';
import { EconomicCalendarService, type CalendarQueryResult } from './calendar.service';

type Db = Pick<PrismaClient, '$executeRawUnsafe' | '$queryRawUnsafe'>;
type Log = (level: 'log' | 'warn', message: string) => void;
type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export const BRIEFING_CLASSES = ['crypto', 'us_equities', 'usd_gold'] as const;
export type BriefingClass = (typeof BRIEFING_CLASSES)[number];
export type BriefingRisk = 'high' | 'normal' | 'low';

export const ARCHIVE_RULES = {
  model: 'claude-haiku-5-5',
  maxOutputTokens: 500,
  networkTimeoutMs: 20_000,
  /** GDELT pede no maximo 1 pedido a cada 5 s; folga de 2 s. */
  gdeltSpacingMs: 7_000,
  maxHeadlines: 5,
  /** Uma chamada por hora custa ~US$ 0,0002; o teto corta muito antes de pesar. */
  dailyCostCapUsd: 0.02,
  /** Pior caso de uma chamada (2k de entrada + saida cheia), para nao passar do teto. */
  worstCallUsd: (2_000 * 0.1 + 500 * 0.5) / 1_000_000,
  tickMs: 10 * 60 * 1000,
  firstTickMs: 16 * 60 * 1000,
} as const;

/** Consulta por classe, em ingles (ORs entre parenteses, como o GDELT pede). */
export const GDELT_QUERIES: Record<BriefingClass, string> = {
  crypto: '(bitcoin OR crypto OR cryptocurrency OR ethereum)',
  us_equities: '(nasdaq OR "s&p 500" OR nvidia OR "ai stocks" OR "federal reserve" OR "treasury yields")',
  usd_gold: '("us dollar" OR "dollar index" OR "gold price" OR "gold prices" OR "federal reserve")',
};

/** Pares que cobrem as moedas do calendario (USD, EUR, GBP, JPY, CHF, AUD, NZD, CAD). */
const CALENDAR_SYMBOLS = ['EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'AUDUSD', 'NZDUSD', 'USDCAD'];

export const MARKET_ARCHIVE_SQL = [
  `CREATE TABLE IF NOT EXISTS "tickrify"."CalendarEventArchive" (
    "currency" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "eventAt" TIMESTAMPTZ NOT NULL,
    "impact" TEXT NOT NULL,
    "forecast" TEXT,
    "previous" TEXT,
    "firstSeenAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "lastSeenAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY ("currency", "title", "eventAt")
  )`,
  `CREATE INDEX IF NOT EXISTS "CalendarEventArchive_eventAt_idx" ON "tickrify"."CalendarEventArchive"("eventAt")`,
  `CREATE TABLE IF NOT EXISTS "tickrify"."MarketBriefing" (
    "hourAt" TIMESTAMPTZ NOT NULL,
    "assetClass" TEXT NOT NULL,
    "risk" TEXT,
    "reason" TEXT,
    "summary" TEXT,
    "headlines" JSONB NOT NULL DEFAULT '[]',
    "model" TEXT,
    "costUsd" DOUBLE PRECISION,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY ("hourAt", "assetClass")
  )`,
];

let tablesReady = false;
/** So para teste. */
export const resetMarketArchiveForTest = () => { tablesReady = false; };

async function ensureTables(db: Db): Promise<void> {
  if (tablesReady) return;
  for (const sql of MARKET_ARCHIVE_SQL) await db.$executeRawUnsafe(sql);
  tablesReady = true;
}

// ─── Calendario ──────────────────────────────────────────────────────────────

export interface ArchivedEvent {
  currency: string;
  title: string;
  eventAt: Date;
  impact: string;
  forecast: string | null;
  previous: string | null;
}

type CalendarReader = Pick<EconomicCalendarService, 'getEventsForSymbol'>;

/** Eventos da semana do feed, sem repetir (o mesmo evento de USD volta em todo par). */
export async function readCalendarWeek(calendar: CalendarReader, now: Date): Promise<{ events: ArchivedEvent[]; degraded: boolean }> {
  // Referencia no minuto cheio: eventAt = referencia + minutesUntil sai exato.
  const ref = new Date(Math.floor(now.getTime() / 60_000) * 60_000 - 7 * 24 * 60 * 60 * 1000);
  const byKey = new Map<string, ArchivedEvent>();
  let degraded = false;
  for (const symbol of CALENDAR_SYMBOLS) {
    const result: CalendarQueryResult = await calendar.getEventsForSymbol(symbol, ref, 14 * 24);
    degraded ||= result.degraded;
    for (const e of result.events) {
      if (typeof e.minutesUntil !== 'number' || !e.title || !e.country) continue;
      const eventAt = new Date(ref.getTime() + e.minutesUntil * 60_000);
      const key = `${e.country}|${e.title}|${eventAt.toISOString()}`;
      byKey.set(key, {
        currency: e.country,
        title: e.title,
        eventAt,
        impact: e.impact,
        forecast: e.forecast?.trim() || null,
        previous: e.previous?.trim() || null,
      });
    }
  }
  return { events: [...byKey.values()], degraded };
}

export const UPSERT_EVENT_SQL = `INSERT INTO "tickrify"."CalendarEventArchive"
  ("currency", "title", "eventAt", "impact", "forecast", "previous")
  VALUES ($1, $2, $3, $4, $5, $6)
  ON CONFLICT ("currency", "title", "eventAt") DO UPDATE SET
    "impact" = EXCLUDED."impact",
    "forecast" = COALESCE(EXCLUDED."forecast", "CalendarEventArchive"."forecast"),
    "previous" = COALESCE(EXCLUDED."previous", "CalendarEventArchive"."previous"),
    "lastSeenAt" = NOW()`;

export async function archiveCalendar(db: Db, calendar: CalendarReader, now: Date): Promise<{ events: number; degraded: boolean }> {
  const { events, degraded } = await readCalendarWeek(calendar, now);
  for (const e of events) {
    await db.$executeRawUnsafe(UPSERT_EVENT_SQL, e.currency, e.title, e.eventAt, e.impact, e.forecast, e.previous);
  }
  return { events: events.length, degraded };
}

// ─── Manchetes (GDELT DOC 2.0) ───────────────────────────────────────────────

export interface Headline {
  title: string;
  source: string;
  url: string;
  seenAt: string;
}

export type HeadlineResult = { headlines: Headline[] } | { error: string };

/** "20261207T143000Z" -> ISO. */
function parseSeenDate(value: unknown): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(String(value ?? ''));
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z` : null;
}

export function gdeltUrl(cls: BriefingClass): string {
  const params = new URLSearchParams({
    query: `${GDELT_QUERIES[cls]} sourcelang:english`,
    mode: 'artlist',
    format: 'json',
    timespan: '60min',
    maxrecords: '20',
    sort: 'datedesc',
  });
  return `https://api.gdeltproject.org/api/v2/doc/doc?${params.toString()}`;
}

export function parseGdelt(body: string): HeadlineResult {
  let json: any;
  try {
    json = JSON.parse(body);
  } catch {
    return { error: 'gdelt_bad_response' };
  }
  const articles: unknown[] = Array.isArray(json?.articles) ? json.articles : [];
  const seen = new Set<string>();
  const headlines: Headline[] = [];
  for (const raw of articles) {
    const a = (raw || {}) as Record<string, unknown>;
    const title = String(a.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);
    const url = String(a.url ?? '').trim();
    const seenAt = parseSeenDate(a.seendate);
    if (!title || !/^https?:\/\//.test(url) || !seenAt) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    headlines.push({ title, source: String(a.domain ?? '').trim().slice(0, 120), url: url.slice(0, 500), seenAt });
    if (headlines.length >= ARCHIVE_RULES.maxHeadlines) break;
  }
  return { headlines };
}

export async function fetchHeadlines(fetchImpl: FetchFn, cls: BriefingClass): Promise<HeadlineResult> {
  try {
    const res = await fetchImpl(gdeltUrl(cls), { signal: AbortSignal.timeout(ARCHIVE_RULES.networkTimeoutMs) });
    const body = await res.text();
    if (!res.ok) return { error: `gdelt_http_${res.status}` };
    return parseGdelt(body);
  } catch (err) {
    return { error: (err as Error)?.name === 'TimeoutError' ? 'gdelt_timeout' : 'gdelt_network' };
  }
}

// ─── Classificacao (Haiku 5.5) ───────────────────────────────────────────────

export interface ClassVerdict {
  risk: BriefingRisk;
  summary: string;
}

export type ClassifyResult =
  | { verdicts: Partial<Record<BriefingClass, ClassVerdict>>; costUsd: number | null }
  | { error: string; costUsd: number | null };

const SYSTEM_PROMPT = [
  'You label the short-term news risk for traders, one label per market class.',
  'Use ONLY the headlines provided. Never add facts, numbers or events that are not in them.',
  'risk "high": the headlines report a shock that can move that market sharply right now (surprise central bank move, crash, hack, war escalation, major regulatory action, large data miss).',
  'risk "low": the headlines are routine or calm. risk "normal": anything in between.',
  'summary: one plain English sentence, at most 200 characters, restating only what the headlines say.',
  'Answer with JSON only: {"classes":[{"class":"<class>","risk":"high|normal|low","summary":"..."}]}',
].join('\n');

export function buildUserPrompt(input: Partial<Record<BriefingClass, Headline[]>>): string {
  return Object.entries(input)
    .map(([cls, list]) => `class ${cls}:\n${(list ?? []).map((h) => `- ${h.title} (${h.source}, ${h.seenAt})`).join('\n')}`)
    .join('\n\n');
}

export function parseVerdicts(text: string, asked: BriefingClass[]): Partial<Record<BriefingClass, ClassVerdict>> | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let json: any;
  try {
    json = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(json?.classes)) return null;
  const out: Partial<Record<BriefingClass, ClassVerdict>> = {};
  for (const item of json.classes) {
    const cls = item?.class as BriefingClass;
    const risk = item?.risk;
    const summary = typeof item?.summary === 'string' ? item.summary.trim().slice(0, 300) : '';
    if (!asked.includes(cls) || !['high', 'normal', 'low'].includes(risk) || !summary) continue;
    out[cls] = { risk, summary };
  }
  return out;
}

export async function classify(
  fetchImpl: FetchFn,
  apiKey: string,
  input: Partial<Record<BriefingClass, Headline[]>>,
): Promise<ClassifyResult> {
  let costUsd: number | null = null;
  try {
    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: ARCHIVE_RULES.model,
        max_tokens: ARCHIVE_RULES.maxOutputTokens,
        // Sem raciocinio: com ele o Haiku 5.5 gastava ~150 tokens a mais e estourava o teto com 15 manchetes (medido 07/12).
        thinking: { type: 'disabled' },
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: buildUserPrompt(input) }],
      }),
      signal: AbortSignal.timeout(ARCHIVE_RULES.networkTimeoutMs),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    const u = (data.usage || {}) as Record<string, unknown>;
    const n = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
    const promptTokens = n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens);
    const completionTokens = n(u.output_tokens);
    if (promptTokens + completionTokens > 0) {
      costUsd = computeCost(ARCHIVE_RULES.model, { promptTokens, cachedTokens: 0, completionTokens, reasoningTokens: 0, totalTokens: promptTokens + completionTokens }, 0).costUsd;
    }
    if (!res.ok) return { error: `model_http_${res.status}`, costUsd };
    const text = Array.isArray(data.content) ? String(data.content.find((b: any) => b?.type === 'text')?.text ?? '') : '';
    const verdicts = parseVerdicts(text, Object.keys(input) as BriefingClass[]);
    return verdicts ? { verdicts, costUsd } : { error: 'model_bad_output', costUsd };
  } catch (err) {
    return { error: (err as Error)?.name === 'TimeoutError' ? 'model_timeout' : 'model_network', costUsd };
  }
}

// ─── Volta ───────────────────────────────────────────────────────────────────

export interface ArchiveDeps {
  db: Db;
  calendar: CalendarReader;
  fetch: FetchFn;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  anthropicKey: string;
  log: Log;
}

export interface BriefingRow {
  assetClass: BriefingClass;
  risk: BriefingRisk | null;
  reason: string | null;
  summary: string | null;
  headlines: Headline[];
  model: string | null;
  costUsd: number | null;
}

/** Reserva a hora para esta instancia: so quem inseriu as linhas faz a volta. */
async function claimHour(db: Db, hourAt: Date): Promise<boolean> {
  const inserted = await db.$executeRawUnsafe(
    `INSERT INTO "tickrify"."MarketBriefing" ("hourAt", "assetClass", "reason")
     VALUES ($1, 'crypto', 'pending'), ($1, 'us_equities', 'pending'), ($1, 'usd_gold', 'pending')
     ON CONFLICT ("hourAt", "assetClass") DO NOTHING`,
    hourAt,
  );
  return Number(inserted) === BRIEFING_CLASSES.length;
}

async function spentToday(db: Db, now: Date): Promise<number> {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const rows = (await db.$queryRawUnsafe(
    `SELECT COALESCE(SUM("costUsd"), 0)::float8 AS spent FROM "tickrify"."MarketBriefing" WHERE "hourAt" >= $1`,
    dayStart,
  )) as { spent: number }[];
  return Number(rows?.[0]?.spent ?? 0);
}

/** Monta as linhas da hora a partir das manchetes; o modelo so ve classe com manchete. */
export async function buildBriefing(deps: ArchiveDeps, spent: number): Promise<{ rows: BriefingRow[]; costUsd: number }> {
  const fetched = {} as Record<BriefingClass, HeadlineResult>;
  for (const [i, cls] of BRIEFING_CLASSES.entries()) {
    if (i > 0) await deps.sleep(ARCHIVE_RULES.gdeltSpacingMs);
    fetched[cls] = await fetchHeadlines(deps.fetch, cls);
  }
  const withNews: Partial<Record<BriefingClass, Headline[]>> = {};
  for (const cls of BRIEFING_CLASSES) {
    const r = fetched[cls];
    if ('headlines' in r && r.headlines.length > 0) withNews[cls] = r.headlines;
  }

  let modelResult: ClassifyResult | null = null;
  let skipReason: string | null = null;
  if (Object.keys(withNews).length > 0) {
    if (!deps.anthropicKey) skipReason = 'no_model_key';
    else if (spent + ARCHIVE_RULES.worstCallUsd > ARCHIVE_RULES.dailyCostCapUsd) skipReason = 'cost_cap';
    else modelResult = await classify(deps.fetch, deps.anthropicKey, withNews);
  }
  const costUsd = modelResult?.costUsd ?? 0;
  const share = Object.keys(withNews).length > 0 ? costUsd / Object.keys(withNews).length : 0;

  const rows = BRIEFING_CLASSES.map((cls): BriefingRow => {
    const r = fetched[cls];
    if ('error' in r) return { assetClass: cls, risk: null, reason: r.error, summary: null, headlines: [], model: null, costUsd: null };
    if (r.headlines.length === 0) return { assetClass: cls, risk: null, reason: 'no_headlines', summary: null, headlines: [], model: null, costUsd: null };
    const base = { assetClass: cls, headlines: r.headlines };
    if (!modelResult) return { ...base, risk: null, reason: skipReason, summary: null, model: null, costUsd: null };
    const model = ARCHIVE_RULES.model;
    if ('error' in modelResult) return { ...base, risk: null, reason: modelResult.error, summary: null, model, costUsd: share };
    const v = modelResult.verdicts[cls];
    if (!v) return { ...base, risk: null, reason: 'model_missing_class', summary: null, model, costUsd: share };
    return { ...base, risk: v.risk, reason: null, summary: v.summary, model, costUsd: share };
  });
  return { rows, costUsd };
}

async function saveRow(db: Db, hourAt: Date, row: BriefingRow): Promise<void> {
  await db.$executeRawUnsafe(
    `UPDATE "tickrify"."MarketBriefing" SET "risk" = $3, "reason" = $4, "summary" = $5, "headlines" = $6::jsonb,
       "model" = $7, "costUsd" = $8, "updatedAt" = NOW()
     WHERE "hourAt" = $1 AND "assetClass" = $2`,
    hourAt, row.assetClass, row.risk, row.reason, row.summary, JSON.stringify(row.headlines), row.model, row.costUsd,
  );
}

/** Uma volta. Nunca lanca: cada etapa tem o proprio catch e so loga. */
export async function runMarketArchiveVolta(deps: ArchiveDeps): Promise<{ ran: boolean; events: number | null; costUsd: number; rows: BriefingRow[] }> {
  const now = deps.now();
  const out = { ran: false, events: null as number | null, costUsd: 0, rows: [] as BriefingRow[] };
  try {
    await ensureTables(deps.db);
    const hourAt = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000);
    if (!(await claimHour(deps.db, hourAt))) return out;
    out.ran = true;

    try {
      const cal = await archiveCalendar(deps.db, deps.calendar, now);
      out.events = cal.events;
      if (cal.degraded) deps.log('warn', '[briefing] calendario degradado nesta volta (gravado o que veio do cache)');
    } catch (err) {
      deps.log('warn', `[briefing] arquivo do calendario falhou: ${(err as Error)?.message ?? err}`);
    }

    const spent = await spentToday(deps.db, now);
    const { rows, costUsd } = await buildBriefing(deps, spent);
    for (const row of rows) await saveRow(deps.db, hourAt, row);
    out.rows = rows;
    out.costUsd = costUsd;
    const resumo = rows.map((r) => `${r.assetClass}=${r.risk ?? `null(${r.reason})`}/${r.headlines.length}`).join(' ');
    deps.log('log', `[briefing] volta: eventos=${out.events ?? 'erro'} ${resumo} custo=US$ ${costUsd.toFixed(6)} hoje=US$ ${(spent + costUsd).toFixed(6)}`);
  } catch (err) {
    deps.log('warn', `[briefing] volta falhou: ${(err as Error)?.message ?? err}`);
  }
  return out;
}

/** Liga o job no worker embutido. Uma volta por vez; a hora ja feita nao repete. */
export function startMarketArchive(opts: { db: Db; log: Log }): void {
  const deps: ArchiveDeps = {
    db: opts.db,
    calendar: new EconomicCalendarService(),
    fetch: (url, init) => fetch(url, init),
    now: () => new Date(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    anthropicKey: String(process.env.ANTHROPIC_API_KEY || '').trim(),
    log: opts.log,
  };
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runMarketArchiveVolta(deps);
    } finally {
      running = false;
    }
  };
  setTimeout(() => {
    void tick();
    setInterval(() => void tick(), ARCHIVE_RULES.tickMs).unref();
  }, ARCHIVE_RULES.firstTickMs).unref();
}

// ─── Leitura do /admin (aba Motor) ───────────────────────────────────────────

export interface ArchiveStatus {
  latest: { assetClass: string; hourAt: string; risk: string | null; reason: string | null; summary: string | null; headlines: Headline[] }[];
  events: number;
  lastEventSeenAt: string | null;
  costTodayUsd: number;
}

/** null = tabelas ainda nao existem (job nao rodou) ou consulta falhou. */
export async function loadArchiveStatus(db: Db): Promise<ArchiveStatus | null> {
  try {
    const latest = (await db.$queryRawUnsafe(
      `SELECT DISTINCT ON ("assetClass") "assetClass", "hourAt", "risk", "reason", "summary", "headlines"
       FROM "tickrify"."MarketBriefing" WHERE "reason" IS DISTINCT FROM 'pending'
       ORDER BY "assetClass", "hourAt" DESC`,
    )) as { assetClass: string; hourAt: Date; risk: string | null; reason: string | null; summary: string | null; headlines: Headline[] }[];
    const [ev] = (await db.$queryRawUnsafe(
      `SELECT COUNT(*)::int AS n, MAX("lastSeenAt") AS last FROM "tickrify"."CalendarEventArchive"`,
    )) as { n: number; last: Date | null }[];
    const now = new Date();
    const spent = await spentToday(db, now);
    return {
      latest: latest.map((r) => ({ ...r, hourAt: new Date(r.hourAt).toISOString(), headlines: Array.isArray(r.headlines) ? r.headlines : [] })),
      events: Number(ev?.n ?? 0),
      lastEventSeenAt: ev?.last ? new Date(ev.last).toISOString() : null,
      costTodayUsd: spent,
    };
  } catch {
    return null;
  }
}
