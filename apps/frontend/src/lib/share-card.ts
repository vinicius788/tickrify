import type { SignalStateCanonical } from '@/lib/trading-ui';
import { assetMark } from '@/lib/asset-symbol';
import type { WatchPlanLabel, WatchPlanStatus } from '@/lib/setups';
import en from '@/lib/i18n/en';

/**
 * Renderer unico dos cards de compartilhar: a leitura da analise, o kit do
 * afiliado, o recap do mes (`renderShareFrame`) e o composer de trade e de
 * resumo do dia (`renderComposerFrame`, 08/12/2026). Preview, PNG, area de
 * transferencia e video saem da MESMA cena (`ShareScene`). Mora fora do
 * componente porque e puro (dados + Canvas 2D).
 *
 * Regras que nao se desfazem sem pensar:
 * 1. Card de leitura NUNCA mostra entrada, stop ou alvo: frase com preco ou
 *    nivel sai antes de desenhar (`hasPriceLevel`). Post com nivel le como sinal.
 * 2. Todo texto do card e em ingles, sem travessao e sem emoji (`cardText`).
 * 3. Card de trade so mostra o que o trader registrou. Nada estimado. A foto
 *    de fundo e lida no aparelho (FileReader) e nunca sai dele.
 * 4. Sem `ctx.filter` (o Safari nao tem). O brilho e `shadowBlur`, que NAO
 *    segue a transformacao do contexto: por isso sempre multiplicado pela escala.
 * 5. A arte de fundo (`public/share/`) ja vem no tamanho de exportacao. Nunca
 *    passar por otimizador de imagem nem desenhar menor e ampliar depois.
 */

export type ShareFormat = 'post' | 'feed' | 'story';
export type ShareTheme = 'watch' | 'bull' | 'bear';

/** Tamanho logico; a exportacao e 2x (2400x1350, 2160x2700, 2160x3840). */
export const SHARE_FORMATS: Record<ShareFormat, { w: number; h: number }> = {
  post: { w: 1200, h: 675 },
  feed: { w: 1080, h: 1350 },
  story: { w: 1080, h: 1920 },
};
export const SHARE_FORMAT_ORDER: readonly ShareFormat[] = ['post', 'feed', 'story'];
export const EXPORT_SCALE = 2;
/** Video: Post 1920x1080, Feed 1080x1350, Story 1080x1920. */
export const VIDEO_SCALE: Record<ShareFormat, number> = { post: 1.6, feed: 1, story: 1 };
export const ANIMATION_MS = 1800;
export const VIDEO_MS = 4000;
const VIDEO_FPS = 30;
const VIDEO_BITS = 12_000_000;

const BASE = '#050706';
const THEMES: Record<ShareTheme, { color: string; rgb: string }> = {
  watch: { color: '#F2B63C', rgb: '242, 182, 60' },
  bull: { color: '#46D97F', rgb: '70, 217, 127' },
  bear: { color: '#F4566A', rgb: '244, 86, 106' },
};
const HEAVY = "Inter, 'Geist', system-ui, sans-serif";
const MONO = "'JetBrains Mono', 'Geist Mono', ui-monospace, monospace";

/** Marca nova (etapa 2, 08/12/2026): branca no fundo escuro, escura no claro. */
export const LOGO_SRC = '/mark-white.png';
const LOGO_DARK_SRC = '/mark.png';
const LOGO_RATIO = 177 / 212;

export function backgroundSrc(theme: ShareTheme, format: ShareFormat): string {
  return `/share/${theme}_${format}.webp`;
}

export interface ShareCardModel {
  theme: ShareTheme;
  /** Data e hora em UTC, ja formatada; null omite a linha. */
  date: string | null;
  symbol: string;
  /** Ao lado do ativo: timeframe (leitura) ou LONG/SHORT (trade). */
  tag: string | null;
  hero: string;
  status: string | null;
  secondary: string | null;
  /** Leituras candidatas em ordem; desenha a primeira que cabe inteira em 2 linhas. */
  read: string[];
  stats: Array<{ label: string; value: string }>;
  footerUrl: string;
  footerLines: string[];
}

// ── Texto ───────────────────────────────────────────────────────────────────

/** Texto pronto para o card: sem travessao, sem emoji, espacos normais. */
export function cardText(value: unknown): string {
  return String(value ?? '')
    .replace(/[—–]/g, ', ')
    .replace(/\p{Extended_Pictographic}|️|‍/gu, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/,\s*,/g, ',')
    .replace(/\s+/g, ' ')
    .trim();
}

const PRICE_LIKE = /[$€£¥]|\d[\d,]*\.\d|\d{3,}/;
const LEVEL_WORDS = /\b(entry|entries|stop|stops|sl|tp\d?|target|targets|take[-\s]?profit)\b/i;

/** Frase com preco ou nivel de entrada/stop/alvo: nunca vai para o card de leitura. */
export function hasPriceLevel(sentence: string): boolean {
  return PRICE_LIKE.test(sentence) || (LEVEL_WORDS.test(sentence) && /\d/.test(sentence));
}

/** Frases inteiras do texto, sem as que citam preco ou nivel. Nunca corta frase. */
export function readSentences(text: string): string[] {
  const clean = cardText(text);
  const sentences = clean.match(/.+?[.!?](?=\s|$)/gs) ?? [];
  return sentences
    .map((s) => s.trim())
    .filter((s) => s.length >= 12 && !hasPriceLevel(s));
}

/**
 * Quebra em linhas de ate `maxWidth`. Nao trunca: se nao couber em `maxLines`
 * (ou uma palavra sozinha passar da linha), devolve null e quem chama tenta a
 * proxima frase. Frase cortada no meio e pior do que frase nenhuma.
 */
export function wrapExact(
  measure: (text: string) => number,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] | null {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (measure(word) > maxWidth) return null;
    const next = current ? `${current} ${word}` : word;
    if (measure(next) <= maxWidth) {
      current = next;
      continue;
    }
    lines.push(current);
    if (lines.length >= maxLines) return null;
    current = word;
  }
  if (current) lines.push(current);
  return lines.length <= maxLines ? lines : null;
}

export interface PickedRead {
  lines: string[];
  size: number;
}

/** Primeira frase que cabe inteira em `maxLines`, no tamanho cheio ou um pouco menor. */
export function pickRead(
  measureAt: (size: number) => (text: string) => number,
  candidates: string[],
  size: number,
  maxWidth: number,
  maxLines: number,
): PickedRead | null {
  const sizes = [size, Math.round(size * 0.9), Math.round(size * 0.82)];
  for (const candidate of candidates) {
    for (const s of sizes) {
      const lines = wrapExact(measureAt(s), candidate, maxWidth, maxLines);
      if (lines) return { lines, size: s };
    }
  }
  return null;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** "03 NOV 2026  14:28 UTC". Sempre UTC: quem ve o post confere a mesma hora. */
export function formatCardDate(date: Date | null): string | null {
  if (!date || Number.isNaN(date.getTime())) return null;
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${dd} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}  ${hh}:${mm} UTC`;
}

/**
 * Valor com sinal, na moeda da conta do trader (sem simbolo: o My Trades nao
 * guarda moeda). `sign` fixa o sinal do valor final durante a contagem do composer.
 */
function formatSigned(value: number, percent: boolean, sign = Math.sign(value)): string {
  const abs = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(value));
  return `${sign > 0 ? '+' : sign < 0 ? '−' : ''}${abs}${percent ? '%' : ''}`;
}

// ── Card 1: leitura da analise ──────────────────────────────────────────────

export interface ReadShareData {
  symbol: string;
  timeframe: string;
  /** Cenario direcional: BULLISH | BEARISH | NEUTRAL. */
  scenario: string;
  /** Acao: BUY | SELL | HOLD/WAIT. */
  action: string;
  state: SignalStateCanonical;
  /** A leitura em prosa (resumo da analise). */
  read: string;
  /** A leitura foi escrita em ingles? Senao o card usa a frase montada pelos dados. */
  readIsEnglish: boolean;
  /** Forca da tendencia lida pela IA; null sem o campo. */
  trendStrength: 'strong' | 'moderate' | 'weak' | null;
  date: Date;
  /** WATCH: a direcao do plano e o status (aberto ou o desfecho gravado). Nunca preco (regra 1). */
  watchPlan?: { label: WatchPlanLabel; status: WatchPlanStatus | null } | null;
  /** Zona forte mais proxima: so o lado do preco, nunca o preco (regra 1). */
  zone?: 'above' | 'below' | 'at' | null;
}

export function publicScenario(scenario: string): 'BULLISH' | 'BEARISH' | 'NEUTRAL' {
  const value = String(scenario || '').trim().toUpperCase();
  return value === 'BULLISH' || value === 'BEARISH' ? value : 'NEUTRAL';
}

export function publicAction(action: string): 'BUY' | 'SELL' | 'WAIT' {
  const value = String(action || '').trim().toUpperCase();
  return value === 'BUY' || value === 'SELL' ? value : 'WAIT';
}

/** O fundo segue a decisao: so setup identificado (ENTER_NOW/ARMED com lado) ganha verde ou vermelho. */
export function readTheme(state: SignalStateCanonical, action: string): ShareTheme {
  const side = publicAction(action);
  if ((state === 'ENTER_NOW' || state === 'ARMED') && side !== 'WAIT') return side === 'BUY' ? 'bull' : 'bear';
  return 'watch';
}

const READ_STATUS: Record<SignalStateCanonical, string> = {
  ENTER_NOW: 'Setup identified',
  ARMED: 'Setup identified, entry pending',
  WATCH: 'Area marked to watch',
  NO_TRADE: 'No trade right now',
};

const ZONE_CHIP: Record<'above' | 'below' | 'at', string> = {
  above: 'Strong zone above price',
  below: 'Strong zone below price',
  at: 'Price at a strong zone',
};

const STATE_LINE: Record<SignalStateCanonical, string> = {
  ENTER_NOW: 'The plan passed the risk checks.',
  ARMED: 'The plan passed the risk checks.',
  WATCH: 'Price is not at the level yet.',
  NO_TRADE: 'No setup worth the risk on this chart.',
};

/**
 * Frase da leitura montada so com dados da analise, para quando toda frase da
 * IA cita preco (comum no v11). A direcao ja esta na palavra grande ou no
 * "Scenario", entao aqui vai so a forca.
 */
export function readDataLine(data: ReadShareData): string {
  const trend =
    publicScenario(data.scenario) === 'NEUTRAL'
      ? 'No clear direction.'
      : data.trendStrength
        ? `${data.trendStrength[0].toUpperCase()}${data.trendStrength.slice(1)} trend.`
        : '';
  // Plano do Watch ativo ou encerrado: "ainda nao chegou no nivel" seria falso; o chip ja diz o status.
  const stale = data.state === 'WATCH' && data.watchPlan?.status && data.watchPlan.status !== 'waiting';
  return [trend, stale ? '' : STATE_LINE[data.state] ?? STATE_LINE.NO_TRADE].filter(Boolean).join(' ');
}

/**
 * "Indique e ganhe" (02/12/2026): quem tem codigo proprio leva o link dele no
 * rodape e no texto do post. Sem codigo (ou afiliado), fica o link de antes.
 */
function withRef(url: string, referralCode?: string | null): string {
  const code = cardText(referralCode ?? '').toUpperCase();
  if (!/^[A-Z0-9]{4,20}$/.test(code)) return url;
  const [base, query] = url.split('?');
  return `${base}?ref=${code}${query ? `&${query}` : ''}`;
}

/** Texto do post no X: ingles, sem numero de performance, sem prometer resultado. */
export function buildReadShareText(data: ReadShareData, referralCode?: string | null): string {
  const scenario = publicScenario(data.scenario);
  const side = publicAction(data.action).toLowerCase();
  const plan =
    data.state === 'ENTER_NOW' && side !== 'wait'
      ? `outlined a ${side} at market`
      : data.state === 'ARMED' && side !== 'wait'
        ? `outlined a pending ${side} order`
        : data.state === 'WATCH'
          ? 'marked an area to watch'
          : 'saw no trade';
  return [
    `${data.symbol} ${data.timeframe}: the AI read ${scenario} and ${plan}.`,
    '',
    ...(data.zone ? ['It also marked a strong zone from my charts and what would confirm a reaction or a break there.'] : []),
    'Not a signal, a second read before I commit. Its real hit rate is published:',
    withRef('https://tickrify.com/accuracy?utm_source=x&utm_medium=social&utm_campaign=share_card', referralCode),
  ].join('\n');
}

// ── Card 3: kit do afiliado ─────────────────────────────────────────────────

/**
 * Post pronto do afiliado aprovado (AffiliateHome.dc.html, 11/12/2026): @handle
 * no topo, a marca no centro, a frase, a caixa "Use my code" com o cupom e o
 * link de indicacao embaixo, fundo escuro com brilho azul. O desconto so
 * aparece quando o programa tem o cupom (`customerDiscountPercent`); sem ele,
 * o card nao promete desconto. Nunca preco de entrada, stop ou alvo.
 */
export interface AffiliateShareData {
  couponCode: string;
  referralCode: string;
  discountPercent: number | null;
  /** @ do topo (usuario do Clerk); sem ele, o codigo de indicacao. */
  handle?: string | null;
}

export interface AffiliateCardModel {
  handle: string;
  headline: string;
  codeLabel: string;
  code: string;
  discount: string | null;
  link: string;
}

export const AFFILIATE_HEADLINE = 'Get a second opinion before your next trade.';

export function affiliateLink(referralCode: string): string {
  return `tickrify.com/?ref=${cardText(referralCode)}`;
}

export function buildAffiliateCard(data: AffiliateShareData): AffiliateCardModel {
  const discount = data.discountPercent && data.discountPercent > 0 ? data.discountPercent : null;
  const handle = cardText(data.handle || data.referralCode).replace(/^@+/, '').replace(/\s+/g, '').toLowerCase();
  return {
    handle: `@${handle}`,
    headline: AFFILIATE_HEADLINE,
    codeLabel: 'Use my code',
    code: cardText(data.couponCode).toUpperCase(),
    discount: discount ? `${discount}% off your first payment` : null,
    link: affiliateLink(data.referralCode),
  };
}

export type AffiliateCaption = 'post' | 'bio' | 'dm';

/** Legendas prontas, em ingles, sem prometer resultado (regra 4.4). */
export function buildAffiliateCaption(data: AffiliateShareData, kind: AffiliateCaption): string {
  const code = cardText(data.couponCode).toUpperCase();
  const link = `https://${affiliateLink(data.referralCode)}`;
  const discount = data.discountPercent && data.discountPercent > 0 ? data.discountPercent : null;
  const offer = discount ? `Code ${code} gives you ${discount}% off your first payment.` : `My code: ${code}.`;
  if (kind === 'bio') return `AI second opinion on my charts: ${link} (code ${code})`;
  if (kind === 'dm') {
    return [
      'Before I take a trade I run the chart through Tickrify for a second read. It gives a plan with entry, stop and targets, or tells me to wait.',
      `${offer} ${link}`,
    ].join(' ');
  }
  return [
    'Before I commit to a trade, I get a second read on the chart.',
    'Tickrify reads the screenshot and returns a plan, or tells me to wait.',
    '',
    offer,
    link,
    '',
    'Not financial advice. The final call is always yours.',
  ].join('\n');
}

// ── Card 4: recap mensal ────────────────────────────────────────────────────

/**
 * "Seu mes no Tickrify" (02/12/2026): contagens do mes fechado e o link de
 * indicacao da pessoa no rodape. So o que o servidor calculou com o que ela
 * marcou; taxa so com o minimo de fechadas; nunca valor em dinheiro.
 */
export interface RecapShareData {
  /** "2026-11" */
  month: string;
  analyses: number;
  setupsFollowed: number;
  closed: number;
  wins: number;
  /** null abaixo do minimo de fechadas (o card mostra so contagens). */
  winRate: number | null;
  topSymbol: string | null;
  bestTrade: { symbol: string | null; r: number } | null;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-11" -> "November"; null se o texto nao for um mes. */
export function recapMonthName(month: string): string | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  const index = m ? Number(m[2]) - 1 : -1;
  return index >= 0 && index < 12 ? MONTH_NAMES[index] : null;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const formatR = (r: number) => `+${r.toFixed(2)}R`;

export function buildRecapCard(data: RecapShareData, referralCode?: string | null): ShareCardModel {
  const name = recapMonthName(data.month);
  const stats: ShareCardModel['stats'] = [];
  const top = cardText(data.topSymbol ?? '').toUpperCase();
  if (top) stats.push({ label: 'Most analyzed', value: top });
  stats.push({ label: 'Setups followed', value: String(data.setupsFollowed) });
  stats.push({ label: 'Closed trades', value: String(data.closed) });
  const best = data.bestTrade && Number.isFinite(data.bestTrade.r) && data.bestTrade.r > 0 ? data.bestTrade : null;
  const bestSymbol = cardText(best?.symbol ?? '').toUpperCase();
  return {
    theme: 'watch',
    date: name ? `${name.toUpperCase()} ${data.month.slice(0, 4)}` : null,
    symbol: 'MY MONTH',
    tag: null,
    hero: count(data.analyses, 'ANALYSIS', 'ANALYSES'),
    status:
      data.winRate !== null
        ? `Target first: ${data.wins} of ${data.closed} closed (${Math.round(data.winRate * 100)}%)`
        : data.closed > 0
          ? `${count(data.closed, 'closed trade', 'closed trades')} marked`
          : null,
    secondary: best ? `Best trade: ${formatR(best.r)}${bestSymbol ? ` on ${bestSymbol}` : ''}` : null,
    read: [],
    stats,
    footerUrl: withRef('tickrify.com/', referralCode).replace(/\/$/, ''),
    footerLines: ['Past results do not guarantee future results.', 'Illustrative candles'],
  };
}

/** Texto do post do recap: so contagens, sem taxa e sem prometer resultado. */
export function buildRecapShareText(data: RecapShareData, referralCode?: string | null): string {
  const name = recapMonthName(data.month) ?? 'month';
  return [
    `My ${name} on Tickrify: ${count(data.analyses, 'analysis', 'analyses')}, ${count(data.setupsFollowed, 'setup', 'setups')} followed, ${count(data.closed, 'trade', 'trades')} closed.`,
    'A second read on the chart before I commit. The final call is mine.',
    '',
    withRef('https://tickrify.com/?utm_source=x&utm_medium=social&utm_campaign=share_recap', referralCode),
  ].join('\n');
}

// ── Assets e fontes ─────────────────────────────────────────────────────────

export interface ShareAssets {
  background: HTMLImageElement;
  logo: HTMLImageElement;
}

const imageCache = new Map<string, Promise<HTMLImageElement>>();

function loadImage(src: string): Promise<HTMLImageElement> {
  const cached = imageCache.get(src);
  if (cached) return cached;
  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`share asset failed: ${src}`));
    img.src = src;
  });
  promise.catch(() => imageCache.delete(src));
  imageCache.set(src, promise);
  return promise;
}

export async function loadShareAssets(theme: ShareTheme, format: ShareFormat): Promise<ShareAssets> {
  const [background, logo] = await Promise.all([loadImage(backgroundSrc(theme, format)), loadImage(LOGO_SRC)]);
  return { background, logo };
}

const FONTS_HREF =
  'https://fonts.googleapis.com/css2?family=Inter:wght@500;700;800;900&family=JetBrains+Mono:wght@400;500&display=swap';
let fontsPromise: Promise<void> | null = null;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | void> {
  return Promise.race([promise, new Promise<void>((resolve) => setTimeout(resolve, ms))]);
}

/**
 * Inter pesada so carrega quando o card abre (a pagina nao precisa dela).
 * Sem esperar a fonte, o Canvas desenha com a de reserva e o card sai com outra
 * tipografia sem erro nenhum.
 */
export function ensureShareFonts(): Promise<void> {
  if (fontsPromise) return fontsPromise;
  fontsPromise = (async () => {
    if (typeof document === 'undefined' || !document.fonts) return;
    if (!document.getElementById('tk-share-fonts')) {
      const link = document.createElement('link');
      link.id = 'tk-share-fonts';
      link.rel = 'stylesheet';
      link.href = FONTS_HREF;
      const loaded = new Promise<void>((resolve) => {
        link.onload = () => resolve();
        link.onerror = () => resolve();
      });
      document.head.appendChild(link);
      await withTimeout(loaded, 4000);
    }
    await withTimeout(
      Promise.all(
        ['500 40px Inter', '700 40px Inter', '800 40px Inter', '900 40px Inter', '400 20px "JetBrains Mono"', '500 20px "JetBrains Mono"'].map(
          (font) => document.fonts.load(font).catch(() => []),
        ),
      ),
      4000,
    );
  })();
  return fontsPromise;
}

// ── Desenho ─────────────────────────────────────────────────────────────────

interface Layout {
  pad: number;
  textW: number;
  dateY: number;
  dateSize: number;
  symbolGap: number;
  symbolSize: number;
  tagSize: number;
  heroGap: number;
  heroSize: number;
  statusGap: number;
  statusSize: number;
  secondaryGap: number;
  secondarySize: number;
  readGap: number;
  readSize: number;
  readLh: number;
  statsGap: number;
  statLabelSize: number;
  statValueSize: number;
  statColW: number;
  footerBottom: number;
  logoH: number;
  wordSize: number;
  urlSize: number;
  lineSize: number;
}

// Story: nada importante nos 250 de cima nem nos 250 de baixo (interface do app).
const LAYOUTS: Record<ShareFormat, Layout> = {
  post: {
    pad: 72, textW: 600, dateY: 96, dateSize: 19,
    symbolGap: 82, symbolSize: 60, tagSize: 22,
    heroGap: 26, heroSize: 132,
    statusGap: 52, statusSize: 28, secondaryGap: 34, secondarySize: 21,
    readGap: 44, readSize: 24, readLh: 34,
    statsGap: 52, statLabelSize: 16, statValueSize: 32, statColW: 200,
    footerBottom: 623, logoH: 50, wordSize: 28, urlSize: 21, lineSize: 18,
  },
  feed: {
    pad: 80, textW: 920, dateY: 716, dateSize: 24,
    symbolGap: 86, symbolSize: 72, tagSize: 28,
    heroGap: 30, heroSize: 168,
    statusGap: 58, statusSize: 32, secondaryGap: 40, secondarySize: 25,
    readGap: 52, readSize: 30, readLh: 42,
    statsGap: 64, statLabelSize: 19, statValueSize: 40, statColW: 250,
    footerBottom: 1286, logoH: 60, wordSize: 32, urlSize: 25, lineSize: 20,
  },
  story: {
    pad: 88, textW: 904, dateY: 960, dateSize: 28,
    symbolGap: 92, symbolSize: 84, tagSize: 32,
    heroGap: 34, heroSize: 190,
    statusGap: 64, statusSize: 36, secondaryGap: 44, secondarySize: 28,
    readGap: 60, readSize: 34, readLh: 48,
    statsGap: 72, statLabelSize: 21, statValueSize: 46, statColW: 270,
    footerBottom: 1640, logoH: 72, wordSize: 38, urlSize: 28, lineSize: 22,
  },
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeOut = (v: number) => 1 - Math.pow(1 - clamp01(v), 3);
const phase = (t: number, start: number, end: number) => easeOut((t - start) / (end - start));

function drawTracked(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, spacing: number): void {
  let cursor = x;
  for (const char of text) {
    ctx.fillText(char, cursor, y);
    cursor += ctx.measureText(char).width + spacing;
  }
}

function measureTracked(ctx: CanvasRenderingContext2D, text: string, spacing: number): number {
  let total = 0;
  for (const char of text) total += ctx.measureText(char).width + spacing;
  return Math.max(0, total - spacing);
}

/** Maior tamanho (ate `max`) em que o texto cabe em `width`. */
function fitSize(ctx: CanvasRenderingContext2D, text: string, font: (size: number) => string, max: number, min: number, width: number): number {
  ctx.font = font(max);
  const measured = ctx.measureText(text).width;
  if (measured <= width) return max;
  return Math.max(min, Math.floor((max * width) / measured));
}

/**
 * Desenha um quadro do card em `t` ms da animacao (>= ANIMATION_MS = quadro
 * final). O contexto e ajustado para a escala pedida: o canvas tem que ter
 * `SHARE_FORMATS[format] * scale` pixels.
 */
export function renderShareFrame(
  ctx: CanvasRenderingContext2D,
  model: ShareCardModel,
  format: ShareFormat,
  assets: ShareAssets,
  t: number,
  scale: number,
): void {
  const { w: W, h: H } = SHARE_FORMATS[format];
  const L = LAYOUTS[format];
  const theme = THEMES[model.theme];
  const done = t >= ANIMATION_MS;

  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  // 1. Base.
  ctx.fillStyle = BASE;
  ctx.fillRect(0, 0, W, H);

  // 2. Fundo 3D: entra da esquerda para a direita com leve aproximacao.
  const wipe = done ? 1 : phase(t, 0, 700);
  const push = done ? 0 : 1 - phase(t, 0, 1100);
  if (wipe > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W * wipe, H);
    ctx.clip();
    const zoom = 1 + 0.06 * push;
    ctx.translate(W / 2, H / 2);
    ctx.scale(zoom, zoom);
    ctx.drawImage(assets.background, -W / 2, -H / 2, W, H);
    ctx.restore();
  }

  // 3. Brilho na cor do estado, alto a direita.
  ctx.globalAlpha = wipe;
  const glowR = Math.max(W, H) * 0.6;
  const glow = ctx.createRadialGradient(W * 0.84, H * 0.08, 0, W * 0.84, H * 0.08, glowR);
  glow.addColorStop(0, `rgba(${theme.rgb}, 0.26)`);
  glow.addColorStop(0.45, `rgba(${theme.rgb}, 0.07)`);
  glow.addColorStop(1, `rgba(${theme.rgb}, 0)`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 1;

  // 4. Escurecimento para leitura.
  if (format === 'post') {
    const side = ctx.createLinearGradient(0, 0, W, 0);
    side.addColorStop(0, 'rgba(5, 7, 6, 0.95)');
    side.addColorStop(0.36, 'rgba(5, 7, 6, 0.86)');
    side.addColorStop(0.62, 'rgba(5, 7, 6, 0.22)');
    side.addColorStop(0.8, 'rgba(5, 7, 6, 0)');
    ctx.fillStyle = side;
    ctx.fillRect(0, 0, W, H);
    const foot = ctx.createLinearGradient(0, H * 0.74, 0, H);
    foot.addColorStop(0, 'rgba(5, 7, 6, 0)');
    foot.addColorStop(1, 'rgba(5, 7, 6, 0.78)');
    ctx.fillStyle = foot;
    ctx.fillRect(0, H * 0.74, W, H * 0.26);
  } else {
    const [from, to] = [0.36, 0.56];
    const down = ctx.createLinearGradient(0, 0, 0, H);
    down.addColorStop(0, 'rgba(5, 7, 6, 0)');
    down.addColorStop(from, 'rgba(5, 7, 6, 0)');
    down.addColorStop(to, 'rgba(5, 7, 6, 0.9)');
    down.addColorStop(1, 'rgba(5, 7, 6, 0.97)');
    ctx.fillStyle = down;
    ctx.fillRect(0, 0, W, H);
  }

  // 5. Texto e logo.
  const x = L.pad;
  const rest = done ? 1 : phase(t, 1150, 1550);
  const restLift = (1 - rest) * 12;

  if (model.date) {
    const p = done ? 1 : phase(t, 250, 650);
    ctx.globalAlpha = p;
    ctx.font = `500 ${L.dateSize}px ${MONO}`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.62)';
    drawTracked(ctx, model.date, x, L.dateY + (1 - p) * 8, L.dateSize * 0.12);
  }

  // Ativo, letra por letra, com a tag ao lado.
  const symbolY = L.dateY + L.symbolGap;
  const tagGap = L.tagSize * 0.7;
  let tagW = 0;
  if (model.tag) {
    ctx.font = `500 ${L.tagSize}px ${MONO}`;
    tagW = measureTracked(ctx, model.tag, L.tagSize * 0.08) + tagGap;
  }
  const symbolFont = (s: number) => `800 ${s}px ${HEAVY}`;
  const symbolSize = fitSize(ctx, model.symbol, symbolFont, L.symbolSize, Math.round(L.symbolSize * 0.45), L.textW - tagW);
  ctx.font = symbolFont(symbolSize);
  ctx.fillStyle = '#ffffff';
  const chars = Array.from(model.symbol);
  const stagger = Math.min(55, 500 / Math.max(1, chars.length));
  let cursor = x;
  chars.forEach((char, i) => {
    const p = done ? 1 : phase(t, 450 + i * stagger, 450 + i * stagger + 200);
    ctx.globalAlpha = p;
    ctx.fillText(char, cursor, symbolY + (1 - p) * 10);
    cursor += ctx.measureText(char).width;
  });
  if (model.tag) {
    ctx.globalAlpha = done ? 1 : phase(t, 900, 1150);
    ctx.font = `500 ${L.tagSize}px ${MONO}`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
    drawTracked(ctx, model.tag, cursor + tagGap, symbolY, L.tagSize * 0.08);
  }

  // Palavra ou valor grande, na cor do estado, com brilho.
  const heroFont = (s: number) => `900 ${s}px ${HEAVY}`;
  const heroSize = fitSize(ctx, model.hero, heroFont, L.heroSize, Math.round(L.heroSize * 0.4), L.textW);
  const heroY = symbolY + L.heroGap + heroSize * 0.74;
  const heroP = done ? 1 : phase(t, 800, 1300);
  ctx.globalAlpha = heroP;
  ctx.font = heroFont(heroSize);
  ctx.fillStyle = theme.color;
  ctx.shadowColor = `rgba(${theme.rgb}, 0.55)`;
  ctx.shadowBlur = heroSize * 0.32 * scale;
  ctx.fillText(model.hero, x, heroY + (1 - heroP) * 28);
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';

  let y = heroY;
  ctx.globalAlpha = rest;
  if (model.status) {
    y += L.statusGap;
    ctx.font = `700 ${L.statusSize}px ${HEAVY}`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.fillText(model.status, x, y + restLift);
  }
  if (model.secondary) {
    y += L.secondaryGap;
    ctx.font = `500 ${L.secondarySize}px ${HEAVY}`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.fillText(model.secondary, x, y + restLift);
  }

  // Topo do rodape (logo ou bloco da direita, o mais alto): a leitura nunca passa dele.
  const footerTop =
    L.footerBottom -
    Math.max(L.logoH, model.footerLines.length * L.lineSize * 1.6 + L.urlSize * 1.4) -
    L.readSize;
  const readLines = Math.min(2, Math.floor((footerTop - (y + L.readGap)) / L.readLh) + 1);
  if (model.read.length && readLines > 0) {
    const readFont = (s: number) => `500 ${s}px ${HEAVY}`;
    const readW = format === 'post' ? L.textW - 40 : L.textW;
    const picked = pickRead(
      (s) => {
        ctx.font = readFont(s);
        return (text) => ctx.measureText(text).width;
      },
      model.read,
      L.readSize,
      readW,
      readLines,
    );
    if (picked) {
      y += L.readGap;
      ctx.font = readFont(picked.size);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
      const lh = L.readLh * (picked.size / L.readSize);
      picked.lines.forEach((line, i) => ctx.fillText(line, x, y + i * lh + restLift));
      y += (picked.lines.length - 1) * lh;
    }
  }

  if (model.stats.length) {
    y += L.statsGap;
    model.stats.slice(0, 4).forEach((stat, i) => {
      const cx = x + i * L.statColW;
      ctx.font = `500 ${L.statLabelSize}px ${MONO}`;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
      drawTracked(ctx, stat.label.toUpperCase(), cx, y + restLift, L.statLabelSize * 0.14);
      const valueSize = fitSize(ctx, stat.value, (s) => `800 ${s}px ${HEAVY}`, L.statValueSize, Math.round(L.statValueSize * 0.5), L.statColW - 20);
      ctx.font = `800 ${valueSize}px ${HEAVY}`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(stat.value, cx, y + L.statValueSize * 1.25 + restLift);
    });
  }

  // Rodape: logo e marca a esquerda, endereco e avisos a direita.
  const logoP = done ? 1 : phase(t, 1450, 1800);
  const logoH = L.logoH * (0.9 + 0.1 * logoP);
  const logoW = logoH * LOGO_RATIO;
  ctx.globalAlpha = logoP;
  ctx.drawImage(assets.logo, x, L.footerBottom - logoH, logoW, logoH);
  ctx.font = `800 ${L.wordSize}px ${HEAVY}`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText('Tickrify', x + L.logoH * LOGO_RATIO + L.wordSize * 0.45, L.footerBottom - L.logoH * 0.3);

  ctx.globalAlpha = rest;
  ctx.textAlign = 'right';
  const right = W - L.pad;
  let fy = L.footerBottom;
  ctx.font = `400 ${L.lineSize}px ${MONO}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
  for (const line of [...model.footerLines].reverse()) {
    ctx.fillText(line, right, fy);
    fy -= L.lineSize * 1.6;
  }
  ctx.font = `500 ${L.urlSize}px ${MONO}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
  ctx.fillText(model.footerUrl, right, fy - L.urlSize * 0.35);
  ctx.textAlign = 'left';
  ctx.globalAlpha = 1;
}

// ── Card do afiliado (AffiliateHome.dc.html) ───────────────────────────────

const AFF_SANS = "'Geist', Inter, system-ui, sans-serif";
const AFF_MONO = "'Geist Mono', 'JetBrains Mono', ui-monospace, monospace";

interface AffiliateLayout {
  pad: number;
  handleSize: number;
  logoH: number;
  logoTop: number;
  headGap: number;
  headSize: number;
  headW: number;
  boxW: number;
  boxPad: number;
  boxRadius: number;
  labelSize: number;
  codeSize: number;
  discountSize: number;
  linkSize: number;
  linkBottom: number;
  glowR: number;
}

const AFFILIATE_LAYOUTS: Record<ShareFormat, AffiliateLayout> = {
  post: {
    pad: 44, handleSize: 22, logoH: 118, logoTop: 74, headGap: 40, headSize: 50, headW: 880,
    boxW: 520, boxPad: 22, boxRadius: 24, labelSize: 17, codeSize: 40, discountSize: 17, linkSize: 19, linkBottom: 636, glowR: 420,
  },
  feed: {
    pad: 64, handleSize: 34, logoH: 210, logoTop: 230, headGap: 64, headSize: 86, headW: 900,
    boxW: 952, boxPad: 36, boxRadius: 44, labelSize: 28, codeSize: 70, discountSize: 28, linkSize: 32, linkBottom: 1286, glowR: 640,
  },
  story: {
    pad: 72, handleSize: 38, logoH: 270, logoTop: 470, headGap: 84, headSize: 100, headW: 900,
    boxW: 936, boxPad: 40, boxRadius: 48, labelSize: 30, codeSize: 76, discountSize: 30, linkSize: 34, linkBottom: 1830, glowR: 760,
  },
};

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Um quadro do card do afiliado em `t` ms (>= ANIMATION_MS = quadro final). */
export function renderAffiliateFrame(
  ctx: CanvasRenderingContext2D,
  model: AffiliateCardModel,
  format: ShareFormat,
  logo: HTMLImageElement,
  t: number,
  scale: number,
): void {
  const { w: W, h: H } = SHARE_FORMATS[format];
  const L = AFFILIATE_LAYOUTS[format];
  const done = t >= ANIMATION_MS;
  const at = (start: number, end: number) => (done ? 1 : phase(t, start, end));

  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
  ctx.textBaseline = 'alphabetic';

  // Fundo: grafite em diagonal (165deg) ate quase preto.
  const angle = (165 * Math.PI) / 180;
  const dx = Math.sin(angle);
  const dy = -Math.cos(angle);
  const half = (Math.abs(W * dx) + Math.abs(H * dy)) / 2;
  const base = ctx.createLinearGradient(W / 2 - dx * half, H / 2 - dy * half, W / 2 + dx * half, H / 2 + dy * half);
  base.addColorStop(0, '#1c1c24');
  base.addColorStop(0.6, '#050508');
  base.addColorStop(1, '#050508');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);

  // Brilho azul suave atras da marca.
  const glowP = at(0, 900);
  const cx = W / 2;
  const cy = format === 'post' ? H * 0.36 : L.logoTop + L.logoH * 0.55;
  const r = L.glowR * (0.85 + 0.15 * glowP);
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  glow.addColorStop(0, 'rgba(0, 102, 255, 0.35)');
  glow.addColorStop(0.45, 'rgba(46, 230, 107, 0.10)');
  glow.addColorStop(1, 'rgba(0, 102, 255, 0)');
  ctx.globalAlpha = glowP;
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // @handle.
  ctx.globalAlpha = at(200, 600);
  ctx.textAlign = 'left';
  ctx.font = `500 ${L.handleSize}px ${AFF_SANS}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
  ctx.fillText(model.handle, L.pad, L.pad + L.handleSize);

  // Marca no centro.
  const logoP = at(300, 900);
  const logoH = L.logoH * (0.92 + 0.08 * logoP);
  const logoW = logoH * LOGO_RATIO;
  ctx.globalAlpha = logoP;
  ctx.drawImage(logo, cx - logoW / 2, L.logoTop + (L.logoH - logoH) / 2, logoW, logoH);

  // Frase, centralizada, em ate 3 linhas.
  const headP = at(650, 1150);
  let size = L.headSize;
  let lines: string[] | null = null;
  while (!lines && size > L.headSize * 0.5) {
    ctx.font = `700 ${size}px ${AFF_SANS}`;
    lines = wrapExact((text) => ctx.measureText(text).width, model.headline, L.headW, 3);
    if (!lines) size -= 2;
  }
  ctx.globalAlpha = headP;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffff';
  const lh = size * 1.05;
  const headTop = L.logoTop + L.logoH + L.headGap + size * 0.8 + (1 - headP) * 16;
  (lines ?? [model.headline]).forEach((line, i) => ctx.fillText(line, cx, headTop + i * lh));

  // Caixa "Use my code" e o link embaixo.
  const boxP = at(1050, 1450);
  const boxH = L.boxPad * 2 + L.labelSize * 1.2 + L.codeSize * 1.1 + (model.discount ? L.discountSize * 1.6 : 0);
  const boxX = cx - L.boxW / 2;
  const boxY = L.linkBottom - L.linkSize * 1.9 - boxH + (1 - boxP) * 14;
  ctx.globalAlpha = boxP;
  roundRect(ctx, boxX, boxY, L.boxW, boxH, L.boxRadius);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.fill();
  ctx.lineWidth = Math.max(1, L.labelSize / 14);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.stroke();
  let y = boxY + L.boxPad + L.labelSize;
  ctx.font = `500 ${L.labelSize}px ${AFF_SANS}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
  ctx.fillText(model.codeLabel, cx, y);
  y += L.codeSize * 1.1;
  ctx.font = `700 ${fitSize(ctx, model.code, (s) => `700 ${s}px ${AFF_MONO}`, L.codeSize, Math.round(L.codeSize * 0.5), L.boxW - L.boxPad * 2)}px ${AFF_MONO}`;
  ctx.fillStyle = '#ffffff';
  drawCenteredTracked(ctx, model.code, cx, y, L.codeSize * 0.04);
  if (model.discount) {
    y += L.discountSize * 1.6;
    ctx.font = `500 ${L.discountSize}px ${AFF_SANS}`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
    ctx.fillText(model.discount, cx, y);
  }

  ctx.globalAlpha = at(1250, 1700);
  ctx.font = `500 ${L.linkSize}px ${AFF_SANS}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
  ctx.fillText(model.link, cx, L.linkBottom);
  ctx.textAlign = 'left';
  ctx.globalAlpha = 1;
}

function drawCenteredTracked(ctx: CanvasRenderingContext2D, text: string, cx: number, y: number, spacing: number): void {
  const align = ctx.textAlign;
  ctx.textAlign = 'left';
  drawTracked(ctx, text, cx - measureTracked(ctx, text, spacing) / 2, y, spacing);
  ctx.textAlign = align;
}

/** Cena do kit do afiliado: mesmos 3 formatos, PNG 2x e video do renderer comum. */
export function affiliateScene(model: AffiliateCardModel, format: ShareFormat): ShareScene {
  return {
    key: `affiliate:${format}:${JSON.stringify(model)}`,
    size: SHARE_FORMATS[format],
    videoScale: VIDEO_SCALE[format],
    prepare: async () => {
      const [logo] = await Promise.all([
        loadImage(LOGO_SRC),
        typeof document !== 'undefined' && document.fonts
          ? withTimeout(Promise.all(['500 40px Geist', '700 40px Geist', '700 40px "Geist Mono"'].map((f) => document.fonts.load(f).catch(() => []))), 4000)
          : Promise.resolve(),
      ]);
      return (ctx, t, scale) => renderAffiliateFrame(ctx, model, format, logo, t, scale);
    },
  };
}

// ── Cena: o que o preview, o PNG e o video desenham ─────────────────────────

export type DrawFrame = (ctx: CanvasRenderingContext2D, t: number, scale: number) => void;

/**
 * Um card pronto para desenhar. `prepare` carrega arte e fontes e devolve o
 * desenho; `key` muda sempre que o desenho muda (cache do PNG).
 */
export interface ShareScene {
  key: string;
  size: { w: number; h: number };
  videoScale: number;
  prepare: () => Promise<DrawFrame>;
}

/** Cena dos cards de leitura e recap. */
export function cardScene(model: ShareCardModel, format: ShareFormat): ShareScene {
  return {
    key: `card:${format}:${JSON.stringify(model)}`,
    size: SHARE_FORMATS[format],
    videoScale: VIDEO_SCALE[format],
    prepare: async () => {
      const [assets] = await Promise.all([loadShareAssets(model.theme, format), ensureShareFonts()]);
      return (ctx, t, scale) => renderShareFrame(ctx, model, format, assets, t, scale);
    },
  };
}

/** Quadro final no tamanho de exportacao (2x), em PNG. */
export async function renderScenePng(scene: ShareScene): Promise<Blob> {
  const draw = await scene.prepare();
  const { w, h } = scene.size;
  const canvas = document.createElement('canvas');
  canvas.width = w * EXPORT_SCALE;
  canvas.height = h * EXPORT_SCALE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d context unavailable');
  draw(ctx, ANIMATION_MS, EXPORT_SCALE);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('canvas.toBlob returned null'))), 'image/png');
  });
}

// ── Video ───────────────────────────────────────────────────────────────────

const VIDEO_TYPES = [
  'video/mp4;codecs=avc1.640028',
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

/** Formato de video que o navegador grava do canvas; null esconde o botao. */
export function videoMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return null;
  if (typeof HTMLCanvasElement === 'undefined' || typeof HTMLCanvasElement.prototype.captureStream !== 'function') return null;
  return VIDEO_TYPES.find((type) => MediaRecorder.isTypeSupported(type)) ?? null;
}

/**
 * Grava a animacao (~4 s a 30 fps, 12 Mbps). Redesenha todo quadro, mesmo
 * parado no final: o `captureStream` so emite quadro quando o canvas muda.
 * O canvas fica no documento (fora da tela) porque o Safari nao captura um
 * canvas solto. Tudo e liberado no fim ou no `abort`.
 */
export async function recordSceneVideo(
  scene: ShareScene,
  signal: AbortSignal,
): Promise<{ blob: Blob; extension: 'mp4' | 'webm' }> {
  const mimeType = videoMimeType();
  if (!mimeType) throw new Error('video recording unsupported');
  const draw = await scene.prepare();
  if (signal.aborted) throw new DOMException('aborted', 'AbortError');

  const scale = scene.videoScale;
  const { w, h } = scene.size;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;left:-100000px;top:0;width:1px;height:1px;pointer-events:none;opacity:0;';
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    throw new Error('canvas 2d context unavailable');
  }
  draw(ctx, 0, scale);

  const stream = canvas.captureStream(VIDEO_FPS);
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: VIDEO_BITS });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) chunks.push(event.data);
  };

  return new Promise((resolve, reject) => {
    let raf = 0;
    const cleanup = () => {
      cancelAnimationFrame(raf);
      stream.getTracks().forEach((track) => track.stop());
      signal.removeEventListener('abort', onAbort);
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
    };
    const onAbort = () => {
      if (recorder.state !== 'inactive') recorder.stop();
    };
    recorder.onstop = () => {
      cleanup();
      if (signal.aborted) {
        reject(new DOMException('aborted', 'AbortError'));
        return;
      }
      const type = recorder.mimeType || mimeType;
      resolve({ blob: new Blob(chunks, { type: type.split(';')[0] }), extension: type.includes('mp4') ? 'mp4' : 'webm' });
    };
    recorder.onerror = () => {
      cleanup();
      reject(new Error('video recording failed'));
    };
    signal.addEventListener('abort', onAbort);

    let start = 0;
    const tick = (now: number) => {
      if (!start) start = now;
      const elapsed = now - start;
      draw(ctx, elapsed, scale);
      if (elapsed >= VIDEO_MS) {
        if (recorder.state !== 'inactive') recorder.stop();
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    recorder.start(250);
    raf = requestAnimationFrame(tick);
  });
}

// ── Composer: um trade ou o resumo do dia (08/12/2026) ──────────────────────

/**
 * O composer do `ShareCards.dc.html`: o mesmo em My Trades, no Diario e no
 * resultado da analise; so muda o que vem escolhido. Card em ingles, so com o
 * que o trader marcou (resultado, valor e % registrados). Sem valor marcado, o
 * valor fica escondido sem opcao de mostrar. Valor sem moeda (o My Trades nao
 * guarda moeda) e nunca preco de entrada, stop ou alvo.
 */
export type ClosedTradeVerdict = 'TP1' | 'TP2' | 'SL';

export interface ClosedTrade {
  id: string;
  symbol: string;
  side: 'buy' | 'sell' | null;
  verdict: ClosedTradeVerdict;
  /** Valor registrado pelo trader (moeda da conta dele); null = nao registrou. */
  pnlAmount: number | null;
  /** Retorno em % registrado; null = nao registrou. */
  pnlPercent: number | null;
  /** Hora da analise: o dia do trade e o mesmo do Diario. */
  createdAt: Date;
}

export type ComposerMode = 'single' | 'day' | 'read';
export type ComposerBackground = 'glow' | 'mist' | 'gold' | 'forest' | 'paper';
export const COMPOSER_BACKGROUNDS: readonly ComposerBackground[] = ['glow', 'mist', 'gold', 'forest', 'paper'];
export const HEADLINE_MAX = 28;
export const DIM_MAX = 80;

/** Story 1080x1920, Post quadrado 1080x1080, Feed 1080x1350 (o modelo). */
export const COMPOSER_FORMATS: Record<ShareFormat, { w: number; h: number }> = {
  story: { w: 1080, h: 1920 },
  post: { w: 1080, h: 1080 },
  feed: { w: 1080, h: 1350 },
};
export const COMPOSER_FORMAT_ORDER: readonly ShareFormat[] = ['story', 'post', 'feed'];

export interface ComposerModel {
  mode: ComposerMode;
  /** Um trade (single) ou os fechados do dia, em ordem. */
  trades: ClosedTrade[];
  headline: string;
  showHeadline: boolean;
  showCode: boolean;
  /** Pedido da pessoa; sem valor marcado o card esconde de qualquer jeito. */
  hideAmount: boolean;
  referralCode: string | null;
  background: ComposerBackground | 'photo';
  /** 0 a DIM_MAX: escurecimento da foto. */
  dim: number;
  /** Modo read (09/12/2026): a leitura da analise, nunca entrada, stop ou alvo. */
  read?: ReadShareData | null;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "DEC 2", no dia local (o mesmo do Diario). */
export function composerDayLabel(date: Date): string {
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

/** Titulo de partida: "Trade closed" ou "Tuesday recap". A pessoa edita. */
export function defaultHeadline(mode: ComposerMode, trades: ClosedTrade[]): string {
  if (mode === 'read') return 'My chart read';
  if (mode === 'single' || !trades[0]) return 'Trade closed';
  return `${DAY_NAMES[trades[0].createdAt.getDay()]} recap`;
}

/** Todo trade da escolha tem valor marcado? Senao o valor nao aparece. */
export function amountAvailable(trades: ClosedTrade[]): boolean {
  return trades.length > 0 && trades.every((tr) => finite(tr.pnlAmount));
}

const finite = (v: number | null): v is number => typeof v === 'number' && Number.isFinite(v);
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

const VERDICT_HERO: Record<ClosedTradeVerdict, string> = { TP1: 'TARGET 1 HIT', TP2: 'TARGET 2 HIT', SL: 'STOP HIT' };
const VERDICT_CHIP: Record<ClosedTradeVerdict, string> = { TP1: 'TP1 hit', TP2: 'TP2 hit', SL: 'Stop hit' };
const VERDICT_SHORT: Record<ClosedTradeVerdict, string> = { TP1: 'TP1', TP2: 'TP2', SL: 'Stop' };

export interface ComposerView {
  headline: string | null;
  subline: string;
  symbol: string;
  meta: string;
  /** Valor ou resultado grande; `count` anima de 0 ate o final. */
  big: string;
  count: { value: number; percent: boolean } | null;
  positive: boolean;
  chips: Array<{ label: string; tone: 'good' | 'bad' | 'plain' }>;
  /** Bloco do codigo; null desligado. */
  code: { code: string | null; url: string } | null;
  /** Modo read: frase curta da leitura (sem preco) e o endereco do rodape. */
  sentence: string | null;
  footerUrl: string;
  disclaimer: string;
}

/** Frase curta do card de leitura: a 1a frase em ingles sem preco, ou a montada pelos dados. */
export function readCardSentence(data: ReadShareData): string {
  const first = data.readIsEnglish ? readSentences(data.read).find((sentence) => sentence.length <= 140) : undefined;
  return first ?? readDataLine(data);
}

const READ_HERO = (data: ReadShareData): string => {
  const theme = readTheme(data.state, data.action);
  return theme === 'bull' ? 'BULLISH' : theme === 'bear' ? 'BEARISH' : data.state === 'WATCH' ? 'WATCH' : 'NEUTRAL';
};

function readComposerView(model: ComposerModel, data: ReadShareData): ComposerView {
  const big = READ_HERO(data);
  const scenario = publicScenario(data.scenario);
  const label = scenario === 'NEUTRAL'
    ? 'No clear direction'
    : `${scenario === 'BULLISH' ? 'Bullish' : 'Bearish'}${data.trendStrength ? `, ${data.trendStrength}` : ''}`;
  const tf = cardText(data.timeframe) && data.timeframe !== 'UNKNOWN' ? cardText(data.timeframe) : null;
  const code = cardText(model.referralCode ?? '').toUpperCase();
  const validCode = /^[A-Z0-9]{4,20}$/.test(code) ? code : null;
  const headline = cardText(model.headline).slice(0, HEADLINE_MAX);
  // O card e sempre em ingles: os mesmos textos da tela em ingles.
  const plan = data.watchPlan;
  const statusChips = plan
    ? [en.pending.planLabel[plan.label], ...(plan.label !== 'wait' && plan.status ? [en.pending.planStatus[plan.status]] : [])]
    : [READ_STATUS[data.state] ?? READ_STATUS.NO_TRADE];
  const zoneChip = data.zone ? [ZONE_CHIP[data.zone]] : [];
  return {
    headline: model.showHeadline && headline ? headline : null,
    subline: label,
    symbol: cardText(data.symbol).toUpperCase() || 'CHART',
    meta: tf ?? '',
    big,
    count: null,
    positive: big !== 'BEARISH',
    chips: [...[...statusChips, ...zoneChip].map((label) => ({ label, tone: 'plain' as const })), ...(formatCardDate(data.date) ? [{ label: formatCardDate(data.date) as string, tone: 'plain' as const }] : [])],
    code: model.showCode ? { code: validCode, url: validCode ? `tickrify.com/?ref=${validCode.toLowerCase()}` : 'tickrify.com' } : null,
    sentence: readCardSentence(data),
    footerUrl: 'tickrify.com/accuracy',
    disclaimer: 'Not a signal. The final call is yours.',
  };
}

/** Tudo o que o card escreve, sem desenhar. Testado: nada de valor com "hide". */
export function composerView(model: ComposerModel): ComposerView {
  if (model.mode === 'read' && model.read) return readComposerView(model, model.read);
  const trades = model.trades;
  const hide = model.hideAmount || !amountAvailable(trades);
  const percentOk = trades.length > 0 && trades.every((tr) => finite(tr.pnlPercent));
  const wins = trades.filter((tr) => tr.verdict !== 'SL').length;
  let count: ComposerView['count'] = null;
  if (!hide) count = { value: sum(trades.map((tr) => tr.pnlAmount as number)), percent: false };
  else if (percentOk) count = { value: sum(trades.map((tr) => tr.pnlPercent as number)), percent: true };
  const first = trades[0];
  const single = model.mode === 'single';
  const big = count
    ? formatSigned(count.value, count.percent)
    : single && first
      ? VERDICT_HERO[first.verdict]
      : `${wins} OF ${trades.length} AT TARGET`;
  const positive = count ? count.value >= 0 : single && first ? first.verdict !== 'SL' : wins * 2 >= trades.length;
  const n = trades.length;

  const symbols = Array.from(new Set(trades.map((tr) => cardText(tr.symbol).toUpperCase() || 'TRADE')));
  const symbol = single ? symbols[0] ?? 'TRADE' : symbols.length > 3 ? `${symbols.slice(0, 3).join(' + ')} +${symbols.length - 3}` : symbols.join(' + ');
  const day = first ? composerDayLabel(first.createdAt) : '';
  const meta = single && first
    ? [first.side === 'buy' ? 'LONG' : first.side === 'sell' ? 'SHORT' : null, day].filter(Boolean).join(' · ')
    : `${n} ${n === 1 ? 'TRADE' : 'TRADES'} · ${day}`;

  const tradeValue = (tr: ClosedTrade) =>
    !hide && finite(tr.pnlAmount)
      ? formatSigned(tr.pnlAmount, false)
      : hide && percentOk && finite(tr.pnlPercent)
        ? formatSigned(tr.pnlPercent, true)
        : VERDICT_SHORT[tr.verdict];
  const chips: ComposerView['chips'] = single && first
    ? [
        { label: VERDICT_CHIP[first.verdict], tone: first.verdict === 'SL' ? 'bad' : 'good' },
        { label: 'Planned with Tickrify', tone: 'plain' },
      ]
    : trades.map((tr) => ({ label: `${cardText(tr.symbol).toUpperCase()} ${tradeValue(tr)}`, tone: 'plain' as const }));

  const code = cardText(model.referralCode ?? '').toUpperCase();
  const validCode = /^[A-Z0-9]{4,20}$/.test(code) ? code : null;
  const headline = cardText(model.headline).slice(0, HEADLINE_MAX);
  return {
    headline: model.showHeadline && headline ? headline : null,
    subline: single ? big : `${big} · ${n} ${n === 1 ? 'trade' : 'trades'}`,
    symbol,
    meta,
    big,
    count,
    positive,
    chips,
    code: model.showCode ? { code: validCode, url: validCode ? `tickrify.com/?ref=${validCode.toLowerCase()}` : 'tickrify.com' } : null,
    sentence: null,
    footerUrl: 'tickrify.com',
    disclaimer: 'Past results do not guarantee future results.',
  };
}

/** Texto do post: sem valor, sem dizer que o Tickrify gerou o resultado. */
export function buildComposerShareText(model: ComposerModel): string {
  if (model.mode === 'read' && model.read) return buildReadShareText(model.read, model.referralCode);
  const first = model.trades[0];
  const side = first?.side === 'buy' ? 'long' : first?.side === 'sell' ? 'short' : 'trade';
  const n = model.trades.length;
  const line =
    model.mode === 'single'
      ? `${cardText(first?.symbol ?? '').toUpperCase() || 'Trade'} ${side} closed. Logged in my Tickrify trades.`
      : `My day: ${n} closed ${n === 1 ? 'trade' : 'trades'}, logged in my Tickrify trades.`;
  const campaign = model.mode === 'single' ? 'share_trade' : 'share_day';
  return [line, '', withRef(`https://tickrify.com/?utm_source=x&utm_medium=social&utm_campaign=${campaign}`, model.referralCode)].join('\n');
}

// Arte de cada fundo (o modelo): elipses de cor sobre uma base. Tudo no canvas.
interface Glow { cx: number; cy: number; rx: number; ry: number; color: string }
const BACKGROUNDS: Record<ComposerBackground, { base: string[]; angle: number; glows: Glow[]; light: boolean; frost: boolean }> = {
  glow: { base: ['#050508'], angle: 180, light: false, frost: false, glows: [
    { cx: 0.3, cy: 0.75, rx: 0.6, ry: 0.45, color: '0, 102, 255, 0.55' },
    { cx: 0.8, cy: 0.2, rx: 0.5, ry: 0.4, color: '46, 230, 107, 0.35' },
  ] },
  mist: { base: ['#8d96a3', '#c9ced6'], angle: 180, light: false, frost: true, glows: [
    { cx: 0.5, cy: 0.42, rx: 0.7, ry: 0.3, color: '37, 99, 235, 0.55' },
  ] },
  gold: { base: ['#1b1407', '#050508'], angle: 170, light: false, frost: false, glows: [
    { cx: 0.5, cy: 0.3, rx: 0.6, ry: 0.4, color: '231, 180, 22, 0.45' },
  ] },
  forest: { base: ['#04140b', '#050508'], angle: 180, light: false, frost: false, glows: [
    { cx: 0.5, cy: 0.6, rx: 0.6, ry: 0.45, color: '46, 230, 107, 0.35' },
  ] },
  paper: { base: ['#f4f4f6'], angle: 180, light: true, frost: false, glows: [
    { cx: 0.5, cy: 0.8, rx: 0.6, ry: 0.4, color: '0, 102, 255, 0.12' },
  ] },
};

export function isLightBackground(background: ComposerModel['background']): boolean {
  return background !== 'photo' && BACKGROUNDS[background].light;
}

/** Fundo pronto (tambem desenha as amostras do seletor). */
export function paintComposerBackground(ctx: CanvasRenderingContext2D, background: ComposerBackground, W: number, H: number): void {
  const art = BACKGROUNDS[background];
  if (art.base.length === 1) {
    ctx.fillStyle = art.base[0];
  } else {
    const rad = ((art.angle - 90) * Math.PI) / 180;
    const dx = (Math.cos(rad) * W) / 2;
    const dy = (Math.sin(rad) * H) / 2;
    const lin = ctx.createLinearGradient(W / 2 - dx, H / 2 - dy, W / 2 + dx, H / 2 + dy);
    lin.addColorStop(0, art.base[0]);
    lin.addColorStop(1, art.base[1]);
    ctx.fillStyle = lin;
  }
  ctx.fillRect(0, 0, W, H);
  for (const g of art.glows) {
    ctx.save();
    ctx.translate(g.cx * W, g.cy * H);
    ctx.scale(g.rx * W, g.ry * H);
    const rg = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    rg.addColorStop(0, `rgba(${g.color})`);
    rg.addColorStop(0.7, `rgba(${g.color.replace(/[\d.]+$/, '0')})`);
    ctx.fillStyle = rg;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
}

export interface ComposerAssets {
  logo: HTMLImageElement;
  photo: HTMLImageElement | null;
  /** Simbolo do ativo (bandeiras, logo da moeda, barra de metal); vazio = iniciais. */
  mark: HTMLImageElement[];
}

/** `photo` e um data URL lido pelo FileReader: nunca sai do aparelho. */
export async function loadComposerAssets(light: boolean, photo: string | null, symbol: string): Promise<ComposerAssets> {
  const mark = assetMark(symbol);
  const [logo, image, icons] = await Promise.all([
    loadImage(light ? LOGO_DARK_SRC : LOGO_SRC),
    photo ? loadImage(photo) : Promise.resolve(null),
    // Icone que falhar nao derruba o card: volta para as iniciais.
    mark.kind === 'initials' ? Promise.resolve([]) : Promise.all(mark.icons.map(loadImage)).catch(() => []),
  ]);
  return { logo, photo: image, mark: icons };
}

/** Ativo do selo: o primeiro da lista ("XAUUSD + BTCUSDT" = XAUUSD). */
const markSymbolOf = (symbol: string) => symbol.split(' + ')[0] ?? symbol;

/** Largura do modelo em cada formato: as medidas dele multiplicam por W / isto. */
const MODEL_W: Record<ShareFormat, number> = { story: 340, post: 460, feed: 420 };
const FRAME: Record<ShareFormat, { padY: number; padX: number; gap: number; head: number; sub: number; code: number; big: number }> = {
  story: { padY: 34, padX: 24, gap: 22, head: 34, sub: 30, code: 20, big: 56 },
  post: { padY: 24, padX: 30, gap: 12, head: 24, sub: 20, code: 15, big: 50 },
  feed: { padY: 28, padX: 28, gap: 16, head: 28, sub: 24, code: 17, big: 52 },
};

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

const COMPOSER_FONT = "'Geist', Inter, system-ui, sans-serif";
const cf = (weight: number, size: number) => `${weight} ${size}px ${COMPOSER_FONT}`;

/** Chips em linhas que cabem em `width`. */
function layoutChips(ctx: CanvasRenderingContext2D, labels: string[], size: number, padX: number, gap: number, width: number) {
  ctx.font = cf(600, size);
  const rows: Array<Array<{ label: string; w: number }>> = [[]];
  let rowW = 0;
  for (const label of labels) {
    const w = Math.min(width, ctx.measureText(label).width + padX * 2);
    const row = rows[rows.length - 1];
    if (row.length && rowW + gap + w > width) {
      rows.push([{ label, w }]);
      rowW = w;
    } else {
      row.push({ label, w });
      rowW += (row.length > 1 ? gap : 0) + w;
    }
  }
  return rows.filter((row) => row.length);
}

/**
 * Desenha o simbolo do ativo num quadrado de `size` (o par de forex ocupa ~1,45x:
 * duas bandeiras sobrepostas em circulo). `p` = progresso da entrada (<0 escondido,
 * 0..1 salto e brilho, >=1 parado). Devolve a largura ocupada.
 */
function drawAssetMark(
  ctx: CanvasRenderingContext2D,
  icons: HTMLImageElement[],
  symbol: string,
  x: number,
  y: number,
  size: number,
  f: number,
  scale: number,
  light: boolean,
  p: number,
  initialsMax: number,
): number {
  const pair = icons.length === 2;
  const d = pair ? size * 0.86 : size;
  const width = pair ? d * 1.6 : size;
  if (p <= 0) return width;
  const k = p >= 1 ? 1 : p < 0.55 ? 0.6 + 0.55 * easeOut(p / 0.55) : 1.15 - 0.15 * easeOut((p - 0.55) / 0.45);
  const glow = p >= 1 ? 0 : Math.sin(Math.PI * clamp01(p));
  const alpha = ctx.globalAlpha;
  const circle = (cx: number, cy: number, r: number, img: HTMLImageElement | null) => {
    ctx.save();
    if (glow > 0) {
      ctx.shadowColor = light ? `rgba(10, 10, 15, ${0.25 * glow})` : `rgba(255, 255, 255, ${0.7 * glow})`;
      ctx.shadowBlur = 16 * f * scale * glow;
    }
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = light ? '#0a0a0f' : 'rgba(255, 255, 255, 0.16)';
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
    if (img) {
      ctx.clip();
      ctx.drawImage(img, cx - r, cy - r, r * 2, r * 2);
    }
    ctx.restore();
    ctx.globalAlpha = alpha;
  };
  const cy = y + size / 2;
  if (pair) {
    const r = (d / 2) * k;
    const c1 = x + d / 2;
    const c2 = x + width - d / 2;
    circle(c1, cy, r, icons[0]);
    // Aro entre as bandeiras, da cor do cartao, para a segunda "sentar" sobre a primeira.
    ctx.beginPath();
    ctx.arc(c2, cy, r + 1.5 * f, 0, Math.PI * 2);
    ctx.fillStyle = light ? '#ffffff' : 'rgba(20, 20, 26, 0.9)';
    ctx.fill();
    circle(c2, cy, r, icons[1]);
    return width;
  }
  const r = (size / 2) * k;
  circle(x + size / 2, cy, r, icons[0] ?? null);
  if (!icons[0]) {
    const mark = assetMark(symbol);
    const text = mark.kind === 'initials' ? mark.text.slice(0, initialsMax) : (symbol.replace(/[^A-Z0-9]/g, '') || 'T').slice(0, initialsMax);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff';
    ctx.font = cf(700, 11 * f * k);
    ctx.fillText(text, x + size / 2, cy + 4 * f * k);
  }
  return width;
}

/**
 * Um quadro do composer em `t` ms (>= ANIMATION_MS = quadro final). O canvas
 * tem `COMPOSER_FORMATS[format] * scale` pixels. Medidas do modelo vezes `f`.
 */
export function renderComposerFrame(
  ctx: CanvasRenderingContext2D,
  model: ComposerModel,
  format: ShareFormat,
  assets: ComposerAssets,
  t: number,
  scale: number,
): void {
  const { w: W, h: H } = COMPOSER_FORMATS[format];
  const f = W / MODEL_W[format];
  const F = FRAME[format];
  const view = composerView(model);
  const done = t >= ANIMATION_MS;
  const photo = model.background === 'photo' && assets.photo ? assets.photo : null;
  const art = model.background === 'photo' ? null : BACKGROUNDS[model.background];
  const light = !photo && Boolean(art?.light);
  const frost = !photo && Boolean(art?.frost);
  const ink = light ? '#0a0a0f' : '#ffffff';
  const bigColor = light ? (view.positive ? '#16a34a' : '#dc2626') : frost ? '#ffffff' : view.positive ? '#4ade80' : '#f87171';
  // Leitura sem lado (Watch, neutro): tinta normal, nunca verde de ganho.
  const neutralRead = model.mode === 'read' && view.big !== 'BULLISH' && view.big !== 'BEARISH';

  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
  ctx.textBaseline = 'alphabetic';

  // 1. Fundo: arte ou foto (cobre o quadro) com o escurecimento escolhido.
  if (photo) {
    ctx.fillStyle = '#050508';
    ctx.fillRect(0, 0, W, H);
    const k = Math.max(W / photo.naturalWidth, H / photo.naturalHeight);
    const pw = photo.naturalWidth * k;
    const ph = photo.naturalHeight * k;
    ctx.drawImage(photo, (W - pw) / 2, (H - ph) / 2, pw, ph);
    ctx.fillStyle = `rgba(5, 5, 8, ${Math.min(DIM_MAX, Math.max(0, model.dim)) / 100})`;
    ctx.fillRect(0, 0, W, H);
  } else {
    paintComposerBackground(ctx, model.background as ComposerBackground, W, H);
  }

  // 2. Medidas dos tres blocos, para centrar na altura.
  const innerW = W - F.padX * 2 * f;
  const cardPadX = 20 * f;
  const cardPadY = 18 * f;
  const cardInnerW = innerW - cardPadX * 2;
  const chipSize = 12 * f;
  const chipH = chipSize + 10 * f;
  const chipRows = layoutChips(ctx, view.chips.map((c) => c.label), chipSize, 10 * f, 6 * f, cardInnerW);
  const bigFont = (s: number) => cf(700, s);
  const bigSize = fitSize(ctx, view.big, bigFont, F.big * f, F.big * f * 0.4, cardInnerW);
  const iconH = 30 * f;
  const sentenceSize = 14 * f;
  const sentenceLines = view.sentence
    ? (() => {
        ctx.font = cf(500, sentenceSize);
        return wrapExact((text) => ctx.measureText(text).width, view.sentence, cardInnerW, 4) ?? [];
      })()
    : [];
  const sentenceH = sentenceLines.length ? sentenceLines.length * sentenceSize * 1.35 + 8 * f : 0;
  const cardH =
    cardPadY + iconH + 14 * f + bigSize + 12 * f + chipRows.length * chipH + (chipRows.length - 1) * 6 * f + sentenceH + 16 * f + 12 * f + 17 * f + cardPadY;

  const headH = view.headline ? F.head * f * 1.05 + 6 * f + F.sub * f * 1.1 : 0;
  const pillSize = 14 * f;
  const codeH = view.code ? F.code * f * 1.2 + (view.code.code ? 4 * f + F.code * f * 1.2 : 0) + 12 * f + pillSize + 20 * f : 0;
  const blocks = [headH, cardH, codeH].filter((v) => v > 0);
  const total = sum(blocks) + (blocks.length - 1) * F.gap * f;
  let y = Math.max(F.padY * f, (H - total) / 2);
  const x0 = F.padX * f;
  const cx = W / 2;

  const rise = (start: number) => {
    const p = done ? 1 : phase(t, start, start + 450);
    ctx.globalAlpha = p;
    return (1 - p) * 18 * f;
  };

  // 3. Titulo e valor.
  if (view.headline) {
    const lift = rise(150);
    ctx.textAlign = 'center';
    ctx.fillStyle = ink;
    const hs = fitSize(ctx, view.headline, (s) => cf(700, s), F.head * f, F.head * f * 0.5, innerW);
    ctx.font = cf(700, hs);
    ctx.fillText(view.headline, cx, y + F.head * f * 0.85 + lift);
    const subY = y + F.head * f * 1.05 + 6 * f + F.sub * f * 0.85;
    const ss = fitSize(ctx, view.subline, (s) => cf(700, s), F.sub * f, F.sub * f * 0.5, innerW);
    ctx.font = cf(700, ss);
    ctx.fillStyle = neutralRead ? ink : bigColor;
    if (!light) {
      ctx.shadowColor = 'rgba(5, 5, 8, 0.35)';
      ctx.shadowBlur = 18 * f * scale;
    }
    ctx.fillText(view.subline, cx, subY + lift);
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
    y += headH + F.gap * f;
  }

  // 4. Cartao do trade.
  {
    const lift = rise(350);
    const top = y + lift;
    roundRectPath(ctx, x0, top, innerW, cardH, 22 * f);
    ctx.fillStyle = light ? '#ffffff' : 'rgba(255, 255, 255, 0.1)';
    if (light) {
      ctx.shadowColor = 'rgba(10, 10, 15, 0.12)';
      ctx.shadowBlur = 50 * f * scale;
      ctx.shadowOffsetY = 20 * f * scale;
    }
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = f;
    ctx.strokeStyle = light ? 'rgba(10, 10, 15, 0.06)' : 'rgba(255, 255, 255, 0.18)';
    ctx.stroke();

    const left = x0 + cardPadX;
    let cy = top + cardPadY;
    // Simbolo do ativo (09/12): bandeiras do par, logo da moeda, barra de metal ou bandeira
    // do indice; sem icone, as iniciais. Entra com um salto curto e um brilho (~400 ms) e
    // fica parado; o PNG e o quadro final (t >= ANIMATION_MS).
    const markW = drawAssetMark(ctx, assets.mark, view.symbol, left, cy, iconH, f, scale, light, done ? 1 : (t - 500) / 400, model.mode === 'day' ? 1 : 3);
    ctx.textAlign = 'left';
    const nameX = left + markW + 10 * f;
    ctx.font = cf(600, 11 * f);
    const metaW = ctx.measureText(view.meta).width;
    const symSize = fitSize(ctx, view.symbol, (s) => cf(700, s), 20 * f, 10 * f, cardInnerW - markW - 20 * f - metaW);
    ctx.font = cf(700, symSize);
    ctx.fillStyle = ink;
    ctx.fillText(view.symbol, nameX, cy + iconH / 2 + 7 * f);
    const symW = ctx.measureText(view.symbol).width;
    ctx.font = cf(600, 11 * f);
    ctx.globalAlpha *= 0.55;
    drawTracked(ctx, view.meta, nameX + symW + 10 * f, cy + iconH / 2 + 5 * f, 0.66 * f);
    ctx.globalAlpha = done ? 1 : phase(t, 350, 800);
    cy += iconH + 14 * f;

    // Valor grande: conta de 0 ate o final.
    const countP = done ? 1 : phase(t, 800, 1500);
    const bigText = view.count && view.count.value !== 0 && countP < 1
      ? formatSigned(view.count.value * countP, view.count.percent, Math.sign(view.count.value))
      : view.big;
    ctx.font = bigFont(bigSize);
    ctx.fillStyle = neutralRead ? ink : bigColor;
    if (!light) {
      ctx.shadowColor = 'rgba(5, 5, 8, 0.35)';
      ctx.shadowBlur = 18 * f * scale;
    }
    ctx.fillText(bigText, left, cy + bigSize * 0.8);
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
    cy += bigSize + 12 * f;

    // Chips.
    const chipP = done ? 1 : phase(t, 1000, 1400);
    let chipIndex = 0;
    for (const row of chipRows) {
      let cxp = left;
      for (const chip of row) {
        const tone = view.chips[chipIndex++]?.tone ?? 'plain';
        ctx.globalAlpha = chipP;
        roundRectPath(ctx, cxp, cy, chip.w, chipH, chipH / 2);
        ctx.fillStyle =
          tone === 'plain'
            ? light ? '#f1f1f4' : frost ? 'rgba(5, 5, 8, 0.32)' : 'rgba(255, 255, 255, 0.1)'
            : frost ? 'rgba(5, 5, 8, 0.32)'
            : tone === 'good' ? (light ? '#dcfce7' : 'rgba(74, 222, 128, 0.16)') : (light ? '#fee2e2' : 'rgba(248, 113, 113, 0.16)');
        ctx.fill();
        ctx.fillStyle =
          tone === 'plain'
            ? light ? '#3f3f46' : 'rgba(255, 255, 255, 0.88)'
            : tone === 'good' ? (light ? '#16a34a' : '#86efac') : (light ? '#dc2626' : '#fca5a5');
        ctx.font = cf(600, chipSize);
        ctx.save();
        ctx.beginPath();
        ctx.rect(cxp, cy, chip.w, chipH);
        ctx.clip();
        ctx.fillText(chip.label, cxp + 10 * f, cy + chipH / 2 + chipSize * 0.36);
        ctx.restore();
        cxp += chip.w + 6 * f;
      }
      cy += chipH + 6 * f;
    }
    if (sentenceLines.length) {
      ctx.globalAlpha = chipP;
      ctx.font = cf(500, sentenceSize);
      ctx.fillStyle = light ? '#3f3f46' : 'rgba(255, 255, 255, 0.88)';
      cy += 4 * f;
      for (const line of sentenceLines) {
        ctx.fillText(line, left, cy + sentenceSize);
        cy += sentenceSize * 1.35;
      }
      cy += 4 * f;
    }
    cy += 10 * f;
    ctx.globalAlpha = done ? 1 : phase(t, 350, 800);

    // Rodape do cartao: linha, marca e endereco.
    ctx.fillStyle = light ? 'rgba(10, 10, 15, 0.08)' : 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(left, cy, cardInnerW, Math.max(1, f));
    cy += 12 * f;
    const logoH = 17 * f;
    ctx.drawImage(assets.logo, left, cy, logoH * LOGO_RATIO, logoH);
    ctx.font = cf(600, 11 * f);
    ctx.fillStyle = ink;
    ctx.fillText('Tickrify', left + logoH * LOGO_RATIO + 8 * f, cy + logoH * 0.72);
    ctx.textAlign = 'right';
    ctx.font = cf(500, 11 * f);
    ctx.globalAlpha *= 0.55;
    ctx.fillText(view.footerUrl, left + cardInnerW, cy + logoH * 0.72);
    ctx.textAlign = 'left';
    y += cardH + F.gap * f;
  }

  // 5. Bloco do codigo de indicacao.
  if (view.code) {
    const lift = rise(1200);
    ctx.textAlign = 'center';
    ctx.fillStyle = ink;
    ctx.font = cf(700, F.code * f);
    let cy = y + F.code * f * 0.95 + lift;
    ctx.fillText('Analyze with me on Tickrify', cx, cy);
    if (view.code.code) {
      cy += 4 * f + F.code * f * 1.2;
      const label = 'Code ';
      const lw = ctx.measureText(label).width;
      const vw = ctx.measureText(view.code.code).width;
      ctx.textAlign = 'left';
      ctx.fillText(label, cx - (lw + vw) / 2, cy);
      ctx.fillStyle = '#3b82f6';
      ctx.fillText(view.code.code, cx - (lw + vw) / 2 + lw, cy);
      ctx.textAlign = 'center';
    }
    cy += 12 * f + F.code * f * 0.25;
    ctx.font = cf(600, pillSize);
    const pw = ctx.measureText(view.code.url).width + 36 * f;
    const ph = pillSize + 20 * f;
    roundRectPath(ctx, cx - pw / 2, cy, pw, ph, ph / 2);
    ctx.fillStyle = '#0066ff';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(view.code.url, cx, cy + ph / 2 + pillSize * 0.36);
    y = cy + ph;
  } else {
    y -= F.gap * f;
  }

  // 6. Aviso pequeno no pe, fora do que o app cobre no story.
  ctx.globalAlpha = done ? 1 : phase(t, 1400, 1800);
  ctx.textAlign = 'center';
  ctx.font = cf(500, 9 * f);
  ctx.fillStyle = light ? 'rgba(10, 10, 15, 0.45)' : 'rgba(255, 255, 255, 0.5)';
  // Nunca encosta no ultimo bloco: no story fica acima da barra do app, se couber.
  ctx.fillText(view.disclaimer, cx, Math.min(H - 24 * f, Math.max(y + 28 * f, H - (format === 'story' ? 260 : F.padY * f * 0.6))));
  ctx.textAlign = 'left';
  ctx.globalAlpha = 1;
}

/** Cena do composer (preview, PNG e video). A foto entra na chave pelo tamanho, nunca o conteudo. */
export function composerScene(model: ComposerModel, format: ShareFormat, photo: string | null): ShareScene {
  const light = isLightBackground(model.background);
  return {
    key: `composer:${format}:${JSON.stringify(model)}:${photo ? `${photo.length}:${photo.slice(-32)}` : ''}`,
    size: COMPOSER_FORMATS[format],
    videoScale: 1,
    prepare: async () => {
      const [assets] = await Promise.all([
        loadComposerAssets(light, model.background === 'photo' ? photo : null, markSymbolOf(composerView(model).symbol)),
        ensureShareFonts(),
      ]);
      return (ctx, t, scale) => renderComposerFrame(ctx, model, format, assets, t, scale);
    },
  };
}
