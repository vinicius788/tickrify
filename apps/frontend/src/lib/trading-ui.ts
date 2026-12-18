export type RecommendationCanonical = 'BUY' | 'SELL' | 'HOLD';
export type ScenarioCanonical = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

const SCENARIO_META: Record<ScenarioCanonical, { label: ScenarioCanonical; tone: 'buy' | 'sell' | 'hold'; icon: string }> = {
  BULLISH: { label: 'BULLISH', tone: 'buy', icon: '↑' },
  BEARISH: { label: 'BEARISH', tone: 'sell', icon: '↓' },
  NEUTRAL: { label: 'NEUTRAL', tone: 'hold', icon: '→' },
};

export const RECOMMENDATION_LABELS: Record<
  string,
  { label: RecommendationCanonical; tone: 'buy' | 'sell' | 'hold' }
> = {
  COMPRA: { label: 'BUY', tone: 'buy' },
  VENDA: { label: 'SELL', tone: 'sell' },
  AGUARDAR: { label: 'HOLD', tone: 'hold' },
  BUY: { label: 'BUY', tone: 'buy' },
  SELL: { label: 'SELL', tone: 'sell' },
  HOLD: { label: 'HOLD', tone: 'hold' },
  WAIT: { label: 'HOLD', tone: 'hold' },
};

export function getRecommendationMeta(value: unknown) {
  const key = String(value || '').trim().toUpperCase();
  return RECOMMENDATION_LABELS[key] || RECOMMENDATION_LABELS.AGUARDAR;
}

export type SignalStateCanonical = 'NO_TRADE' | 'WATCH' | 'ARMED' | 'ENTER_NOW';
const SIGNAL_STATES: readonly SignalStateCanonical[] = ['NO_TRADE', 'WATCH', 'ARMED', 'ENTER_NOW'];

/**
 * Estado do copiloto: o rotulo principal de todo resultado. O servidor
 * manda o campo em toda resposta (analise, lista, setup); sem ele, a mesma
 * regra de leitura do historico do backend (`deriveSignalState`).
 */
export function resolveSignalState(
  signalState: unknown,
  recommendation: unknown,
  entryType?: unknown,
  alternativeScenario?: unknown,
): SignalStateCanonical {
  const stored = SIGNAL_STATES.find((s) => s === signalState);
  if (stored) return stored;
  if (getRecommendationMeta(recommendation).tone !== 'hold') {
    return String(entryType ?? '').trim().toLowerCase() === 'market' ? 'ENTER_NOW' : 'ARMED';
  }
  return String(alternativeScenario ?? '').trim() ? 'WATCH' : 'NO_TRADE';
}

/** So ENTER_NOW e ARMED levam a cor da direcao: WATCH e NO_TRADE nunca parecem sinal ativo. */
export function signalStateTone(state: SignalStateCanonical, recommendation: unknown): 'buy' | 'sell' | 'hold' {
  return state === 'ENTER_NOW' || state === 'ARMED' ? getRecommendationMeta(recommendation).tone : 'hold';
}

/** Lado de uma entrada: a direcao do plano; sem plano, a da recomendacao (nunca o cenario solto). */
export function entrySide(watchPlan: unknown, recommendation: unknown): 'buy' | 'sell' | null {
  const direction = (watchPlan as { direction?: unknown } | null | undefined)?.direction;
  if (direction === 'long') return 'buy';
  if (direction === 'short') return 'sell';
  const tone = getRecommendationMeta(recommendation).tone;
  return tone === 'hold' ? null : tone;
}

/** Rotulo do estado; no ENTER_NOW, com a direcao ("Buy now" / "Sell now"). */
export function signalStateLabel(
  labels: { states: Record<SignalStateCanonical, string>; buyNow: string; sellNow: string },
  state: SignalStateCanonical,
  side: 'buy' | 'sell' | null,
): string {
  if (state === 'ENTER_NOW' && side) return side === 'buy' ? labels.buyNow : labels.sellNow;
  return labels.states[state];
}

/** Cenário de mercado. A ação WAIT pode coexistir com viés bullish ou bearish. */
export function getScenarioMeta(bias: unknown, recommendation?: unknown) {
  const key = String(bias || '').trim().toUpperCase();
  if (key === 'BULLISH' || key === 'BEARISH' || key === 'NEUTRAL') {
    return SCENARIO_META[key];
  }

  // Compatibilidade com registros antigos sem bias persistido.
  const actionTone = getRecommendationMeta(recommendation).tone;
  return actionTone === 'buy'
    ? SCENARIO_META.BULLISH
    : actionTone === 'sell'
      ? SCENARIO_META.BEARISH
      : SCENARIO_META.NEUTRAL;
}

const FOREX_CODES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF']);
const INDEX_SYMBOL = /^(NAS|NDX|US100|USTEC|US30|DJ|DOW|US500|SPX|SP500|GER|DE30|DE40|DAX|UK100|FTSE|FRA40|CAC|JP225|JPN225|NI225|NIKKEI|HK50|HSI|AUS200|EU50|ESTX|STOXX|IBOV|VIX|BOOM|CRASH|VOLATILITY|V\d|R_\d|STEP|WIN[A-Z]\d)/;

const bareSymbol = (symbol: unknown) => String(symbol || '').split(':').pop()!.toUpperCase().replace(/[^A-Z0-9_]/g, '');

/** Tamanho do pip do par de forex (0.01 no JPY, 0.0001 nos demais), com sufixo de corretora; null fora de forex. */
export function forexPipSize(symbol: unknown): number | null {
  const m = bareSymbol(symbol).match(/^([A-Z]{3})([A-Z]{3})([A-Z]{0,3})$/);
  if (!m || !FOREX_CODES.has(m[1]) || !FOREX_CODES.has(m[2]) || m[3] === 'T' || m[3] === 'C') return null;
  return m[2] === 'JPY' ? 0.01 : 0.0001;
}

export function isIndexSymbol(symbol: unknown): boolean {
  return INDEX_SYMBOL.test(bareSymbol(symbol));
}

/** Preco na unidade do ativo: indice em pontos, forex com as casas do par, ouro, cripto e o resto com "$". */
export function formatAssetPrice(value: number | null, symbol: unknown, locale: string): string {
  if (value === null || !Number.isFinite(value)) return 'N/A';
  const format = (min: number, max: number) =>
    new Intl.NumberFormat(locale, { minimumFractionDigits: min, maximumFractionDigits: max }).format(value);
  if (isIndexSymbol(symbol)) return format(0, 2);
  const pip = forexPipSize(symbol);
  if (pip !== null) return format(pip === 0.01 ? 3 : 5, pip === 0.01 ? 3 : 5);
  if (value < 1) return `$${format(5, 5)}`;
  if (value >= 500) return `$${format(2, 2)}`;
  const decimals = Math.min(Math.max((value.toString().split('.')[1] ?? '').length, 4), 5);
  return `$${format(decimals, decimals)}`;
}

/**
 * Preco para a area de transferencia e para campo de digitar: as MESMAS casas
 * decimais do texto da tela, ponto como decimal, sem milhar nem moeda.
 * Antes ia o valor cru (3642.43046) e a corretora recusava ao colar.
 */
export function plainPrice(value: number, shown: string): string {
  const digits = shown.replace(/\D/g, '');
  if (digits) {
    for (let n = 0; n <= 8; n += 1) {
      const fixed = value.toFixed(n);
      if (fixed.replace(/\D/g, '') === digits) return fixed;
    }
  }
  return String(Number(value.toFixed(value >= 1000 ? 2 : value >= 1 ? 5 : 8)));
}

/**
 * Le um preco digitado ou colado: aceita "3642.43", "3.642,43", "3,642.43",
 * "$3.642,43". Com os dois separadores, o ultimo e o decimal; so virgula e
 * decimal; varios pontos sao milhar. NaN quando nao e numero.
 */
export function parsePriceInput(raw: string): number {
  let s = raw.replace(/[\s$\u00a0\u202f]/g, '');
  if (!/^[\d.,]+$/.test(s)) return Number.NaN;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? '.' : ',';
    s = s.split(decimal === '.' ? ',' : '.').join('').replace(',', '.');
  } else if (lastComma >= 0) {
    s = s.split(',').length > 2 ? s.split(',').join('') : s.replace(',', '.');
  } else if (s.split('.').length > 2) {
    s = s.split('.').join('');
  }
  return s ? Number(s) : Number.NaN;
}

/** Distancia entre dois precos: indice em pontos, forex em pips, o resto em preco. */
export function formatAssetDistance(
  distance: number,
  symbol: unknown,
  locale: string,
  units: { points: string; pips: string },
): string {
  const n = (value: number, digits: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value);
  if (isIndexSymbol(symbol)) return units.points.replace('{n}', n(distance, 2));
  const pip = forexPipSize(symbol);
  if (pip !== null) return units.pips.replace('{n}', n(distance / pip, 1));
  const digits = distance < 1 ? 5 : 2;
  return `$${new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(distance)}`;
}

export function calcStopPercent(entry: number, stop: number): number {
  if (!Number.isFinite(entry) || entry === 0 || !Number.isFinite(stop)) {
    return 0;
  }
  // O stop SEMPRE representa perda — exibe como negativo, seja compra ou venda.
  // (Antes, em vendas o stop ficava acima da entrada e aparecia com "+", parecendo lucro.)
  return -Math.abs(((stop - entry) / Math.abs(entry)) * 100);
}

export function calcTPPercent(entry: number, tp: number): number {
  if (!Number.isFinite(entry) || entry === 0 || !Number.isFinite(tp)) {
    return 0;
  }
  return Math.abs(((tp - entry) / Math.abs(entry)) * 100);
}

/** The analysis contract supplies confluenceScore in percentage points (0..100).
 * factorsPresent is a separate field; do not infer factors or probability units
 * from a small percentage value.
 */
export function normalizeConfluenceScore(score: number): {
  percent: number;
  display: string;
} {
  if (!Number.isFinite(score)) {
    return { percent: 0, display: 'N/A' };
  }

  const percent = Math.max(0, Math.min(100, Math.round(score)));
  return { percent, display: `${percent}/100` };
}

// ─── Print tratado como historico (17/11/2026) ──────────────────────────────
// So apresentacao: a guarda de print antigo do servidor reteve as velas e a
// analise foi gravada com o tratamento de historico (evidence.historicalPrintUi;
// analise anterior a ele fica como era).

export interface HistoricalPrint {
  imagePrice: number | null;
  livePrice: number | null;
}

function evidenceOf(fullResponse: unknown): Record<string, unknown> | null {
  const evidence = fullResponse && typeof fullResponse === 'object' ? (fullResponse as Record<string, unknown>).evidence : null;
  return evidence && typeof evidence === 'object' ? (evidence as Record<string, unknown>) : null;
}

/** A analise foi gravada com o tratamento de print historico. */
export function historicalPrintUiOf(fullResponse: unknown): boolean {
  return evidenceOf(fullResponse)?.historicalPrintUi === true;
}

/** Print antigo tratado como historico: precos da imagem e ao vivo (null quando nao gravados). */
export function historicalPrintOf(fullResponse: unknown): HistoricalPrint | null {
  const evidence = evidenceOf(fullResponse);
  if (evidence?.historicalPrintUi !== true) return null;
  const stale = evidence.stalePrint;
  if (!stale || typeof stale !== 'object') return null;
  const price = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);
  const record = stale as Record<string, unknown>;
  return { imagePrice: price(record.imagePrice), livePrice: price(record.livePrice) };
}

// Motivo que fala da qualidade do dado (print, feed, velas), nao do mercado.
const DATA_QUALITY_REASON =
  /\b(screenshot|image|live (?:data|feed|price)|real[- ]time|data|feed|candles?|withheld|stale|outdated|historical|timestamp|print|imagem|dados|captura|velas|desatualizad\w*|histórico|imagen|datos|données|bougies|Daten|Kerzen|veraltet)\b|データ|スクリーンショット|画像/i;

export function isDataQualityReason(text: string): boolean {
  return DATA_QUALITY_REASON.test(text);
}

/**
 * Taxa de acerto que empata com um alvo de `r` vezes o risco, antes dos custos:
 * 1 / (1 + R), em % inteiro. 1,5R = 40%; 2R = 33%; 1R = 50%.
 */
export function breakevenWinRate(r: number): number {
  return Math.round(100 / (1 + r));
}


/** Motivos que um leitor pode dar (VETO_REASONS do backend, conferido no teste). */
export const READER_VETO_CODES = ['news', 'structure_broken', 'stale_print', 'not_a_chart', 'unclear_chart', 'conflicting_signals'] as const;
export type ReaderVetoCode = (typeof READER_VETO_CODES)[number];

/** Texto do motivo do leitor no idioma da tela; codigo desconhecido nunca aparece cru (null). */
export function readerVetoLabel(veto: unknown, labels: Record<ReaderVetoCode, string>): string | null {
  const raw = typeof veto === 'string' ? veto : (veto as { reason?: unknown } | null | undefined)?.reason;
  const code = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return (READER_VETO_CODES as readonly string[]).includes(code) ? labels[code as ReaderVetoCode] : null;
}
