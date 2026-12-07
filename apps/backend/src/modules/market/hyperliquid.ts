/**
 * Velas de indice (07/12/2026): perpetuos do dex xyz da Hyperliquid. O
 * xyz:XYZ100 segue o Nasdaq-100 a vista e o xyz:SP500 o S&P 500 (mediana de +3
 * pontos contra o ^NDX no pregao, medido em 07/12/2026). O UNICO caminho para
 * api.hyperliquid.xyz no backend, como o twelve-data.ts e para o Twelve Data.
 *
 * Regras:
 * - API publica, sem chave. Teto de 1200 de peso por minuto por IP; o
 *   candleSnapshot pesa 20 mais 1 a cada 60 velas. Cada instancia gasta no
 *   maximo `perMinuteWeight` (as 2 do Render cabem juntas no teto do IP).
 * - A fonte so guarda as ultimas 5000 velas de cada intervalo.
 * - Fora do horario da CME (sexta 17h a domingo 18h e todo dia das 17h as 18h,
 *   hora de Nova York) o oraculo anda sozinho e o grafico da pessoa esta parado:
 *   essas velas saem. Sem elas a decisao pelas velas desaba (07/12/2026).
 * - Diario pela sessao da CME (fecha 17h de Nova York), nunca pelo dia UTC;
 *   2h, 4h e 6h montados do 1h ja filtrado, contados da abertura da sessao (18h
 *   de NY, como o grafico do futuro); semanal do 4h nativo, pela semana da sessao
 *   (a ultima vela de 4h da sexta leva ate 2h do oraculo depois do fechamento).
 * - Perpetuo nao tem volume de bolsa: volume 0, nunca inventado.
 */
import type { IndexName } from '../../common/utils/analysis-normalizer';

/** [openTime ms, open, high, low, close, volume]; mais antiga primeiro. */
export type IndexCandle = [number, number, number, number, number, number];

export const INDEX_COINS: Partial<Record<IndexName, string>> = { NAS100: 'xyz:XYZ100', US500: 'xyz:SP500' };

export const HYPERLIQUID = {
  url: 'https://api.hyperliquid.xyz/info',
  perMinuteWeight: 500,
  maxCandles: 5000,
  timeoutMs: 6_000,
} as const;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NATIVE_MS: Record<string, number> = {
  '1m': MINUTE, '3m': 3 * MINUTE, '5m': 5 * MINUTE, '15m': 15 * MINUTE, '30m': 30 * MINUTE, '1h': HOUR, '4h': 4 * HOUR,
};
const FROM_HOURLY: Record<string, number> = { '2h': 2 * HOUR, '4h': 4 * HOUR, '6h': 6 * HOUR };

const nyFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
});
const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Dia da semana, hora e data em Nova York (horario de verao pelo Intl). */
function nyParts(ms: number): { weekday: number; hour: number; date: string } {
  const p: Record<string, string> = {};
  for (const part of nyFormat.formatToParts(new Date(ms))) p[part.type] = part.value;
  return { weekday: WEEKDAYS[p.weekday], hour: Number(p.hour), date: `${p.year}-${p.month}-${p.day}` };
}

/** CME aberta neste instante (futuros de indice; feriado nao entra). */
export function cmeOpen(ms: number): boolean {
  const { weekday, hour } = nyParts(ms);
  if (weekday === 6) return false;
  if (weekday === 5) return hour < 17;
  if (weekday === 0) return hour >= 18;
  return hour !== 17;
}

/** Bloco de `hours` horas da sessao, contado das 18h de Nova York (18-22, 22-02, ... no 4h). */
function sessionBlockOf(ms: number, hours: number): string {
  return `${sessionOf(ms)}:${Math.floor(((nyParts(ms).hour + 6) % 24) / hours)}`;
}

/** Sessao da CME da vela: data de Nova York de quando a sessao fecha (abre 18h da vespera). */
function sessionOf(ms: number): string {
  return nyParts(ms + 6 * HOUR).date;
}

/** Segunda-feira da semana da sessao. */
function sessionWeekOf(ms: number): string {
  const day = Date.parse(`${sessionOf(ms)}T00:00:00Z`);
  const back = (new Date(day).getUTCDay() + 6) % 7;
  return new Date(day - back * 24 * HOUR).toISOString().slice(0, 10);
}

/** Junta velas na mesma chave (na ordem); a vela nova abre na primeira da chave. */
function aggregate(candles: readonly IndexCandle[], keyOf: (ms: number) => string | number): IndexCandle[] {
  const out: IndexCandle[] = [];
  let lastKey: string | number | null = null;
  for (const c of candles) {
    const key = keyOf(c[0]);
    const cur = out[out.length - 1];
    if (cur && key === lastKey) {
      cur[2] = Math.max(cur[2], c[2]);
      cur[3] = Math.min(cur[3], c[3]);
      cur[4] = c[4];
    } else {
      out.push([c[0], c[1], c[2], c[3], c[4], 0]);
      lastKey = key;
    }
  }
  return out;
}

// ── Medidor de peso (por instancia) ─────────────────────────────────────────
let spent: { minute: number; weight: number } = { minute: 0, weight: 0 };

function takeWeight(weight: number, nowMs: number): boolean {
  const minute = Math.floor(nowMs / MINUTE);
  if (spent.minute !== minute) spent = { minute, weight: 0 };
  if (spent.weight + weight > HYPERLIQUID.perMinuteWeight) return false;
  spent.weight += weight;
  return true;
}

/** Testes: zera o medidor. */
export function __resetHyperliquidForTests(): void {
  spent = { minute: 0, weight: 0 };
}

type RawCandle = { t: number; o: string; h: string; l: string; c: string };

/** Uma chamada ao candleSnapshot; null = medidor cheio, falha ou resposta fora do formato. */
async function snapshot(coin: string, interval: string, startMs: number, endMs: number): Promise<IndexCandle[] | null> {
  const step = NATIVE_MS[interval];
  const expected = Math.min(HYPERLIQUID.maxCandles, Math.ceil((endMs - startMs) / step) + 1);
  if (!takeWeight(20 + Math.ceil(expected / 60), Date.now())) return null;
  try {
    const res = await fetch(HYPERLIQUID.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'tickrify/1.0' },
      body: JSON.stringify({ type: 'candleSnapshot', req: { coin, interval, startTime: startMs, endTime: endMs } }),
      signal: AbortSignal.timeout(HYPERLIQUID.timeoutMs),
    });
    if (!res.ok) return null;
    const rows = (await res.json()) as RawCandle[];
    if (!Array.isArray(rows)) return null;
    const candles = rows.map((r): IndexCandle => [Number(r.t), Number(r.o), Number(r.h), Number(r.l), Number(r.c), 0]);
    return candles.every((c) => c.every((v) => Number.isFinite(v))) ? candles.sort((a, b) => a[0] - b[0]) : null;
  } catch {
    return null;
  }
}

/** Velas nativas de [startMs, endMs], paginadas pelo teto de 5000. */
async function nativeRange(coin: string, interval: string, startMs: number, endMs: number): Promise<IndexCandle[] | null> {
  const step = NATIVE_MS[interval];
  const out = new Map<number, IndexCandle>();
  for (let start = startMs; start <= endMs; ) {
    const end = Math.min(endMs, start + (HYPERLIQUID.maxCandles - 1) * step);
    const page = await snapshot(coin, interval, start, end);
    if (!page) return out.size ? [...out.values()].sort((a, b) => a[0] - b[0]) : null;
    for (const c of page) out.set(c[0], c);
    start = end + step;
  }
  return [...out.values()].sort((a, b) => a[0] - b[0]);
}

/** O que buscar na fonte para montar o intervalo pedido; null = intervalo sem montagem. */
function plan(interval: string): { native: string; build: (open: IndexCandle[]) => IndexCandle[] } | null {
  if (FROM_HOURLY[interval]) {
    const hours = FROM_HOURLY[interval] / HOUR;
    return { native: '1h', build: (open) => aggregate(open, (ms) => sessionBlockOf(ms, hours)) };
  }
  if (NATIVE_MS[interval]) return { native: interval, build: (open) => open };
  if (interval === '1d') return { native: '1h', build: (open) => aggregate(open, sessionOf) };
  if (interval === '1w') return { native: '4h', build: (open) => aggregate(open, sessionWeekOf) };
  return null;
}

/** Folga de tempo para cobrir as horas fechadas da CME (o fim de semana tem 49h). */
const CLOSED_SLACK_MS = 3 * 24 * HOUR;

/**
 * Velas do indice num intervalo do armazem, so com a CME aberta e com as
 * maiores ja montadas pela sessao. `count` = quantas das mais recentes ate
 * `endMs`; `startMs` = a janela inteira (rastreador). null = sem fonte ou falha.
 */
export async function indexCandles(
  index: IndexName,
  interval: string,
  range: { endMs: number; count?: number; startMs?: number },
): Promise<IndexCandle[] | null> {
  const coin = INDEX_COINS[index];
  const how = plan(interval);
  if (!coin || !how) return null;
  const nativeStep = NATIVE_MS[how.native];
  const per = interval === '1d' ? 24 : interval === '1w' ? 42 : FROM_HOURLY[interval] ? FROM_HOURLY[interval] / HOUR : 1;
  const span = range.startMs !== undefined
    ? range.endMs - range.startMs
    : Math.min((range.count ?? 0) * per * nativeStep * 1.25 + CLOSED_SLACK_MS, (HYPERLIQUID.maxCandles - 1) * nativeStep);
  const start = range.endMs - span;
  // Uma vela do intervalo maior antes do inicio, para a primeira sair inteira.
  const raw = await nativeRange(coin, how.native, Math.max(0, start - (per - 1) * nativeStep), range.endMs);
  if (!raw) return null;
  const built = how.build(raw.filter((c) => cmeOpen(c[0])));
  const inRange = range.startMs !== undefined ? built.filter((c) => c[0] >= start) : built;
  return range.count !== undefined ? inRange.slice(-range.count) : inRange;
}
