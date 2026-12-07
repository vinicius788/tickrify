export type Recommendation = 'BUY' | 'SELL' | 'WAIT';
export type Bias = 'bullish' | 'bearish' | 'neutral';

const BUY_HINTS = ['BUY', 'COMPRA', 'LONG', 'BULL', 'ALTA'];
const SELL_HINTS = ['SELL', 'VENDA', 'SHORT', 'BEAR', 'BAIXA'];
const WAIT_HINTS = ['WAIT', 'HOLD', 'AGUARD', 'NEUTR', 'LATERAL', 'ESPERA'];

function normalizeText(value: unknown): string {
  return String(value || '').trim().toUpperCase();
}

export function normalizeRecommendation(value: unknown): Recommendation {
  const text = normalizeText(value);

  if (!text) {
    return 'WAIT';
  }

  if (BUY_HINTS.some((hint) => text.includes(hint))) {
    return 'BUY';
  }

  if (SELL_HINTS.some((hint) => text.includes(hint))) {
    return 'SELL';
  }

  if (WAIT_HINTS.some((hint) => text.includes(hint))) {
    return 'WAIT';
  }

  return 'WAIT';
}

function recommendationToBias(recommendation: Recommendation): Bias {
  if (recommendation === 'BUY') {
    return 'bullish';
  }

  if (recommendation === 'SELL') {
    return 'bearish';
  }

  return 'neutral';
}

export function normalizeBias(value: unknown, recommendation?: Recommendation): Bias {
  const text = String(value || '').trim().toLowerCase();

  if (text === 'bullish' || text.includes('bull')) {
    return 'bullish';
  }

  if (text === 'bearish' || text.includes('bear')) {
    return 'bearish';
  }

  if (text === 'neutral' || text.includes('neut')) {
    return 'neutral';
  }

  return recommendationToBias(recommendation || 'WAIT');
}

export function normalizeConfidence(value: unknown, fallback = 50): number {
  let numeric = Number(value);

  if (!Number.isFinite(numeric) && typeof value === 'string') {
    const match = value.match(/-?\d+(?:\.\d+)?/);
    if (match) {
      numeric = Number(match[0]);
    }
  }

  if (!Number.isFinite(numeric)) {
    return clamp(fallback, 0, 100);
  }

  // Accept both scales:
  // - 0..1  => probability (e.g. 0.85 means 85%)
  // - 0..100 => percentage points
  const normalized = numeric >= 0 && numeric <= 1 ? numeric * 100 : numeric;
  return clamp(normalized, 0, 100);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function normalizeReasoning(value: unknown, fallback = 'Analise gerada sem justificativa detalhada.'): string {
  const text = String(value || '').trim();
  return text || fallback;
}

/**
 * Calcula o risco/retorno (reward por 1 unidade de risco) a partir dos níveis de preço.
 * Funciona para BUY (TP > entry > SL) e SELL (TP < entry < SL) — usa valores absolutos.
 * Retorna null quando faltam dados, são inválidos, ou o risco é zero.
 */
export function computeRiskReward(
  entry: number | null | undefined,
  stopLoss: number | null | undefined,
  takeProfit: number | null | undefined,
  side?: Recommendation,
): number | null {
  if (entry == null || stopLoss == null || takeProfit == null) {
    return null;
  }

  if (![entry, stopLoss, takeProfit].every((n) => Number.isFinite(n))) {
    return null;
  }
  if (entry <= 0 || stopLoss <= 0 || takeProfit <= 0) return null;

  const risk = Math.abs(entry - stopLoss);
  const reward = Math.abs(takeProfit - entry);

  // Um alvo do mesmo lado do stop não oferece recompensa na direção do trade.
  // A distância absoluta, sozinha, produziria um R/R falso para esse plano.
  if (risk <= 0 || reward <= 0 || (stopLoss - entry) * (takeProfit - entry) >= 0) {
    return null;
  }
  if ((side === 'BUY' && !(stopLoss < entry && takeProfit > entry)) ||
      (side === 'SELL' && !(stopLoss > entry && takeProfit < entry))) {
    return null;
  }

  const ratio = reward / risk;
  if (!Number.isFinite(ratio) || ratio <= 0) {
    return null;
  }

  // Arredonda para 2 casas para estabilidade de exibição.
  return Math.round(ratio * 100) / 100;
}

/** Níveis completos em direção oposta ao sinal ou com alvo do lado do stop. */
export function hasInvalidTradePlanLevels(
  side: Recommendation,
  entry: number | null | undefined,
  stopLoss: number | null | undefined,
  takeProfit1: number | null | undefined,
  takeProfit2: number | null | undefined,
): boolean {
  if (side === 'WAIT' || entry == null || stopLoss == null) return false;
  return [takeProfit1, takeProfit2].some(
    (target) => target != null && computeRiskReward(entry, stopLoss, target, side) === null,
  );
}

export interface PriceLevels {
  currentPrice: number;
  entry: number | null;
  stopLoss: number | null;
  takeProfit1: number | null;
  takeProfit2: number | null;
  invalidationLevel: number | null;
}

/**
 * Par de forex/metal no formato do provedor (EURUSD, XAUUSD), aceitando o
 * sufixo que a corretora poe no simbolo (XAUUSDm, EURUSD.pro, XAUUSD+).
 * Antes o regex era ancorado no fim: ouro com sufixo ficava sem candles no
 * grounding e sem outcome no sweeper (29 de 200 sinais de metais UNTRACKABLE,
 * medido em 13/10/2026). Sufixo T/C fica de fora: XXXUSDT/USDC e cripto.
 * null = nao e par de forex/metal.
 */
export function canonicalFxPair(symbol: unknown): string | null {
  const s = String(symbol ?? '').toUpperCase().replace(/[^A-Z]/g, '');
  const m = s.match(/^(XAU|XAG|EUR|GBP|AUD|NZD|USD|CAD|CHF|JPY)(USD|JPY|CHF|CAD|GBP|EUR|AUD|NZD)([A-Z]{0,5})$/);
  if (!m || m[1] === m[2] || m[3] === 'T' || m[3] === 'C') return null;
  return m[1] + m[2];
}

export type IndexName = 'NAS100' | 'US500' | 'US30' | 'GER40' | 'UK100' | 'JP225' | 'IBOV';

/**
 * Nomes de indice que as corretoras e a CME usam (07/12/2026), num lugar so:
 * classe do ativo, moeda do calendario e fonte de velas leem daqui.
 * `futures` = contrato da CME (NQ, MNQ, ES, MES), cujo preco carrega a base
 * sobre o indice a vista.
 */
const INDEX_ALIASES: ReadonlyArray<{ index: IndexName; cash: readonly string[]; futures: readonly string[] }> = [
  { index: 'NAS100', cash: ['NAS100', 'US100', 'USTECH100', 'USTECH', 'USTEC', 'NDX100', 'NDX', 'NASDAQ100', 'NASDAQ', 'NQ100', 'TECH100'], futures: ['MNQ', 'NQ'] },
  { index: 'US500', cash: ['US500', 'SPX500', 'SP500', 'USA500', 'SPX'], futures: ['MES', 'ES'] },
  { index: 'US30', cash: ['US30', 'DJ30', 'DJIA', 'DJI', 'WS30', 'WALLST30', 'DOW30', 'DOW'], futures: ['MYM', 'YM'] },
  { index: 'GER40', cash: ['GER40', 'GER30', 'DE40', 'DE30', 'DAX40', 'DAX'], futures: ['FDAX'] },
  { index: 'UK100', cash: ['UK100', 'FTSE100', 'FTSE'], futures: [] },
  { index: 'JP225', cash: ['JP225', 'JPN225', 'NIKKEI225', 'NIKKEI', 'NKY', 'NI225'], futures: [] },
  { index: 'IBOV', cash: ['IBOV'], futures: ['WIN', 'IND'] },
];
/** Depois do nome: moeda, contrato (Z6, Z26, Z2026, o 1 de NQ1!) e o sufixo da corretora. */
const INDEX_TAIL = '(?:USD)?(?:[FGHJKMNQUVXZ]\\d{1,4}|\\d)?(?:CASH|SPOT|PRO|ECN|MINI|M)?';
const INDEX_PATTERN = new RegExp(
  `^(${INDEX_ALIASES.flatMap((a) => [...a.cash, ...a.futures]).sort((a, b) => b.length - a.length).join('|')})${INDEX_TAIL}$`,
);

/** Indice com o nome e o sufixo que vierem (CME_MINI:NQ1!, NQ100.Z6, US500.cash, ^NDX); null = nao e indice. */
export function canonicalIndex(symbol: unknown): { index: IndexName; futures: boolean } | null {
  const s = String(symbol ?? '').toUpperCase().replace(/^[A-Z_]+:/, '').replace(/[^A-Z0-9]/g, '');
  const m = s.match(INDEX_PATTERN);
  if (!m) return null;
  const alias = INDEX_ALIASES.find((a) => a.cash.includes(m[1]) || a.futures.includes(m[1]))!;
  // Contrato com vencimento no nome (NQ100.Z6, US500H26) tambem e futuro.
  const dated = /[FGHJKMNQUVXZ]\d{1,4}(?:CASH|SPOT|PRO|ECN|MINI|M)?$/.test(s.slice(m[1].length).replace(/^USD/, ''));
  return { index: alias.index, futures: alias.futures.includes(m[1]) || dated };
}

const FOREX_CODES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF']);
/** Par de moedas (sem metal) ja sem o sufixo da corretora, ou null. */
const forexPairOf = (s: string): string | null => {
  const pair = canonicalFxPair(s);
  return pair && FOREX_CODES.has(pair.slice(0, 3)) ? pair : null;
};

// Faixas plausíveis por ativo. Só corrigimos erros ÓBVIOS de ordem de grandeza.
const PRICE_RANGES: Array<{ test: (s: string) => boolean; min: number; max: number }> = [
  // ── Cripto ──
  { test: (s) => s.startsWith('BTC'), min: 10_000, max: 1_000_000 },
  { test: (s) => s.startsWith('ETH'), min: 300, max: 50_000 },
  { test: (s) => s.startsWith('SOL'), min: 5, max: 5_000 },
  { test: (s) => s.startsWith('BNB'), min: 30, max: 10_000 },
  // ── Metais ──
  { test: (s) => s.includes('XAU'), min: 800, max: 6_000 }, // ouro
  { test: (s) => s.includes('XAG'), min: 3, max: 200 }, // prata
  // ── Índices globais ──
  { test: (s) => s.includes('NAS') || s === 'US100' || s.includes('NDX') || s.includes('USTEC'), min: 5_000, max: 40_000 }, // Nasdaq 100
  { test: (s) => s === 'US30' || s.includes('DJI') || s.includes('DOW') || s.includes('WALL'), min: 15_000, max: 70_000 }, // Dow
  { test: (s) => s.includes('SPX') || s === 'US500' || s.includes('SP500'), min: 1_500, max: 12_000 }, // S&P 500
  { test: (s) => s.includes('GER') || s.includes('DAX') || s === 'DE40' || s === 'DE30', min: 8_000, max: 35_000 }, // DAX
  { test: (s) => s.includes('UK100') || s.includes('FTSE'), min: 4_000, max: 15_000 }, // FTSE
  { test: (s) => s.includes('JP225') || s.includes('NIKKEI') || s.includes('JPN'), min: 15_000, max: 70_000 }, // Nikkei
  // ── Petróleo ──
  { test: (s) => s.includes('OIL') || s.includes('WTI') || s.includes('BRENT') || s.includes('USOIL'), min: 15, max: 250 },
  // ── B3 (Brasil) ──
  { test: (s) => s.startsWith('WIN') || s.includes('IBOV'), min: 70_000, max: 250_000 }, // mini índice / Ibovespa
  { test: (s) => s.startsWith('WDO') || s.startsWith('DOL'), min: 3_000, max: 9_000 }, // mini dólar
  // ── Forex ──
  // JPY (USDJPY ~150): real 90–160, faixa segura 50–300.
  { test: (s) => forexPairOf(s)?.endsWith('JPY') === true, min: 50, max: 300 },
  // demais majors (EURUSD ~1.08): real 0.5–2.0, faixa segura 0.3–3.0.
  { test: (s) => forexPairOf(s)?.endsWith('JPY') === false, min: 0.3, max: 3 },
];

/**
 * Corrige erros de ordem de grandeza na leitura de preço pela IA de visão
 * (ex.: BTC lido como 6.356 quando o real é 63.560). Multiplica TODOS os níveis
 * pelo mesmo fator de potência de 10 que traz o preço atual para a faixa plausível.
 * Conservador: só age quando há um fator de 10 limpo; caso contrário, não mexe.
 */
export function correctPriceMagnitude<T extends PriceLevels>(symbol: string, levels: T): T {
  const s = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const range = PRICE_RANGES.find((r) => r.test(s));
  const price = levels.currentPrice;

  if (!range || !Number.isFinite(price) || price <= 0) {
    return levels;
  }
  if (price >= range.min && price <= range.max) {
    return levels; // já está na faixa correta
  }

  const candidates = [10, 100, 1000, 10_000, 0.1, 0.01, 0.001, 0.0001];
  let factor: number | null = null;
  for (const f of candidates) {
    const p = price * f;
    if (p >= range.min && p <= range.max) {
      factor = f;
      break;
    }
  }
  if (factor === null) {
    return levels; // não encaixou num fator limpo → não arrisca
  }

  const scale = (v: number | null): number | null =>
    v == null || !Number.isFinite(v) ? v : v * (factor as number);

  return {
    ...levels,
    currentPrice: scale(price) as number,
    entry: scale(levels.entry),
    stopLoss: scale(levels.stopLoss),
    takeProfit1: scale(levels.takeProfit1),
    takeProfit2: scale(levels.takeProfit2),
    invalidationLevel: scale(levels.invalidationLevel),
  };
}

/**
 * Deriva o regime de mercado de forma determinística a partir do bias + força,
 * para NUNCA contradizer (ex.: nunca mais "Lateral" num mercado em tendência de baixa).
 * Respeita "volatile" quando a IA detecta volatilidade (estado distinto).
 */
export function deriveMarketRegime(aiRegime: unknown, bias: unknown, trendStrength: unknown): string {
  const ai = String(aiRegime || '').trim().toLowerCase();
  if (ai === 'volatile' || ai.includes('volát') || ai.includes('volat')) {
    return 'volatile';
  }
  const b = String(bias || '').trim().toLowerCase();
  const directional = b === 'bullish' || b === 'bearish' || b.includes('alta') || b.includes('baixa');
  const s = String(trendStrength || '').trim().toLowerCase();
  const weak = s === 'weak' || s.includes('frac');
  if (directional && !weak) {
    return 'trending';
  }
  return 'ranging';
}

// v10 (26/10/2026): "C1 PASS ...; C2 Location: FAIL ..." sem emoji. Um rotulo
// curto pode vir entre o codigo do item e o veredito.
const PASS_FAIL_ITEM = /\bC([1-7])\b[^;|\n]{0,30}?\b(PASS|FAIL)\b/giu;

/** Itens do checklist C1..C7 do v10 (numero do item -> PASS); null sem os 7 itens. */
export function parsePassFailChecklist(structureValidation: unknown): ReadonlyMap<number, boolean> | null {
  const items = new Map<number, boolean>();
  for (const m of String(structureValidation ?? '').matchAll(PASS_FAIL_ITEM)) {
    const n = Number(m[1]);
    if (!items.has(n)) items.set(n, m[2].toUpperCase() === 'PASS');
  }
  return items.size === 7 ? items : null;
}

/** PASS do checklist C1..C7 do v10; null sem os 7 itens. */
export function countPassFailChecklist(structureValidation: unknown): number | null {
  const items = parsePassFailChecklist(structureValidation);
  return items ? [...items.values()].filter(Boolean).length : null;
}

const CHECKLIST_MARKERS = '✅❌✔✖⚠⚪';
const CHECKLIST_SPLIT = new RegExp(`(?=[${CHECKLIST_MARKERS}])`, 'u');

/**
 * Itens aprovados do checklist de 7 critérios, contados como a tela conta
 * (`parseStructureChecklist` do frontend: "| N/A" vira item não avaliável).
 * null quando o texto não traz exatamente 7 itens marcados.
 */
export function countChecklistApproved(structureValidation: unknown): number | null {
  const v10 = countPassFailChecklist(structureValidation);
  if (v10 !== null) return v10;
  const text = String(structureValidation ?? '').replace(/\|\s*(N\/A)\b/giu, ' ⚪ $1');
  const items = text
    .split(CHECKLIST_SPLIT)
    .map((chunk) => chunk.trim())
    .filter((chunk) => CHECKLIST_MARKERS.includes(chunk.charAt(0)) &&
      chunk.slice(1).replace(/^️/, '').trim() !== '');
  if (items.length !== 7) return null;
  return items.filter((chunk) => chunk.startsWith('✅') || chunk.startsWith('✔')).length;
}

/**
 * Reconcilia a confluência numérica com o checklist textual. O modelo às vezes
 * escreve "✅×7 → 7/7" no structureValidation mas zera confluenceScore/factorsPresent
 * (visto em produção: painel "0/100" ao lado de checklist 7/7). Quando os números
 * vêm zerados e o texto tem placar, o texto vence.
 * 19/10/2026: com os 7 itens marcados e um total declarado diferente (respostas
 * reais com 6 ✅ e "factorsPresent: 5"), a contagem da lista vence. É a lista
 * que o usuário lê; o total errado alimentava o teto de confiança.
 */
export function reconcileConfluence(
  structureValidation: unknown,
  confluenceScore: number,
  factorsPresent: number,
): { confluenceScore: number; factorsPresent: number } {
  const approved = countChecklistApproved(structureValidation);
  // A complete checklist determines BOTH derived values, including zero passes.
  // Matching factorsPresent does not make an inflated/model score trustworthy.
  if (approved !== null) {
    return { confluenceScore: Math.round((approved / 7) * 10000) / 100, factorsPresent: approved };
  }
  if (factorsPresent > 0 || confluenceScore > 0) {
    return { confluenceScore, factorsPresent };
  }
  const text = String(structureValidation || '');
  const scored = text.match(/([0-7])\s*\/\s*7/);
  let n = scored ? parseInt(scored[1], 10) : 0;
  if (!n) {
    const checks = (text.match(/✅/g) || []).length;
    if (checks > 0) {
      n = Math.min(checks, 7);
    }
  }
  if (n > 0 && n <= 7) {
    return { confluenceScore: Math.round((n / 7) * 100), factorsPresent: n };
  }
  return { confluenceScore, factorsPresent };
}

export interface TargetProbabilities {
  probabilityTp1: number | null;
  probabilityTp2: number | null;
  probabilityStop: number | null;
}

/**
 * Normaliza as probabilidades por alvo (TP1/TP2/Stop) vindas do modelo.
 *
 * Regras:
 * - Aceita escala 0..1 (probabilidade) ou 0..100 (pontos percentuais).
 * - 0, negativo, >100 ou não-numérico = "não preenchido" (evita o bug "0%/0%/0%").
 * - Sem plano de trade (entry ausente, ex.: HOLD/WAIT) → tudo null (a UI esconde a seção).
 * - Não fabrica probabilidades a partir de confiança: se algum campo falta, omite o trio.
 * - TP2 é subconjunto de TP1; TP1 e Stop são eventos exclusivos. Omite trios
 *   que violam essas relações, com 1 ponto de tolerância para arredondamento.
 */
export function normalizeTargetProbabilities(
  raw: { tp1?: unknown; tp2?: unknown; stop?: unknown },
  options: { hasTradePlan: boolean },
): TargetProbabilities {
  const unavailable = { probabilityTp1: null, probabilityTp2: null, probabilityStop: null };
  if (!options.hasTradePlan) {
    return unavailable;
  }

  const toPct = (value: unknown): number | null => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0 || n > 100) {
      return null;
    }
    const pct = n <= 1 ? n * 100 : n;
    return clamp(Math.round(pct), 1, 99);
  };

  const tp1 = toPct(raw.tp1);
  const stop = toPct(raw.stop);
  const tp2 = toPct(raw.tp2);
  if (tp1 === null || tp2 === null || stop === null || tp2 > tp1 || tp1 + stop > 101) return unavailable;

  return { probabilityTp1: tp1, probabilityTp2: tp2, probabilityStop: stop };
}

/** Formata um R/R numérico como "1:X.X" (ex.: 2.3 -> "1:2.3"). */
export function formatRiskReward(ratio: number | null | undefined): string | null {
  if (ratio == null || !Number.isFinite(ratio)) {
    return null;
  }
  return `1:${ratio.toFixed(1)}`;
}

export interface LevelPercents {
  stopLossPercent: number | null;
  takeProfit1Percent: number | null;
  takeProfit2Percent: number | null;
}

/**
 * Distancia percentual de cada nivel ate a entrada, calculada pelos precos
 * (19/10/2026). Antes vinha pronta do modelo, que trocava o sinal do stop em
 * vendas e as vezes errava o valor (8 de 83 planos de teste). Mesma convencao
 * da tela (trading-ui.ts): stop sempre negativo, alvos positivos, 2 casas.
 */
export function computeLevelPercents(
  entry: number | null | undefined,
  stopLoss: number | null | undefined,
  takeProfit1: number | null | undefined,
  takeProfit2: number | null | undefined,
): LevelPercents {
  const valid = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
  const distance = (level: number | null | undefined): number | null =>
    valid(entry) && valid(level) ? Math.round((Math.abs(level - entry) / entry) * 10000) / 100 : null;
  const stop = distance(stopLoss);
  return {
    stopLossPercent: stop === null ? null : stop === 0 ? 0 : -stop,
    takeProfit1Percent: distance(takeProfit1),
    takeProfit2Percent: distance(takeProfit2),
  };
}

export function parseJsonFromContent(content: string): Record<string, any> | null {
  const trimmed = String(content || '').trim();
  if (!trimmed) {
    return null;
  }

  const withoutCodeFence = trimmed
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const candidates = [withoutCodeFence];
  const match = withoutCodeFence.match(/\{[\s\S]*\}/);
  if (match) {
    candidates.push(match[0]);
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, any>;
      }
    } catch {
      continue;
    }
  }

  return null;
}

/**
 * Simbolos legados em portugues -> ticker padrao.
 *
 * Existe porque a vitrine publica mostrava **"Ouro/Dolar"** num site cujo idioma
 * e ingles desde jun/2026 (achado em 17/08/2026, lendo a landing no navegador).
 * O nome vem da epoca em que o produto era PT-BR e esta gravado DENTRO do JSON
 * `Analysis.result` — nao ha coluna `symbol`, entao UPDATE em SQL exigiria
 * reescrever JSON linha a linha. Normalizar na leitura resolve todos os
 * registros antigos de uma vez e nao volta a acontecer.
 *
 * Chave sem acento e em minusculas; valor no formato que o mercado usa.
 */
const LEGACY_SYMBOLS: Record<string, string> = {
  'ouro/dolar': 'XAUUSD',
  ouro: 'XAUUSD',
  'prata/dolar': 'XAGUSD',
  prata: 'XAGUSD',
  'euro/dolar': 'EURUSD',
  'libra/dolar': 'GBPUSD',
  'dolar/iene': 'USDJPY',
  'bitcoin/dolar': 'BTCUSD',
  bitcoin: 'BTCUSD',
  petroleo: 'USOIL',
};

/** Devolve o ticker padrao. Simbolo desconhecido passa intacto; vazio vira 'N/A'. */
export function normalizeSymbol(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return 'N/A';
  const chave = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return LEGACY_SYMBOLS[chave] ?? raw;
}
