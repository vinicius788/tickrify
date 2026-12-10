/**
 * Simbolo do mercado ao lado do nome do ativo (09/12/2026): bandeiras do par de
 * forex, logo da moeda base na cripto, barra de ouro/prata e bandeira do pais
 * no indice. Desconhecido = iniciais. Os SVGs moram em `public/asset-icons/`
 * (licencas em `LICENSES.txt` la dentro) e saem do proprio site: o canvas do
 * compartilhar nunca fica "tainted" e nada e buscado de fora.
 *
 * Usado pelo renderer unico (`lib/share-card.ts`) e pelo `AssetMark` das linhas.
 */

const BASE = '/asset-icons';

/** Moeda de forex -> bandeira (euro = bandeira da UE). */
const CURRENCY_FLAG: Record<string, string> = {
  USD: 'us', EUR: 'eu', GBP: 'gb', JPY: 'jp', AUD: 'au', NZD: 'nz', CAD: 'ca', CHF: 'ch',
};

/**
 * Mesmo criterio do `canonicalFxPair` do backend (`analysis-normalizer.ts`): o
 * frontend nao importa o backend, entao a regra vem copiada aqui. Aceita sufixo
 * de corretora; `T`/`C` no fim (USDT, USDC) nao e forex.
 */
export function canonicalFxPair(symbol: unknown): string | null {
  const s = String(symbol ?? '').toUpperCase().replace(/[^A-Z]/g, '');
  const m = s.match(/^(XAU|XAG|EUR|GBP|AUD|NZD|USD|CAD|CHF|JPY)(USD|JPY|CHF|CAD|GBP|EUR|AUD|NZD)([A-Z]{0,5})$/);
  if (!m || m[1] === m[2] || m[3] === 'T' || m[3] === 'C') return null;
  return m[1] + m[2];
}

/** Nomes de indice das corretoras (mesma lista do `canonicalIndex` do backend) -> pais. */
const INDEX_FLAGS: ReadonlyArray<{ names: readonly string[]; flag: string }> = [
  { names: ['NAS100', 'US100', 'USTECH100', 'USTECH', 'USTEC', 'NDX100', 'NDX', 'NASDAQ100', 'NASDAQ', 'NQ100', 'TECH100', 'MNQ', 'NQ'], flag: 'us' },
  { names: ['US500', 'SPX500', 'SP500', 'USA500', 'SPX', 'MES', 'ES'], flag: 'us' },
  { names: ['US30', 'DJ30', 'DJIA', 'DJI', 'WS30', 'WALLST30', 'DOW30', 'DOW', 'MYM', 'YM'], flag: 'us' },
  { names: ['GER40', 'GER30', 'DE40', 'DE30', 'DAX40', 'DAX', 'FDAX'], flag: 'de' },
  { names: ['UK100', 'FTSE100', 'FTSE'], flag: 'gb' },
  { names: ['JP225', 'JPN225', 'NIKKEI225', 'NIKKEI', 'NKY', 'NI225'], flag: 'jp' },
  { names: ['IBOV', 'WIN', 'IND'], flag: 'br' },
];
const INDEX_NAMES = INDEX_FLAGS.flatMap((x) => x.names.map((name) => ({ name, flag: x.flag }))).sort((a, b) => b.name.length - a.name.length);
const INDEX_TAIL = /^(?:USD)?(?:[FGHJKMNQUVXZ]\d{1,4}|\d)?(?:CASH|SPOT|PRO|ECN|MINI|M)?$/;

/** Logos guardados (cryptocurrency-icons, CC0). Moeda fora da lista = iniciais. */
const CRYPTO = new Set(['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'ADA', 'DOGE', 'LTC', 'AVAX', 'DOT', 'LINK', 'TRX', 'MATIC', 'BCH', 'XLM', 'ATOM', 'UNI', 'ETC']);
/** Uma moeda de cotacao no fim (BTCUSDT, ETHUSD, SOLUSDC), com ou sem PERP da corretora. */
const CRYPTO_QUOTE = /^([A-Z0-9]+?)(?:USDT|USDC|BUSD|FDUSD|USD|EUR)(?:PERP)?$/;

export type AssetMark =
  | { kind: 'pair'; icons: [string, string]; label: string }
  | { kind: 'icon'; icons: [string]; label: string }
  | { kind: 'initials'; text: string };

const clean = (symbol: unknown) => String(symbol ?? '').toUpperCase().replace(/^[A-Z_]+:/, '').replace(/[^A-Z0-9]/g, '');

/** Qual simbolo desenhar para o ativo (o texto do nome segue igual). */
export function assetMark(symbol: unknown): AssetMark {
  const s = clean(symbol);
  const initials = (s.replace(/[^A-Z0-9]/g, '') || 'T').slice(0, 3);

  if (/^(XAU|GOLD)/.test(s)) return { kind: 'icon', icons: [`${BASE}/metal/gold.svg`], label: 'Gold' };
  if (/^(XAG|SILVER)/.test(s)) return { kind: 'icon', icons: [`${BASE}/metal/silver.svg`], label: 'Silver' };

  const pair = canonicalFxPair(s);
  if (pair) {
    const a = CURRENCY_FLAG[pair.slice(0, 3)];
    const b = CURRENCY_FLAG[pair.slice(3)];
    if (a && b) return { kind: 'pair', icons: [`${BASE}/flags/${a}.svg`, `${BASE}/flags/${b}.svg`], label: `${pair.slice(0, 3)}/${pair.slice(3)}` };
  }

  const index = INDEX_NAMES.find((x) => s.startsWith(x.name) && INDEX_TAIL.test(s.slice(x.name.length)));
  if (index) return { kind: 'icon', icons: [`${BASE}/flags/${index.flag}.svg`], label: index.name };

  const base = s.match(CRYPTO_QUOTE)?.[1] ?? s;
  if (CRYPTO.has(base)) return { kind: 'icon', icons: [`${BASE}/crypto/${base.toLowerCase()}.svg`], label: base };

  return { kind: 'initials', text: initials };
}
