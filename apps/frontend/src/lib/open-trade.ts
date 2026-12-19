import { displayAsset, type OpenTrade } from './api';

/**
 * Aviso de operacao aberta (19/12/2026). A analise nunca espera resposta: o
 * resultado ganha uma faixa so quando a operacao e do mesmo ativo e abriu ha
 * menos de 8 h. Mais velha que 3 dias, a pergunta vai para o My Trades.
 */
export const OPEN_TRADE_ASK_MAX_MS = 8 * 60 * 60 * 1000;
export const OPEN_TRADE_STALE_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const DISMISS_KEY = 'tickrify_open_trade_banner_dismissed';
const DISMISS_MAX = 50;

/** Mesmo ativo, sem o prefixo da corretora e sem separador (FX:XAUUSD = XAU/USD). */
export function sameAssetName(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (v: string | null | undefined) =>
    displayAsset(v).toUpperCase().replace(/(\.P|PERP)$/, '').replace(/[^A-Z0-9]/g, '');
  const x = norm(a);
  return x !== 'NA' && x !== '' && x === norm(b);
}

export function dismissedOpenTradeBanners(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(DISMISS_KEY) || '[]');
    return Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** Fechou a faixa: nao volta para esta operacao (neste aparelho). */
export function dismissOpenTradeBanner(analysisId: string) {
  try {
    const next = [analysisId, ...dismissedOpenTradeBanners().filter((id) => id !== analysisId)].slice(0, DISMISS_MAX);
    localStorage.setItem(DISMISS_KEY, JSON.stringify(next));
  } catch { /* storage indisponivel */ }
}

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
