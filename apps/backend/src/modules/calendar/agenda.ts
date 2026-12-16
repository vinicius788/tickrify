/**
 * Agenda (10/12/2026): a semana do calendario economico com cenarios por
 * TEMPLATE, sem IA. SO LE: nada daqui vai para a analise, o prompt ou a
 * decisao do motor. Os eventos saem pelo metodo publico do
 * EconomicCalendarService (o mesmo cache de 1h, sem mudar nada nele), no
 * padrao do market-archive: um pedido por par que cobre as 8 moedas.
 *
 * Cenario so diz "tende a", sempre condicional: o ativo herda a direcao pela
 * posicao da moeda no par (base sobe com a moeda, cotacao cai). Indice nao e
 * par: aparece como afetado, sem direcao.
 */
import { candleMarketOf } from '../market/candle-store';
import { INDEX_COINS } from '../market/hyperliquid';
import { loadMonitor, monitorSymbols, type MonitorView } from './agenda-monitor';
import { REACTION_RULES, isVisibleSymbol, loadReactions, measuredSymbols, type HistoryView, type ReactionView } from './agenda-reactions';
import { EconomicCalendarService, SYMBOL_CURRENCIES, getCurrenciesForSymbol, type CalendarQueryResult } from './calendar.service';

export type FamilyKind = 'numeric' | 'speech';
export interface EventFamily {
  id: string;
  kind: FamilyKind;
  /** Casa com o titulo do ForexFactory. A ordem da lista decide (o mais especifico primeiro). */
  pattern: RegExp;
  /** Dado ACIMA da previsao fortalece a moeda? null = fala/evento, sem direcao. */
  aboveStrengthens: boolean | null;
}

/** As familias que mais movem preco. Fala, coletiva, ata e comunicado vem antes da decisao. */
export const EVENT_FAMILIES: readonly EventFamily[] = [
  { id: 'press_conference', kind: 'speech', pattern: /press conference/i, aboveStrengthens: null },
  { id: 'minutes', kind: 'speech', pattern: /\bminutes\b/i, aboveStrengthens: null },
  { id: 'policy_statement', kind: 'speech', pattern: /(monetary policy|rate|fomc|policy) statement|monetary policy (report|assessment)/i, aboveStrengthens: null },
  // So fala de banco central (sigla do banco no titulo, como o ForexFactory escreve); "President Trump Speaks" fica sem familia.
  { id: 'cb_speech', kind: 'speech', pattern: /\b(fed|fomc|ecb|buba|boe|mpc|boj|snb|rba|rbnz|boc)\b.*\b(speaks|testifies)\b|\b(fed|fomc|ecb|boe|boj|snb|rba|rbnz|boc)\b.*testimony/i, aboveStrengthens: null },
  { id: 'rate_decision', kind: 'numeric', pattern: /federal funds rate|main refinancing rate|official bank rate|policy rate|cash rate|overnight rate|interest rate decision/i, aboveStrengthens: true },
  { id: 'core_cpi', kind: 'numeric', pattern: /\bcore cpi\b|trimmed mean cpi|median cpi/i, aboveStrengthens: true },
  { id: 'cpi', kind: 'numeric', pattern: /\bcpi\b|consumer price index|inflation rate/i, aboveStrengthens: true },
  { id: 'pce', kind: 'numeric', pattern: /\bpce\b/i, aboveStrengthens: true },
  { id: 'ppi', kind: 'numeric', pattern: /\bppi\b|producer price/i, aboveStrengthens: true },
  { id: 'nfp', kind: 'numeric', pattern: /non-?farm (employment change|payrolls)/i, aboveStrengthens: true },
  { id: 'jobless_claims', kind: 'numeric', pattern: /unemployment claims|jobless claims|claimant count/i, aboveStrengthens: false },
  { id: 'unemployment', kind: 'numeric', pattern: /unemployment rate/i, aboveStrengthens: false },
  { id: 'employment', kind: 'numeric', pattern: /employment change|jolts|adp/i, aboveStrengthens: true },
  { id: 'gdp', kind: 'numeric', pattern: /\bgdp\b/i, aboveStrengthens: true },
  { id: 'retail_sales', kind: 'numeric', pattern: /retail sales/i, aboveStrengthens: true },
  { id: 'pmi', kind: 'numeric', pattern: /\bism\b|\bpmi\b/i, aboveStrengthens: true },
];

export function matchFamily(title: string): EventFamily | null {
  return EVENT_FAMILIES.find((f) => f.pattern.test(title)) ?? null;
}

/** Familias de banco central: o banco sai da moeda do evento (o ForexFactory lista o evento na moeda do banco). */
const CENTRAL_BANK_FAMILIES = new Set(['press_conference', 'minutes', 'policy_statement', 'cb_speech', 'rate_decision']);
export type CentralBank = 'fed' | 'ecb' | 'boe' | 'boj' | 'snb' | 'rba' | 'rbnz' | 'boc';
const BANK_BY_CURRENCY: Record<string, CentralBank> = {
  USD: 'fed', EUR: 'ecb', GBP: 'boe', JPY: 'boj', CHF: 'snb', AUD: 'rba', NZD: 'rbnz', CAD: 'boc',
};

export function centralBankOf(family: EventFamily | null, currency: string): CentralBank | null {
  if (!family || !CENTRAL_BANK_FAMILIES.has(family.id)) return null;
  return BANK_BY_CURRENCY[currency] ?? null;
}

/** Numero da previsao ("0.3%", "215K", "<0.1%"): so para saber se ha previsao comparavel. */
export function parseForecast(value: string | null | undefined): number | null {
  const m = /-?\d+(?:\.\d+)?/.exec(String(value ?? '').replace(/,/g, ''));
  return m ? Number(m[0]) : null;
}

export type Tendency = 'up' | 'down';

/**
 * Para onde o ativo tende se a moeda FORTALECE: base do par sobe, cotacao cai.
 * USDT/USDC contam como USD (BTCUSDT cai com o dolar forte). Sem par = null.
 */
export function tendencyIfStrengthens(symbol: string, currency: string): Tendency | null {
  const key = candleMarketOf(symbol)?.key ?? symbol.toUpperCase();
  const clean = key.replace(/USD[TC]$/, 'USD');
  if (!/^[A-Z]{6}$/.test(clean)) return null;
  if (clean.slice(0, 3) === currency) return 'up';
  if (clean.slice(3, 6) === currency) return 'down';
  return null;
}

const flip = (t: Tendency | null): Tendency | null => (t === 'up' ? 'down' : t === 'down' ? 'up' : null);

/**
 * Ativos afetados por moeda: o mapa do calendario invertido, so com ativo que
 * tem fonte de velas (sem petroleo, um nome por par), mais os indices com
 * fonte, que o calendario ja le como USD. Ouro e o par contra o dolar primeiro.
 */
export function affectedSymbols(currency: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (symbol: string) => {
    const key = candleMarketOf(symbol)?.key;
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(key);
  };
  const entries = Object.entries(SYMBOL_CURRENCIES).filter(([, list]) => list.includes(currency));
  const rank = (s: string) => (s === 'XAUUSD' ? 0 : /^[A-Z]{6}$/.test(s) && s.includes('USD') ? 1 : 2);
  entries.sort((a, b) => rank(a[0]) - rank(b[0]));
  for (const [symbol] of entries) add(symbol);
  if (currency === 'USD') for (const index of Object.keys(INDEX_COINS)) add(index);
  return out;
}

export interface ScenarioAsset { symbol: string; tendency: Tendency }
export interface Scenarios {
  /** O que a moeda tende a fazer se o dado vier acima da previsao. */
  above: { currency: 'strengthen' | 'weaken'; assets: ScenarioAsset[] };
  below: { currency: 'strengthen' | 'weaken'; assets: ScenarioAsset[] };
}

export function buildScenarios(family: EventFamily | null, currency: string, forecast: string | null, symbols: string[]): Scenarios | null {
  if (!family || family.kind !== 'numeric' || family.aboveStrengthens === null || parseForecast(forecast) === null) return null;
  const pick = (strengthens: boolean) => ({
    currency: strengthens ? ('strengthen' as const) : ('weaken' as const),
    assets: symbols
      .map((symbol) => {
        const t = tendencyIfStrengthens(symbol, currency);
        return { symbol, tendency: strengthens ? t : flip(t) };
      })
      .filter((a): a is ScenarioAsset => a.tendency !== null),
  });
  return { above: pick(family.aboveStrengthens), below: pick(!family.aboveStrengthens) };
}

// ─── Semana ──────────────────────────────────────────────────────────────────

/** Pares que cobrem as moedas do calendario (USD, EUR, GBP, JPY, CHF, AUD, NZD, CAD), como no market-archive. */
const CALENDAR_SYMBOLS = ['EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'AUDUSD', 'NZDUSD', 'USDCAD'];

export interface WeekEvent {
  /** Chave do CalendarEventArchive: moeda|titulo|horario ISO. */
  id: string;
  currency: string;
  title: string;
  impact: 'High' | 'Medium';
  eventAt: string;
  allDay: boolean;
  forecast: string | null;
  previous: string | null;
  minutesUntil: number;
  affectedSymbols: string[];
  /** `bank` = banco central do evento (decisao, fala, ata, comunicado, coletiva); a tela usa para a frase "What it is". */
  family: { id: string; kind: FamilyKind; bank: CentralBank | null } | null;
  scenarios: Scenarios | null;
}

type CalendarReader = Pick<EconomicCalendarService, 'getEventsForSymbol'>;

export const eventKey = (currency: string, title: string, eventAt: Date) => `${currency}|${title}|${eventAt.toISOString()}`;

/** Eventos High/Medium da semana do feed, de todas as moedas, sem repetir. */
export async function readAgendaWeek(calendar: CalendarReader, now: Date): Promise<{ events: WeekEvent[]; degraded: boolean }> {
  // Referencia no minuto cheio, 7 dias atras, janela de 14: a semana inteira do feed.
  const nowMinute = Math.floor(now.getTime() / 60_000) * 60_000;
  const ref = new Date(nowMinute - 7 * 24 * 3_600_000);
  const byKey = new Map<string, WeekEvent>();
  let degraded = false;
  for (const symbol of CALENDAR_SYMBOLS) {
    const result: CalendarQueryResult = await calendar.getEventsForSymbol(symbol, ref, 14 * 24);
    degraded ||= result.degraded;
    for (const e of result.events) {
      const impact = e.impact === 'High' || e.impact === 'Medium' ? e.impact : null;
      if (typeof e.minutesUntil !== 'number' || !e.title || !e.country || !impact) continue;
      const at = new Date(ref.getTime() + e.minutesUntil * 60_000);
      const id = eventKey(e.country, e.title, at);
      if (byKey.has(id)) continue;
      const family = matchFamily(e.title);
      const symbols = affectedSymbols(e.country);
      const forecast = e.forecast?.trim() || null;
      byKey.set(id, {
        id,
        currency: e.country,
        title: e.title,
        impact,
        eventAt: at.toISOString(),
        allDay: /all day|tentative/i.test(e.time || ''),
        forecast,
        previous: e.previous?.trim() || null,
        minutesUntil: Math.round((at.getTime() - nowMinute) / 60_000),
        affectedSymbols: symbols,
        family: family ? { id: family.id, kind: family.kind, bank: centralBankOf(family, e.country) } : null,
        scenarios: buildScenarios(family, e.country, forecast, symbols),
      });
    }
  }
  const events = [...byKey.values()].sort((a, b) => a.eventAt.localeCompare(b.eventAt) || a.currency.localeCompare(b.currency));
  return { events, degraded };
}

/** Moedas de cada ativo da pessoa, pela mesma regra do news guard. */
export function currenciesOf(symbols: string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const symbol of symbols) out[symbol] = getCurrenciesForSymbol(symbol);
  return out;
}

// ─── Resposta da rota /calendar/week ─────────────────────────────────────────

export interface AgendaWeekEvent extends WeekEvent {
  /** Evento High passado: medido (so cripto/indice) ou medindo; null = nada a mostrar. */
  reaction: { status: 'measured'; items: ReactionView[] } | { status: 'measuring' } | null;
  /** Mesmo evento antes, n >= 3, so cripto/indice. */
  history: HistoryView[];
  /** Ativos que o monitor de noticia acompanha (evento High; vazio = sem monitor). */
  monitorSymbols: string[];
  /** Estado do monitor por ativo (agenda-monitor.ts), lido so do banco. */
  monitor: MonitorView[];
}

export interface AgendaWeek {
  degraded: boolean;
  generatedAt: string;
  /** Ativos da lista "My assets" da pessoa (vazio = filtro desligado por padrao). */
  myAssets: string[];
  /** Moedas de cada ativo pedido (lista da pessoa + `symbols` da tela), pela regra do news guard. */
  currencies: Record<string, string[]>;
  events: AgendaWeekEvent[];
}

type ReactionDb = Parameters<typeof loadReactions>[0];

export async function buildAgendaWeek(
  calendar: CalendarReader,
  db: ReactionDb,
  myAssets: string[],
  extraSymbols: string[],
  now: Date,
): Promise<AgendaWeek> {
  const { events, degraded } = await readAgendaWeek(calendar, now);
  const { measured, history } = await loadReactions(db, events, now);
  const monitor = await loadMonitor(db, events.filter((e) => e.impact === 'High'));
  const out: AgendaWeekEvent[] = events.map((e) => {
    const past = e.minutesUntil < 0;
    const items = measured.get(e.id) ?? [];
    const canMeasure = e.impact === 'High' && measuredSymbols(e.currency).some(isVisibleSymbol);
    const fresh = Date.parse(e.eventAt) >= now.getTime() - REACTION_RULES.maxAgeMs;
    const reaction: AgendaWeekEvent['reaction'] = !past
      ? null
      : items.length > 0
        ? { status: 'measured', items }
        : canMeasure && fresh
          ? { status: 'measuring' }
          : null;
    const symbols = e.impact === 'High' && !e.allDay ? monitorSymbols(e.currency, new Date(e.eventAt)) : [];
    return {
      ...e,
      reaction,
      history: past ? [] : history.get(`${e.currency}|${e.title}`) ?? [],
      monitorSymbols: symbols,
      monitor: monitor.get(e.id) ?? [],
    };
  });
  return {
    degraded,
    generatedAt: now.toISOString(),
    myAssets,
    currencies: currenciesOf([...new Set([...myAssets, ...extraSymbols])]),
    events: out,
  };
}
