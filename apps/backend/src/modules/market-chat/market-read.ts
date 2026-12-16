/**
 * Market chat: leitura deterministica das velas spot da Binance (16/12/2026).
 * Portado de `_local/estudo-analise-rapida/proto.py`: tendencia (preco x MM200 e
 * inclinacao da MM50), ATR(14), niveis com distancia em % e em ATR, regime.
 * Nada aqui chama rede nem modelo: entra vela, sai numero. Os numeros saem
 * arredondados de proposito: o modelo copia o que recebe, e o teste de
 * "nenhum numero inventado" compara a resposta com estes valores.
 */

/** [openTime ms, open, high, low, close]; mais antiga primeiro. */
export type Bar = [number, number, number, number, number];

export const MARKET_CHAT_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT'] as const;
export type ChatSymbol = (typeof MARKET_CHAT_SYMBOLS)[number];
export const MARKET_CHAT_TIMEFRAMES = ['15m', '1h', '4h', '1d', '1w'] as const;
export type ChatTimeframe = (typeof MARKET_CHAT_TIMEFRAMES)[number];

export const TF_MS: Record<ChatTimeframe, number> = {
  '15m': 15 * 60_000,
  '1h': 3_600_000,
  '4h': 4 * 3_600_000,
  '1d': 86_400_000,
  '1w': 7 * 86_400_000,
};

const DAY = 86_400_000;

export type TrendDir = 'alta' | 'baixa' | 'lateral';
export interface Trend {
  direcao: TrendDir;
  preco_vs_mm200_pct: number | null;
  inclinacao_mm50_pct: number | null;
  motivo?: 'velas_insuficientes';
}

export interface Level {
  tipo: string;
  preco: number;
  /** Lado do nivel em relacao ao preco atual (acima = resistencia, abaixo = suporte). */
  lado: 'acima' | 'abaixo';
  dist_pct: number;
  dist_atr: number;
}

/** Casas decimais do preco: 2 acima de 100, 4 acima de 1, 5 abaixo (DOGE, XRP). */
export function priceDecimals(price: number): number {
  const p = Math.abs(price);
  if (p >= 100) return 2;
  if (p >= 1) return 4;
  return 5;
}

export function round(value: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

export const roundPrice = (value: number, ref = value) => round(value, priceDecimals(ref));
const pct = (value: number) => round(value, 2);

/** Velas fechadas ate `nowMs` (a vela aberta sai). */
export function closedBars(bars: Bar[], tf: ChatTimeframe, nowMs: number): Bar[] {
  return bars.filter((b) => b[0] + TF_MS[tf] <= nowMs);
}

export function sma(values: number[], n: number, end = values.length): number | null {
  if (end < n) return null;
  let s = 0;
  for (let i = end - n; i < end; i++) s += values[i];
  return s / n;
}

/** ATR(n) por media simples do true range (igual ao proto.py). Serie alinhada com `bars`. */
export function atrSeries(bars: Bar[], n = 14): Array<number | null> {
  const tr = bars.map((b, i) => {
    if (i === 0) return b[2] - b[3];
    const pc = bars[i - 1][4];
    return Math.max(b[2] - b[3], Math.abs(b[2] - pc), Math.abs(b[3] - pc));
  });
  return tr.map((_, i) => (i + 1 < n + 1 ? null : sma(tr, n, i + 1)));
}

export function lastAtr(bars: Bar[], n = 14): number | null {
  const s = atrSeries(bars, n);
  return s.length ? s[s.length - 1] : null;
}

/** Alta: preco acima da MM200 e MM50 subindo (10 velas). Baixa: o espelho. Resto: lateral. */
export function trend(closed: Bar[]): Trend {
  const c = closed.map((b) => b[4]);
  if (c.length < 211) return { direcao: 'lateral', preco_vs_mm200_pct: null, inclinacao_mm50_pct: null, motivo: 'velas_insuficientes' };
  const mm200 = sma(c, 200) as number;
  const mm50 = sma(c, 50) as number;
  const mm50Before = sma(c, 50, c.length - 10) as number;
  const px = c[c.length - 1];
  const slope = mm50 - mm50Before;
  const direcao: TrendDir = px > mm200 && slope > 0 ? 'alta' : px < mm200 && slope < 0 ? 'baixa' : 'lateral';
  return { direcao, preco_vs_mm200_pct: pct((px / mm200 - 1) * 100), inclinacao_mm50_pct: pct((slope / mm50Before) * 100) };
}

/** Passo dos numeros redondos: maior 1, 2 ou 5 x 10^k que cabe no ATR diario. */
export function roundStep(atrD1: number): number {
  const s = 10 ** Math.floor(Math.log10(atrD1));
  for (const m of [5, 2, 1]) if (s * m <= atrD1) return s * m;
  return s;
}

/** Fractal de 2 velas de cada lado; devolve os `keep` mais recentes de cada lado. */
export function swings(closed: Bar[], n = 2, keep = 3): { altas: number[]; baixas: number[] } {
  const altas: number[] = [];
  const baixas: number[] = [];
  for (let i = n; i < closed.length - n; i++) {
    const win = closed.slice(i - n, i + n + 1);
    if (closed[i][2] === Math.max(...win.map((b) => b[2]))) altas.push(closed[i][2]);
    if (closed[i][3] === Math.min(...win.map((b) => b[3]))) baixas.push(closed[i][3]);
  }
  return { altas: altas.slice(-keep), baixas: baixas.slice(-keep) };
}

export interface Range {
  variacao_pct: number;
  maxima: number;
  minima: number;
  abertura: number;
}

function rangeOf(bars: Bar[], price: number): Range | null {
  if (!bars.length) return null;
  const open = bars[0][1];
  const hi = Math.max(...bars.map((b) => b[2]), price);
  const lo = Math.min(...bars.map((b) => b[3]), price);
  return { variacao_pct: pct((price / open - 1) * 100), maxima: roundPrice(hi, price), minima: roundPrice(lo, price), abertura: roundPrice(open, price) };
}

const startOfUtcDay = (ms: number) => Math.floor(ms / DAY) * DAY;
/** Semana da Binance: comeca segunda 00:00 UTC. */
export function startOfUtcWeek(ms: number): number {
  const d = startOfUtcDay(ms);
  const dow = (new Date(d).getUTCDay() + 6) % 7;
  return d - dow * DAY;
}
const startOfUtcMonth = (ms: number) => {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};

export interface Overview {
  ativo: ChatSymbol;
  preco: number;
  hora_utc: string;
  hoje: Range | null;
  semana: Range | null;
  mes: Range | null;
  tendencia: { '4h': Trend; '1d': Trend; '1w': Trend };
  volatilidade: { regime: 'baixa' | 'normal' | 'alta'; atr_1d: number | null; atr_1d_pct: number | null; atr_1d_media_20d: number | null; razao: number | null };
}

/** Regime: ATR(14) do 1d contra a media dele nos ultimos 20 dias. */
export function volatilityRegime(d1Closed: Bar[], price: number): Overview['volatilidade'] {
  const s = atrSeries(d1Closed).filter((v): v is number => v !== null);
  if (s.length < 20) return { regime: 'normal', atr_1d: null, atr_1d_pct: null, atr_1d_media_20d: null, razao: null };
  const last = s[s.length - 1];
  const avg = s.slice(-20).reduce((a, b) => a + b, 0) / 20;
  const ratio = last / avg;
  return {
    regime: ratio < 0.8 ? 'baixa' : ratio > 1.2 ? 'alta' : 'normal',
    atr_1d: roundPrice(last, price),
    atr_1d_pct: pct((last / price) * 100),
    atr_1d_media_20d: roundPrice(avg, price),
    razao: round(ratio, 2),
  };
}

export interface OverviewInput {
  h4: Bar[];
  d1: Bar[];
  w1: Bar[];
  /** Velas de 15m do dia corrente (preco atual = ultimo fechamento). */
  m15: Bar[];
  nowMs: number;
}

export function overview(ativo: ChatSymbol, input: OverviewInput): Overview {
  const { nowMs } = input;
  const live = input.m15.length ? input.m15 : input.h4;
  const price = live[live.length - 1][4];
  const today = input.m15.filter((b) => b[0] >= startOfUtcDay(nowMs));
  const week = input.h4.filter((b) => b[0] >= startOfUtcWeek(nowMs));
  const month = input.d1.filter((b) => b[0] >= startOfUtcMonth(nowMs));
  const d1Closed = closedBars(input.d1, '1d', nowMs);
  return {
    ativo,
    preco: roundPrice(price),
    hora_utc: new Date(nowMs).toISOString().slice(0, 16).replace('T', ' '),
    hoje: rangeOf(today, price),
    semana: rangeOf(week, price),
    mes: rangeOf(month, price),
    tendencia: {
      '4h': trend(closedBars(input.h4, '4h', nowMs)),
      '1d': trend(d1Closed),
      '1w': trend(closedBars(input.w1, '1w', nowMs)),
    },
    volatilidade: volatilityRegime(d1Closed, price),
  };
}

export interface Evaluation {
  ativo: ChatSymbol;
  tempo_grafico: ChatTimeframe;
  preco: number;
  atr: number | null;
  atr_pct: number | null;
  tendencia: Trend;
  niveis: Level[];
  faixa_do_dia: { maxima: number; minima: number; posicao_pct: number | null } | null;
}

export interface EvaluationInput {
  tf: Bar[];
  d1: Bar[];
  w1: Bar[];
  m15: Bar[];
  nowMs: number;
}

/** Os 4 niveis mais proximos do preco, de qualquer lado. */
export function nearestLevels(candidates: Array<{ tipo: string; preco: number }>, price: number, atr: number | null, take = 4): Level[] {
  const seen = new Set<number>();
  return candidates
    .filter((c) => Number.isFinite(c.preco) && c.preco > 0)
    .map((c) => ({ ...c, preco: roundPrice(c.preco, price) }))
    .filter((c) => (seen.has(c.preco) ? false : (seen.add(c.preco), true)))
    .sort((a, b) => Math.abs(a.preco - price) - Math.abs(b.preco - price))
    .slice(0, take)
    .map((c) => ({
      tipo: c.tipo,
      preco: c.preco,
      lado: c.preco >= price ? ('acima' as const) : ('abaixo' as const),
      dist_pct: pct(((c.preco - price) / price) * 100),
      dist_atr: atr ? round((c.preco - price) / atr, 2) : 0,
    }));
}

/** Nome do topo/fundo pelo lado do preco: rompido vira "antigo" e troca de papel. */
export function swingKind(kind: 'topo' | 'fundo', level: number, price: number): string {
  if (kind === 'topo') return level < price ? 'antigo_topo' : 'topo_recente';
  return level > price ? 'antigo_fundo' : 'fundo_recente';
}

export function evaluate(ativo: ChatSymbol, timeframe: ChatTimeframe, input: EvaluationInput): Evaluation {
  const { nowMs } = input;
  const closed = closedBars(input.tf, timeframe, nowMs);
  const live = input.m15.length ? input.m15 : input.tf;
  const price = live[live.length - 1][4];
  const atr = lastAtr(closed);
  const candidates: Array<{ tipo: string; preco: number }> = [];
  const d1Closed = closedBars(input.d1, '1d', nowMs);
  const yesterday = d1Closed[d1Closed.length - 1];
  if (yesterday) candidates.push({ tipo: 'maxima_de_ontem', preco: yesterday[2] }, { tipo: 'minima_de_ontem', preco: yesterday[3] });
  const w1Closed = closedBars(input.w1, '1w', nowMs);
  const lastWeek = w1Closed[w1Closed.length - 1];
  if (lastWeek) candidates.push({ tipo: 'maxima_da_semana_passada', preco: lastWeek[2] }, { tipo: 'minima_da_semana_passada', preco: lastWeek[3] });
  const sw = swings(closed.slice(-300));
  // Topo que ficou abaixo do preco virou suporte; fundo acima virou resistencia.
  sw.altas.forEach((p) => candidates.push({ tipo: swingKind('topo', p, price), preco: p }));
  sw.baixas.forEach((p) => candidates.push({ tipo: swingKind('fundo', p, price), preco: p }));
  const atrD1 = lastAtr(d1Closed);
  if (atrD1 && atrD1 > 0) {
    const step = roundStep(atrD1);
    const base = Math.floor(price / step) * step;
    candidates.push({ tipo: 'numero_redondo', preco: base }, { tipo: 'numero_redondo', preco: base + step });
  }
  const today = input.m15.filter((b) => b[0] >= startOfUtcDay(nowMs));
  let faixa: Evaluation['faixa_do_dia'] = null;
  if (today.length) {
    const hi = Math.max(...today.map((b) => b[2]));
    const lo = Math.min(...today.map((b) => b[3]));
    faixa = { maxima: roundPrice(hi, price), minima: roundPrice(lo, price), posicao_pct: hi > lo ? Math.round(((price - lo) / (hi - lo)) * 100) : null };
  }
  return {
    ativo,
    tempo_grafico: timeframe,
    preco: roundPrice(price),
    atr: atr === null ? null : roundPrice(atr, price),
    atr_pct: atr === null ? null : pct((atr / price) * 100),
    tendencia: trend(closed),
    niveis: nearestLevels(candidates, price, atr),
    faixa_do_dia: faixa,
  };
}

export interface PositionSize {
  ativo: string;
  entrada: number;
  stop: number;
  conta: number;
  risco_pct: number;
  risco_valor: number;
  distancia_stop_pct: number;
  quantidade: number;
  valor_posicao: number;
  alavancagem_necessaria: number;
}

/** Tamanho da posicao: arriscar `risco_pct` da conta entre a entrada e o stop. */
export function positionSize(ativo: string, entrada: number, stop: number, conta: number, riscoPct: number): PositionSize | { erro: string } {
  if (![entrada, stop, conta, riscoPct].every((v) => Number.isFinite(v) && v > 0)) return { erro: 'valores_invalidos' };
  if (entrada === stop) return { erro: 'entrada_igual_ao_stop' };
  if (riscoPct > 100) return { erro: 'risco_acima_de_100' };
  const riskValue = (conta * riscoPct) / 100;
  const qty = riskValue / Math.abs(entrada - stop);
  const notional = qty * entrada;
  return {
    ativo,
    entrada,
    stop,
    conta,
    risco_pct: riscoPct,
    risco_valor: round(riskValue, 2),
    distancia_stop_pct: pct((Math.abs(entrada - stop) / entrada) * 100),
    quantidade: round(qty, qty >= 100 ? 2 : qty >= 1 ? 4 : 6),
    valor_posicao: round(notional, 2),
    alavancagem_necessaria: round(notional / conta, 2),
  };
}
