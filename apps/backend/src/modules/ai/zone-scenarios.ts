/**
 * Zonas fortes e cenarios (18/12/2026, autorizado pelo dono so como texto novo no resultado).
 *
 * Chamada SEPARADA dos leitores, como o eixo de precos (price-axis.ts): roda em
 * paralelo com eles e o resultado entra DEPOIS da decisao. O prompt, o schema e
 * a decisao dos leitores nao mudam; nada daqui alimenta o motor, o validador ou
 * o rastreador. Zona com preco fora da faixa visivel do print e descartada.
 */
export const ZONES_MAX = 3;
/** Abaixo disso o print nao mostra os dias anteriores: pede o H4 ou o diario. */
export const ZONES_MIN_SPAN_DAYS = 3;
const WHAT_MAX = 90;
/** Zona mais larga que isso (fracao do preco) nao e zona, e faixa do grafico. */
export const ZONE_MAX_WIDTH = 0.015;
/** O preco lido pelas zonas precisa bater com o da analise (escala, separador de milhar). */
export const ZONE_PRICE_TOLERANCE = 0.03;
const CONFIRM_MAX = 180;

export function zonesPrompt(langName: string): string {
  return `You see one or more screenshots of the same trading chart. Chart 1 is the execution chart; any others are higher timeframes of the same asset.
First, for each chart, read its axes:
- top: the price at the top edge of the plotted area; bottom: the price at the bottom edge of the plotted area (read the price labels on the axis).
- spanDays: how many calendar days of history the chart shows, from its time axis (null if you cannot read it).
Then lastPrice: the last traded price on chart 1.
Then list up to ${ZONES_MAX} zones where the market reacted strongly before: a sharp rally or drop started there, a strong buying or selling candle, a clear rejection with long wicks, or a range that broke with force. Use only what is visible in these charts. For each zone:
- chart: the number of the chart where you saw it.
- low and high: the price range of the zone, read from that chart's price axis (equal for a single level). It must be inside that chart's top and bottom and be narrow: at most about 1% of the price.
- position: "below" when the whole zone is under lastPrice, "above" when it is over lastPrice, "inside" when lastPrice is within it.
- what: one short sentence on what happened there and when, for example "strong buying about 3 days ago". No prices.
- reaction: what would confirm price reacting at this zone: how fast the move arrives, wicks, the candle close, volume when it is visible. For a zone below, reacting means holding the zone and turning up; for a zone above, it means rejecting the zone and turning down.
- breakout: what would confirm price breaking through this zone, with the same kind of evidence. For a zone below, breaking means candles closing below the zone; for a zone above, closing above it.
Order the zones by distance to lastPrice, nearest first. Return an empty list when no strong zone is visible.
Never give a trade direction, entry, stop or target, never promise an outcome, and never use the word signal.
Every price in the JSON is a plain number on the chart's own scale, with a dot only as the decimal separator (for example 3654.95), never with a thousands separator.
Write what, reaction and breakout in ${langName}, with the standard spelling of that language: keep every accent and diacritic (for example á, ã, ç, é, ê, ó, õ in Portuguese: "há 3 dias", "rápido", "até"), never write the words without them. Do not use dashes as punctuation. Answer only with the JSON of the schema.`;
}

const nullableNumber = { type: ['number', 'null'] };

export const ZONES_SCHEMA = {
  type: 'object',
  properties: {
    charts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          chart: { type: 'integer' },
          top: nullableNumber,
          bottom: nullableNumber,
          spanDays: nullableNumber,
        },
        required: ['chart', 'top', 'bottom', 'spanDays'],
        additionalProperties: false,
      },
    },
    lastPrice: nullableNumber,
    zones: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          chart: { type: 'integer' },
          low: { type: 'number' },
          high: { type: 'number' },
          position: { type: 'string', enum: ['below', 'above', 'inside'] },
          what: { type: 'string' },
          reaction: { type: 'string' },
          breakout: { type: 'string' },
        },
        required: ['chart', 'low', 'high', 'position', 'what', 'reaction', 'breakout'],
        additionalProperties: false,
      },
    },
  },
  required: ['charts', 'lastPrice', 'zones'],
  additionalProperties: false,
} as const;

export type ZoneSide = 'above' | 'below' | 'at';
/** Onde a zona fica para o plano gravado: atras (protege), a frente (no caminho) ou sem plano. */
export type ZonePlanRelation = 'behind' | 'ahead' | 'none';

export interface StrongZone {
  low: number;
  high: number;
  side: ZoneSide;
  what: string;
  /** 1 = print principal; 2 e 3 = prints extras. */
  chart: number;
}

export interface ZoneScenarios {
  zones: StrongZone[];
  /** Os dois cenarios da zona mais proxima; null sem zona. */
  nearest: { reaction: string; breakout: string; plan: ZonePlanRelation } | null;
  /** Print curto demais para ver os dias anteriores. */
  needsHigherTimeframe: boolean;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Texto do modelo pronto para a tela: sem travessao, sem quebra, com teto. */
export function zoneText(value: unknown, max: number): string {
  const text = String(value ?? '')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[,;:]$/, '')}...`;
}

export function zonePlanRelation(side: ZoneSide, state: string, direction: 'long' | 'short' | 'neutral'): ZonePlanRelation {
  if (state === 'NO_TRADE' || direction === 'neutral') return 'none';
  if (side === 'at') return 'behind';
  return (direction === 'long') === (side === 'below') ? 'behind' : 'ahead';
}

/**
 * Leitura do modelo -> o que vai ao resultado. Zona so fica se o grafico dela
 * tem eixo legivel e a faixa inteira esta dentro dele; o preco atual tambem
 * precisa estar dentro do print principal (senao a leitura do eixo nao vale).
 */
export function buildZoneScenarios(
  raw: unknown,
  plan: { state: string; direction: 'long' | 'short' | 'neutral' },
  /** Preco atual da analise (o mesmo da tela): a leitura das zonas tem de estar na mesma escala. */
  refPrice: number | null,
): ZoneScenarios | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { charts?: unknown; lastPrice?: unknown; zones?: unknown };
  const ranges = new Map<number, { top: number; bottom: number }>();
  const spans: number[] = [];
  for (const c of Array.isArray(r.charts) ? r.charts : []) {
    const chart = c as { chart?: unknown; top?: unknown; bottom?: unknown; spanDays?: unknown };
    if (!finite(chart.chart)) continue;
    if (finite(chart.top) && finite(chart.bottom) && chart.top > chart.bottom && chart.bottom > 0) {
      ranges.set(chart.chart, { top: chart.top, bottom: chart.bottom });
    }
    if (finite(chart.spanDays) && chart.spanDays > 0) spans.push(chart.spanDays);
  }
  const needsHigherTimeframe = spans.length > 0 && Math.max(...spans) < ZONES_MIN_SPAN_DAYS;
  const price = r.lastPrice;
  const main = ranges.get(1);
  const sameScale = finite(price) && finite(refPrice) && refPrice > 0 && Math.abs(price - refPrice) / refPrice <= ZONE_PRICE_TOLERANCE;
  const priceOk = sameScale && !!main && price >= main.bottom && price <= main.top;

  const picked: Array<StrongZone & { reaction: string; breakout: string; dist: number }> = [];
  if (priceOk) {
    for (const z of Array.isArray(r.zones) ? r.zones : []) {
      const zone = z as Record<string, unknown>;
      if (!finite(zone.chart) || !finite(zone.low) || !finite(zone.high)) continue;
      const range = ranges.get(zone.chart);
      const low = Math.min(zone.low, zone.high);
      const high = Math.max(zone.low, zone.high);
      if (!range || low < range.bottom || high > range.top || low <= 0) continue;
      if ((high - low) / price > ZONE_MAX_WIDTH) continue;
      const what = zoneText(zone.what, WHAT_MAX);
      const reaction = zoneText(zone.reaction, CONFIRM_MAX);
      const breakout = zoneText(zone.breakout, CONFIRM_MAX);
      if (!what || !reaction || !breakout) continue;
      if (picked.some((p) => low <= p.high && high >= p.low)) continue;
      const side: ZoneSide = low > price ? 'above' : high < price ? 'below' : 'at';
      // Os cenarios foram escritos para o lado que o modelo declarou: lado errado, texto errado.
      if (zone.position !== (side === 'at' ? 'inside' : side)) continue;
      const dist = side === 'above' ? low - price : side === 'below' ? price - high : 0;
      picked.push({ low, high, side, what, chart: zone.chart, reaction, breakout, dist });
    }
  }
  picked.sort((a, b) => a.dist - b.dist);
  const zones = picked.slice(0, ZONES_MAX);
  if (!zones.length && !needsHigherTimeframe) return null;
  const first = zones[0];
  return {
    zones: zones.map(({ low, high, side, what, chart }) => ({ low, high, side, what, chart })),
    nearest: first
      ? { reaction: first.reaction, breakout: first.breakout, plan: zonePlanRelation(first.side, plan.state, plan.direction) }
      : null,
    needsHigherTimeframe,
  };
}
