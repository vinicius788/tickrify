/**
 * "Seu espelho" (02/12/2026): dois cartoes no topo do painel feitos SO com o
 * que a propria pessoa marcou. Fecha = TP1/TP2 (alvo primeiro) ou stop, a
 * mesma regra do "Resultados marcados" do Diario; breakeven, aberto e sem
 * marcacao nao contam. Nada de IA, nada do motor: so leitura de colunas
 * gravadas (userVerdict, watchEntry, groundingStats, AnalysisTrack).
 * Arquivo proprio porque o calculo e puro e testado sem banco.
 */
import { Prisma } from '@prisma/client';
import { normalizeSymbol } from '../../common/utils/analysis-normalizer';

export const MIRROR_MIN_SAMPLE = 5;
const MAX_ROWS = 1000;
const HOUR_BAND = 6;

export const MIRROR_HABITS = ['watch_entry', 'watch_level_unreached', 'high_volatility'] as const;
export type MirrorHabit = (typeof MIRROR_HABITS)[number];

export interface MirrorRow {
  userId: string;
  createdAt: Date | string;
  verdict: string | null;
  symbol: string | null;
  timeframe: string | null;
  volRegime: string | null;
  watchEntry: boolean | null;
  trackStatus: string | null;
  trackOutcome: string | null;
  touched: boolean | null;
}

interface Tally {
  trades: number;
  wins: number;
  winRate: number;
}

export interface MirrorContext extends Tally {
  symbol: string;
  timeframe: string;
  /** Hora UTC de inicio da faixa de 6h; null quando a faixa nao tem amostra ou nao melhora o grupo. */
  hourBandUtc: number | null;
}

export interface MirrorHabitCard extends Tally {
  habit: MirrorHabit;
  /** Taxa das operacoes fechadas fora deste habito. */
  othersWinRate: number;
}

export interface TradeMirror {
  closed: number;
  minSample: number;
  bestContext: MirrorContext | null;
  /** Operacoes que faltam no maior grupo ativo + tempo; 0 com cartao. */
  contextMissing: number;
  costlyHabit: MirrorHabitCard | null;
  /** Faltam operacoes fechadas no total; 0 = amostra existe (sem cartao = nenhum habito pior que o resto). */
  habitMissing: number;
}

const tally = (wins: number, trades: number): Tally => ({ trades, wins, winRate: trades > 0 ? wins / trades : 0 });
/** Fechada = alvo (TP1/TP2) ou stop; breakeven, aberta e sem marcacao ficam fora. Tambem no recap mensal. */
export const isWin = (verdict: string | null) => verdict === 'tp1' || verdict === 'tp2';
export const isClosed = (verdict: string | null) => isWin(verdict) || verdict === 'stop';

/** Ativo gravado da analise `a` (mesma leitura no espelho e no recap). */
export const analysisSymbolSql = () => Prisma.sql`COALESCE(a."result"->'analysis'->>'symbol', a."result"->>'symbol', a."groundingStats"->>'symbol')`;

function habitsOf(row: MirrorRow): MirrorHabit[] {
  const out: MirrorHabit[] = [];
  if (row.watchEntry) {
    out.push('watch_entry');
    // O rastreador mediu a janela e o preco nunca tocou o nivel: a entrada veio antes dele.
    if (row.trackStatus === 'tracked' && row.trackOutcome !== 'NO_CANDLES' && row.touched === false) out.push('watch_level_unreached');
  }
  if (row.volRegime === 'high') out.push('high_volatility');
  return out;
}

/** Melhor taxa; empate vai para a amostra maior e depois para a chave, para a resposta nao oscilar. */
function pickBest<T extends Tally>(items: Array<T & { key: string }>, dir: 1 | -1): (T & { key: string }) | null {
  const sorted = [...items].sort((a, b) => dir * (b.winRate - a.winRate) || b.trades - a.trades || a.key.localeCompare(b.key));
  return sorted[0] ?? null;
}

export function computeTradeMirror(userId: string, rows: readonly MirrorRow[]): TradeMirror {
  // Defesa extra: a consulta ja filtra pelo dono; linha de outra conta nunca entra.
  const closed = rows.filter((r) => r.userId === userId && isClosed(r.verdict));

  const groups = new Map<string, { symbol: string; timeframe: string; rows: MirrorRow[] }>();
  for (const row of closed) {
    const symbol = row.symbol ? normalizeSymbol(row.symbol) : '';
    const timeframe = String(row.timeframe ?? '').trim().toLowerCase();
    if (!symbol || !timeframe || timeframe === 'n/a') continue;
    const key = `${symbol}|${timeframe}`;
    const group = groups.get(key) ?? { symbol, timeframe, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  const winsOf = (list: MirrorRow[]) => list.filter((r) => isWin(r.verdict)).length;

  const eligible = [...groups.entries()]
    .filter(([, g]) => g.rows.length >= MIRROR_MIN_SAMPLE)
    .map(([key, g]) => ({ key, ...g, ...tally(winsOf(g.rows), g.rows.length) }));
  const best = pickBest(eligible, 1);
  let bestContext: MirrorContext | null = null;
  if (best) {
    const bands = new Map<number, MirrorRow[]>();
    for (const row of best.rows) {
      const hour = new Date(row.createdAt).getUTCHours();
      if (Number.isNaN(hour)) continue;
      const band = Math.floor(hour / HOUR_BAND) * HOUR_BAND;
      bands.set(band, [...(bands.get(band) ?? []), row]);
    }
    const bandTallies = [...bands.entries()]
      .filter(([, list]) => list.length >= MIRROR_MIN_SAMPLE)
      .map(([band, list]) => ({ key: String(band).padStart(2, '0'), band, ...tally(winsOf(list), list.length) }));
    const bestBand = pickBest(bandTallies, 1);
    const useBand = bestBand && bestBand.winRate > best.winRate ? bestBand : null;
    bestContext = {
      symbol: best.symbol,
      timeframe: best.timeframe,
      hourBandUtc: useBand ? useBand.band : null,
      ...tally(useBand ? useBand.wins : best.wins, useBand ? useBand.trades : best.trades),
    };
  }
  const largestGroup = Math.max(0, ...[...groups.values()].map((g) => g.rows.length));

  const habitRows = new Map<MirrorHabit, MirrorRow[]>();
  for (const row of closed) for (const habit of habitsOf(row)) habitRows.set(habit, [...(habitRows.get(habit) ?? []), row]);
  const totalWins = winsOf(closed);
  const habitTallies = MIRROR_HABITS.flatMap((habit) => {
    const list = habitRows.get(habit) ?? [];
    const others = closed.length - list.length;
    // Sem amostra dos dois lados nao ha comparacao honesta.
    if (list.length < MIRROR_MIN_SAMPLE || others < MIRROR_MIN_SAMPLE) return [];
    const wins = winsOf(list);
    const othersWinRate = (totalWins - wins) / others;
    const t = tally(wins, list.length);
    return t.winRate < othersWinRate ? [{ key: habit, habit, othersWinRate, ...t }] : [];
  });
  const worst = pickBest(habitTallies, -1);

  return {
    closed: closed.length,
    minSample: MIRROR_MIN_SAMPLE,
    bestContext,
    contextMissing: bestContext ? 0 : Math.max(1, MIRROR_MIN_SAMPLE - largestGroup),
    costlyHabit: worst ? { habit: worst.habit, trades: worst.trades, wins: worst.wins, winRate: worst.winRate, othersWinRate: worst.othersWinRate } : null,
    habitMissing: Math.max(0, MIRROR_MIN_SAMPLE * 2 - closed.length),
  };
}

/** Operacoes fechadas da pessoa (as 1000 mais novas), so com o que o espelho le. */
export function mirrorRowsQuery(userId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT a."userId", a."createdAt", a."userVerdict" AS "verdict",
           ${analysisSymbolSql()} AS "symbol",
           COALESCE(a."groundingStats"->>'interval', a."result"->'analysis'->>'timeframe', a."result"->>'timeframe') AS "timeframe",
           a."groundingStats"->'numbers'->>'volRegime' AS "volRegime",
           (a."watchEntry" IS NOT NULL) AS "watchEntry",
           t."status" AS "trackStatus", t."outcome" AS "trackOutcome", t."touched"
      FROM "tickrify"."Analysis" a
      LEFT JOIN "tickrify"."AnalysisTrack" t ON t."analysisId" = a."id"
     WHERE a."userId" = ${userId} AND a."status" = 'completed' AND a."userVerdict" IN ('tp1', 'tp2', 'stop')
     ORDER BY a."createdAt" DESC
     LIMIT ${MAX_ROWS}
  `;
}
