import { useAuth } from '@clerk/clerk-react';
import { useQuery } from '@tanstack/react-query';
import { buildApiUrl } from './api';

/**
 * Agenda (10/12/2026): `GET /api/calendar/week`. So leitura; o que esta aqui
 * nunca vai para a analise. A tela da Agenda, a faixa do inicio e o selo do
 * Vigiando leem o mesmo cache (uma chamada por conjunto de ativos).
 */
export type Tendency = 'up' | 'down';
export type CentralBank = 'fed' | 'ecb' | 'boe' | 'boj' | 'snb' | 'rba' | 'rbnz' | 'boc';
export interface ScenarioSide { currency: 'strengthen' | 'weaken'; assets: Array<{ symbol: string; tendency: Tendency }> }
export interface AgendaReactionItem { symbol: string; move5m: number; move1h: number; move4h: number; pct1h: number }
export interface AgendaHistory { symbol: string; n: number; avgAbs1h: number; maxAbs1h: number }
export type MonitorStatus =
  | 'monitoring' | 'leaning_buy' | 'leaning_sell' | 'no_direction'
  | 'confirmed_buy' | 'confirmed_sell' | 'invalidated' | 'expired';
/** Resultado em +1h do confirmado: do nivel de confirmacao ao preco em +1h, a favor do lado (negativo = contra). */
export interface MonitorResult1h { points: number; pct: number; favorable: boolean }
export interface AgendaMonitorItem {
  symbol: string;
  status: MonitorStatus;
  /** Lado da 1a vela de 5 min forte; fica depois do Encerrado. */
  leaning: 'buy' | 'sell' | null;
  level: number | null;
  openPrice: number | null;
  confirmedAt: string | null;
  result1h: MonitorResult1h | null;
  /** Confirmado sem resultado ainda: hora em que o resultado do +1h sai (evento + 4h e folga). */
  result1hAt: string | null;
}

export interface AgendaEvent {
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
  /** `bank` so nas familias de banco central (decisao, fala, ata, comunicado, coletiva). */
  family: { id: string; kind: 'numeric' | 'speech'; bank: CentralBank | null } | null;
  scenarios: { above: ScenarioSide; below: ScenarioSide } | null;
  reaction: { status: 'measured'; items: AgendaReactionItem[] } | { status: 'measuring' } | null;
  history: AgendaHistory[];
  /** Ativos do monitor de noticia (evento High; vazio = sem monitor). */
  monitorSymbols: string[];
  monitor: AgendaMonitorItem[];
}

export interface AgendaWeek {
  degraded: boolean;
  generatedAt: string;
  myAssets: string[];
  currencies: Record<string, string[]>;
  events: AgendaEvent[];
}

/** `symbols` = ativos a cruzar alem do "My assets" (ex.: os do Vigiando). */
export function useAgendaWeek(enabled: boolean, symbols: string[] = []) {
  const { getToken } = useAuth();
  const list = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))].sort().slice(0, 20);
  return useQuery({
    queryKey: ['agenda-week', list.join(',')],
    queryFn: async (): Promise<AgendaWeek> => {
      const token = await getToken();
      const qs = list.length ? `?symbols=${encodeURIComponent(list.join(','))}` : '';
      const res = await fetch(buildApiUrl(`/api/calendar/week${qs}`), {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`agenda_${res.status}`);
      return (await res.json()) as AgendaWeek;
    },
    enabled,
    staleTime: 5 * 60_000,
    refetchInterval: 10 * 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

/** Monitor de noticia (15/12/2026): de T-10 a T+30, igual ao worker (agenda-monitor.ts). */
export const MONITOR_LEAD_MS = 10 * 60_000;
export const MONITOR_END_MS = 30 * 60_000;
export type MonitorPhase = 'idle' | 'live' | 'done';
export function monitorPhase(event: Pick<AgendaEvent, 'eventAt' | 'monitorSymbols'>, now: number): MonitorPhase {
  if (!event.monitorSymbols?.length) return 'idle';
  const at = Date.parse(event.eventAt);
  if (now < at - MONITOR_LEAD_MS) return 'idle';
  return now <= at + MONITOR_END_MS ? 'live' : 'done';
}

export interface AgendaLive {
  generatedAt: string;
  events: Array<{ id: string; currency: string; title: string; eventAt: string; symbols: string[]; monitor: AgendaMonitorItem[] }>;
}

/**
 * Intervalo do /live: 5 s de T+4 a T+31 (a 1a vela de 5 min e a confirmacao),
 * 10 s no resto de T-10 a T+31 e 30 s fora de qualquer janela.
 */
export function livePollMs(events: ReadonlyArray<Pick<AgendaEvent, 'eventAt' | 'monitorSymbols'>>, now: number): number {
  let ms = 30_000;
  for (const e of events) {
    if (!e.monitorSymbols?.length) continue;
    const rel = now - Date.parse(e.eventAt);
    if (rel >= 4 * 60_000 && rel <= 31 * 60_000) return 5_000;
    if (rel >= -MONITOR_LEAD_MS && rel <= 31 * 60_000) ms = 10_000;
  }
  return ms;
}

/** `GET /api/calendar/live`: so o banco, no intervalo de `livePollMs`, recalculado a cada consulta. */
export function useAgendaLive(enabled: boolean, events: ReadonlyArray<Pick<AgendaEvent, 'eventAt' | 'monitorSymbols'>>) {
  const { getToken } = useAuth();
  return useQuery({
    queryKey: ['agenda-live'],
    queryFn: async (): Promise<AgendaLive> => {
      const token = await getToken();
      const res = await fetch(buildApiUrl('/api/calendar/live'), {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`agenda_live_${res.status}`);
      return (await res.json()) as AgendaLive;
    },
    enabled,
    staleTime: 5_000,
    refetchInterval: () => livePollMs(events, Date.now()),
    retry: 0,
  });
}

/** Estado mais novo do /live por cima da semana (mesma chave moeda|titulo|horario). */
export function mergeLive(week: AgendaWeek | undefined, live: AgendaLive | undefined): AgendaWeek | undefined {
  if (!week || !live?.events.length) return week;
  const byId = new Map(live.events.map((e) => [e.id, e]));
  return {
    ...week,
    events: week.events.map((e) => {
      const l = byId.get(e.id);
      return l ? { ...e, monitorSymbols: l.symbols, monitor: l.monitor } : e;
    }),
  };
}

/** O evento mexe com o ativo? Pelas moedas do ativo que o servidor devolveu (regra do news guard). */
export function eventTouches(event: Pick<AgendaEvent, 'currency'>, symbol: string, currencies: Record<string, string[]>): boolean {
  return (currencies[symbol.toUpperCase()] ?? []).includes(event.currency);
}

/** Minutos ate o evento contados de agora (a resposta fica em cache por minutos). */
export const minutesFromNow = (event: Pick<AgendaEvent, 'eventAt'>, now: number) => Math.round((Date.parse(event.eventAt) - now) / 60_000);

/** "1h 20m" / "40 min" pelos moldes do idioma. */
export function formatCountdown(minutes: number, units: { hm: string; min: string }): string {
  const m = Math.max(0, minutes);
  if (m < 60) return units.min.replace('{m}', String(m));
  return units.hm.replace('{h}', String(Math.floor(m / 60))).replace('{m}', String(m % 60));
}

/** Dia local (AAAA-MM-DD no fuso do aparelho) para agrupar. */
export function localDayKey(iso: string | number): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "Fri, Dec 12" no idioma, no fuso do aparelho. */
export function formatEventDay(iso: string | number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(iso));
}

/** Hora no padrao do idioma ("5:30 AM" no ingles, 24h nos outros), no fuso do aparelho. */
export function formatEventTime(iso: string | number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}

/** "Fri, Dec 12 · 5:30 AM"; dia todo vira "Fri, Dec 12 · All day". */
export function formatEventWhen(event: Pick<AgendaEvent, 'eventAt' | 'allDay'>, locale: string, allDayLabel: string): string {
  return `${formatEventDay(event.eventAt, locale)} · ${event.allDay ? allDayLabel : formatEventTime(event.eventAt, locale)}`;
}

/** "GMT-3" do aparelho (sem `timeZone` fixo). */
export function deviceOffsetLabel(at: number = Date.now()): string {
  const part = new Intl.DateTimeFormat('en-US', { timeZoneName: 'shortOffset' }).formatToParts(new Date(at)).find((p) => p.type === 'timeZoneName');
  return part?.value ?? 'GMT';
}

/** Proximo evento High dos ativos da pessoa nas proximas 24h (faixa do inicio). */
export function nextStrongEvent(week: AgendaWeek | undefined, now: number): { event: AgendaEvent; assets: string[] } | null {
  if (!week || week.degraded || week.myAssets.length === 0) return null;
  for (const event of week.events) {
    const m = minutesFromNow(event, now);
    if (event.impact !== 'High' || m < 0 || m > 24 * 60) continue;
    const assets = week.myAssets.filter((s) => eventTouches(event, s, week.currencies));
    if (assets.length) return { event, assets };
  }
  return null;
}

/** Primeiro evento High do ativo entre agora e `untilMs` (selo do Vigiando). */
export function strongEventBefore(week: AgendaWeek | undefined, symbol: string | null, untilMs: number, now: number): AgendaEvent | null {
  if (!week || week.degraded || !symbol) return null;
  return week.events.find((e) => {
    const at = Date.parse(e.eventAt);
    return e.impact === 'High' && at >= now && at <= untilMs && eventTouches(e, symbol, week.currencies);
  }) ?? null;
}
