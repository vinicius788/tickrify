/**
 * Resumo escrito pelo codigo (motor de entrada pelas velas, 23/11/2026).
 * A frase sai de `result.codeSummary`, nos 6 idiomas, com os numeros finais do
 * motor. A prosa do modelo fica so no painel tecnico: uma fonte de verdade.
 */
import type { CandleBias, CodeSummary, CodeSummaryAction } from './api';

/** Textos de `t.analysis.result.codeSummary`. */
export interface CodeSummaryTexts {
  label: Record<CodeSummaryAction, string>;
  lead: Record<CodeSummaryAction, string>;
  stop: string;
  target1: string;
  target2: string;
  turnsBuy: string;
  turnsSell: string;
  flipped: string;
  underPressure: string;
  reasons: Record<string, string>;
}

export function isCodeSummary(value: unknown): value is CodeSummary {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.action === 'string' && v.action in ACTION_SET;
}

const ACTION_SET: Record<CodeSummaryAction, true> = {
  buy_now: true, sell_now: true, buy_pullback: true, sell_pullback: true, buy_breakout: true, sell_breakout: true, wait: true,
};

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');

export interface CodeSummaryView {
  /** Frase completa para a tela. */
  text: string;
  /** So o estado e o motivo, sem preco: serve ao card de compartilhar. */
  headline: string;
}

/** Monta o resumo. `formatPrice` devolve '' para numero nulo. */
export function buildCodeSummaryText(
  cs: CodeSummary,
  texts: CodeSummaryTexts,
  formatPrice: (value: number | null) => string,
): CodeSummaryView {
  const px = (v: number | null) => (v === null || v === undefined ? '' : formatPrice(v));
  const parts: string[] = [];
  const entry = px(cs.entry);
  const level = px(cs.level);
  const needsLevel = cs.action.endsWith('_pullback') || cs.action.endsWith('_breakout');
  const reason = cs.waitReason ? texts.reasons[cs.waitReason] ?? '' : '';

  if (cs.action === 'wait') {
    parts.push(texts.lead.wait);
    if (reason) parts.push(reason);
    const buy = px(cs.turnsBuyAbove);
    const sell = px(cs.turnsSellBelow);
    if (buy) parts.push(fill(texts.turnsBuy, { price: buy }));
    if (sell) parts.push(fill(texts.turnsSell, { price: sell }));
  } else {
    // Sem o numero da frase, cai no rotulo (nunca deixa "{entry}" ou "at ." na tela).
    parts.push(entry && (!needsLevel || level) ? fill(texts.lead[cs.action], { entry, level }) : `${texts.label[cs.action]}.`);
    if (cs.stopLoss !== null) parts.push(fill(texts.stop, { stop: px(cs.stopLoss) }));
    if (cs.takeProfit1 !== null) parts.push(fill(texts.target1, { tp1: px(cs.takeProfit1) }));
    if (cs.takeProfit2 !== null) parts.push(fill(texts.target2, { tp2: px(cs.takeProfit2) }));
  }
  if (cs.flippedFromPrior) parts.push(texts.flipped);
  if (cs.priorUnderPressure) parts.push(texts.underPressure);

  const headline = cs.action === 'wait' ? [texts.lead.wait, reason].filter(Boolean).join(' ') : `${texts.label[cs.action]}.`;
  return { text: parts.filter(Boolean).join(' '), headline };
}

/** Tempo grafico da direcao; analise antiga nao grava a escada e usava sempre o 4h. */
export const directionTimeframe = (bias: CandleBias | null | undefined): string => bias?.timeframes?.direction ?? '4h';

export type BiasLineKey = 'htfUp' | 'htfDown' | 'structUp' | 'structDown' | 'aboveEma' | 'belowEma' | 'htfAboveEma' | 'htfBelowEma';

/** Argumentos de cada lado, so dos dados das velas; no maximo 3 por coluna. */
export function biasArguments(bias: CandleBias | null | undefined): { buy: BiasLineKey[]; sell: BiasLineKey[] } {
  if (!bias) return { buy: [], sell: [] };
  const buy: BiasLineKey[] = [];
  const sell: BiasLineKey[] = [];
  if (bias.htfTrend === 'uptrend') buy.push('htfUp');
  if (bias.htfTrend === 'downtrend') sell.push('htfDown');
  if (bias.structure === 'up') buy.push('structUp');
  if (bias.structure === 'down') sell.push('structDown');
  if (bias.vsEma50 === 'above') buy.push('aboveEma');
  if (bias.vsEma50 === 'below') sell.push('belowEma');
  if (bias.htfVsEma50 === 'above') buy.push('htfAboveEma');
  if (bias.htfVsEma50 === 'below') sell.push('htfBelowEma');
  return { buy: buy.slice(0, 3), sell: sell.slice(0, 3) };
}

/** Textos de `t.analysis.result.quick`. */
export interface QuickTopTexts {
  noTradeFallback: string;
  nextLevel: string;
  entry: string;
  nextBreakoutAbove: string;
  nextBreakoutBelow: string;
  nextBoth: string;
  nextAbove: string;
  nextBelow: string;
}

export interface QuickTopLevel {
  price: number;
  /** watch = nivel do plano (alerta de entrada); turn = nivel que viraria a leitura (alerta de preco). */
  kind: 'watch' | 'turn';
}

export interface QuickTop {
  /** Linha 1: o motivo em linguagem simples. */
  reason: string;
  /** Linha 2: onde vale olhar de novo; null sem nivel calculado pelo motor. */
  next: string | null;
  /** Niveis do alerta de um toque, os mesmos da linha 2. */
  levels: QuickTopLevel[];
}

const positive = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/**
 * Topo curto do No trade e do Watch (16/12/2026): no maximo 2 linhas, so com o
 * que o motor ja gravou. No trade: motivo do codigo e os niveis que virariam a
 * leitura (`turnsBuyAbove`/`turnsSellBelow`). Watch: a linha do plano da tela
 * (`watchHeadline`) e o nivel do alerta automatico (borda da area); com o preco ja
 * dentro da area, so a linha. Sem nivel, so o motivo.
 */
export function buildQuickTop(
  input: {
    state: 'NO_TRADE' | 'WATCH';
    codeSummary: CodeSummary | null;
    watchPlan: { direction: 'long' | 'short'; triggerType: string; zoneLow: number; zoneHigh: number } | null;
    /** Entrada mostrada na faixa do grafico ("Level to wait for"): o topo repete o mesmo numero. */
    watchEntry?: number | null;
    watchHeadline?: string | null;
    currentPrice?: number | null;
    fallbackReason?: string | null;
  },
  reasons: Record<string, string>,
  texts: QuickTopTexts,
  formatPrice: (value: number) => string,
): QuickTop {
  const fill = (template: string, values: Record<string, string>) =>
    template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');
  if (input.state === 'WATCH' && input.watchPlan) {
    const plan = input.watchPlan;
    const level = plan.direction === 'long' ? plan.zoneHigh : plan.zoneLow;
    const reason = input.watchHeadline?.trim() || texts.noTradeFallback;
    const price = input.currentPrice;
    const insideZone = positive(price) && price >= plan.zoneLow && price <= plan.zoneHigh;
    if (!positive(level) || insideZone) return { reason, next: null, levels: [] };
    const template = plan.triggerType === 'breakout_close'
      ? plan.direction === 'long' ? texts.nextBreakoutAbove : texts.nextBreakoutBelow
      : texts.nextLevel;
    const entry = input.watchEntry;
    const entryLine = positive(entry) && formatPrice(entry) !== formatPrice(level) ? ` ${fill(texts.entry, { entry: formatPrice(entry) })}` : '';
    return { reason, next: fill(template, { price: formatPrice(level) }) + entryLine, levels: [{ price: level, kind: 'watch' }] };
  }
  const cs = input.codeSummary;
  const coded = cs?.waitReason ? reasons[cs.waitReason] : undefined;
  const reason = coded || input.fallbackReason?.trim() || texts.noTradeFallback;
  const buy = cs && positive(cs.turnsBuyAbove) ? cs.turnsBuyAbove : null;
  const sell = cs && positive(cs.turnsSellBelow) ? cs.turnsSellBelow : null;
  const levels: QuickTopLevel[] = [
    ...(buy !== null ? [{ price: buy, kind: 'turn' as const }] : []),
    ...(sell !== null ? [{ price: sell, kind: 'turn' as const }] : []),
  ];
  const next = buy !== null && sell !== null
    ? fill(texts.nextBoth, { buy: formatPrice(buy), sell: formatPrice(sell) })
    : buy !== null ? fill(texts.nextAbove, { price: formatPrice(buy) })
      : sell !== null ? fill(texts.nextBelow, { price: formatPrice(sell) })
        : null;
  return { reason, next, levels };
}
