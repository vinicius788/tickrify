import { displayAsset, type AIAnalysisResponse, type OpenTrade } from './api';

/**
 * Avisos do resultado (19/12/2026). A analise nunca espera resposta: nada e
 * perguntado antes de analisar. Operacao aberta do mesmo ativo ha menos de 8 h
 * e analise do mesmo ativo nas 2 h anteriores viram faixas no resultado, que
 * da para fechar. Operacao aberta ha mais de 3 dias: a pergunta vai para o My Trades.
 */
export const OPEN_TRADE_ASK_MAX_MS = 8 * 60 * 60 * 1000;
export const OPEN_TRADE_STALE_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const DISMISS_KEY = 'tickrify_open_trade_banner_dismissed';
const RECENT_DISMISS_KEY = 'tickrify_recent_banner_dismissed';
export const RECENT_SAME_ASSET_MS = 2 * 60 * 60 * 1000;
const DISMISS_MAX = 50;

/** Mesmo ativo, sem o prefixo da corretora e sem separador (FX:XAUUSD = XAU/USD). */
export function sameAssetName(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (v: string | null | undefined) =>
    displayAsset(v).toUpperCase().replace(/(\.P|PERP)$/, '').replace(/[^A-Z0-9]/g, '');
  const x = norm(a);
  return x !== 'NA' && x !== '' && x === norm(b);
}

function readIds(key: string): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function addId(key: string, id: string) {
  try {
    localStorage.setItem(key, JSON.stringify([id, ...readIds(key).filter((v) => v !== id)].slice(0, DISMISS_MAX)));
  } catch { /* storage indisponivel */ }
}

export const dismissedOpenTradeBanners = () => readIds(DISMISS_KEY);
/** Fechou a faixa: nao volta para esta operacao (neste aparelho). */
export const dismissOpenTradeBanner = (tradeAnalysisId: string) => addId(DISMISS_KEY, tradeAnalysisId);
export const dismissedRecentBanners = () => readIds(RECENT_DISMISS_KEY);
/** Fechou a faixa da analise recente: nao volta neste resultado (neste aparelho). */
export const dismissRecentBanner = (resultAnalysisId: string) => addId(RECENT_DISMISS_KEY, resultAnalysisId);

/** A operacao que a faixa do resultado mostra, ou null. */
export function openTradeToAsk(
  trades: OpenTrade[],
  resultSymbol: string | null | undefined,
  resultId: string | null | undefined,
  now = Date.now(),
  dismissed: string[] = dismissedOpenTradeBanners(),
): OpenTrade | null {
  return trades.find((tr) => {
    const age = now - new Date(tr.since).getTime();
    return tr.analysisId !== resultId
      && !dismissed.includes(tr.analysisId)
      && sameAssetName(tr.symbol, resultSymbol)
      && Number.isFinite(age) && age >= 0 && age < OPEN_TRADE_ASK_MAX_MS;
  }) ?? null;
}

/** Dias inteiros de uma operacao aberta ha mais de 3 dias; senao null. */
export function openTradeStaleDays(since: string, now = Date.now()): number | null {
  const age = now - new Date(since).getTime();
  if (!Number.isFinite(age) || age <= OPEN_TRADE_STALE_DAYS * DAY_MS) return null;
  return Math.floor(age / DAY_MS);
}

/**
 * A analise do mesmo ativo mais nova nas 2 h antes deste resultado, ou null.
 * `resultAt` e a hora do resultado (o "ha X min" conta a partir dela).
 */
export function recentAnalysisToCompare(
  analyses: Array<Pick<AIAnalysisResponse, 'id' | 'status' | 'symbol' | 'createdAt'>>,
  resultSymbol: string | null | undefined,
  resultId: string | null | undefined,
  resultAt: number,
  dismissed: string[] = dismissedRecentBanners(),
): { id: string; symbol: string | null | undefined; minutesBefore: number } | null {
  if (!resultId || dismissed.includes(resultId) || !Number.isFinite(resultAt)) return null;
  let best: { id: string; symbol: string | null | undefined; at: number } | null = null;
  for (const a of analyses) {
    const at = a.createdAt ? new Date(a.createdAt).getTime() : NaN;
    const gap = resultAt - at;
    if (a.id === resultId || a.status !== 'completed' || !Number.isFinite(gap) || gap <= 0 || gap > RECENT_SAME_ASSET_MS) continue;
    if (!sameAssetName(a.symbol, resultSymbol)) continue;
    if (!best || at > best.at) best = { id: a.id, symbol: a.symbol, at };
  }
  return best ? { id: best.id, symbol: best.symbol, minutesBefore: Math.max(1, Math.round((resultAt - best.at) / 60_000)) } : null;
}
