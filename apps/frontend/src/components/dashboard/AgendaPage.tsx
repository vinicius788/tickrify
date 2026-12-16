import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CalendarClock, ChevronDown, LineChart, ShieldAlert } from 'lucide-react';
import { formatNumber } from '@/lib/i18n';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { track } from '@/lib/analytics';
import { displayAsset } from '@/lib/api';
import { deviceOffsetLabel, eventTouches, formatCountdown, formatEventTime, formatEventWhen, localDayKey, mergeLive, minutesFromNow, monitorPhase, nextStrongEvent, useAgendaLive, useAgendaWeek, MONITOR_END_MS, type AgendaEvent, type AgendaMonitorItem, type AgendaWeek, type MonitorStatus } from '@/lib/agenda';
import EmptyState, { ErrorState, LoadingState } from './EmptyState';
import AssetMark from './AssetMark';

const DATE_LOCALES: Record<string, string> = {
  pt: 'pt-BR', en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ja: 'ja-JP',
};
const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ''));

/** Ativos visiveis no cartao fechado; o resto vira "+N". */
const ASSETS_SHOWN = 4;
/** Ativos por linha de cenario no cartao aberto (os da pessoa primeiro); o resto vira "+N". */
const SCENARIO_ASSETS = 3;
const BANK_FAMILIES = new Set(['rate_decision', 'press_conference', 'minutes', 'policy_statement', 'cb_speech']);
type Impact = 'high' | 'all';

const card = 'rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)]';
const pill = (on: boolean) =>
  `shrink-0 whitespace-nowrap rounded-[10px] px-3.5 py-2 text-[13px] font-semibold transition-colors ${on ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`;

/**
 * Agenda (10/12/2026): calendario economico da semana com cenarios por
 * template (sem IA), no visual do Watching.dc.html e do Analysis.dc.html.
 * So leitura. Cenario sempre condicional ("tende a"); nunca manda entrar.
 * Fonte degradada nunca vira "sem eventos".
 */
const AgendaPage = ({ eyebrow, onStartAnalysis }: { eyebrow?: ReactNode; onStartAnalysis: (asset?: string) => void }) => {
  const { t, language } = useLanguage();
  const g = t.agenda;
  const locale = DATE_LOCALES[language] ?? 'en-US';
  const [params] = useSearchParams();
  const query = useAgendaWeek(true);
  const [now, setNow] = useState(() => Date.now());
  const live = useAgendaLive(Boolean(query.data), query.data?.events ?? []);
  const week = useMemo(() => mergeLive(query.data, live.data), [query.data, live.data]);
  const hasAssets = (week?.myAssets.length ?? 0) > 0;
  const [mineChoice, setMineChoice] = useState<boolean | null>(null);
  const onlyMine = hasAssets && (mineChoice ?? true);
  const [impact, setImpact] = useState<Impact>('high');
  const [showEarlier, setShowEarlier] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    track('agenda_viewed', { source: params.get('from') ?? 'nav' });
    // Uma vez por abertura da tela.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeMine = (value: boolean) => {
    setMineChoice(value);
    track('agenda_filter_changed', { filter: 'mine', value });
  };
  const changeImpact = (value: Impact) => {
    setImpact(value);
    track('agenda_filter_changed', { filter: 'impact', value });
  };

  const { earlier, upcoming } = useMemo(() => {
    const today = localDayKey(now);
    const list = (week?.events ?? []).filter((e) =>
      (impact === 'all' || e.impact === 'High') &&
      (!onlyMine || week!.myAssets.some((s) => eventTouches(e, s, week!.currencies))));
    const groups = new Map<string, AgendaEvent[]>();
    for (const e of list) {
      const key = localDayKey(e.eventAt);
      groups.set(key, [...(groups.get(key) ?? []), e]);
    }
    const days = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
    return { earlier: days.filter(([d]) => d < today), upcoming: days.filter(([d]) => d >= today) };
  }, [week, impact, onlyMine, now]);

  const dayLabel = (key: string) => {
    const today = localDayKey(now);
    const tomorrow = localDayKey(now + 24 * 3_600_000);
    const [y, m, d] = key.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    const short = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(date);
    if (key === today) return `${g.today} · ${short}`;
    if (key === tomorrow) return `${g.tomorrow} · ${short}`;
    return new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'short' }).format(date);
  };
  const earlierCount = earlier.reduce((n, [, list]) => n + list.length, 0);
  const renderDays = (days: Array<[string, AgendaEvent[]]>) =>
    days.map(([key, list]) => (
      <section key={key} aria-label={dayLabel(key)} data-testid={`agenda-day-${key}`} className="flex flex-col gap-2">
        <h2 className="tk-eyebrow px-1 text-[13px] font-semibold text-[var(--text-secondary)]">{dayLabel(key)}</h2>
        <ul className="flex flex-col gap-2.5">
          {list.map((e) => <EventCard key={e.id} event={e} week={week as AgendaWeek} onlyMine={onlyMine} now={now} locale={locale} onAnalyze={onStartAnalysis} />)}
        </ul>
      </section>
    ));

  return (
    <div className="flex w-full max-w-[880px] flex-col gap-3" data-testid="agenda-page">
      <div>
        {eyebrow}
        <h1 className="mt-0.5 text-[26px] font-bold tracking-[-0.045em] text-[var(--text-primary)] md:text-[30px]">{g.title}</h1>
        <p className="mt-1.5 max-w-2xl text-[13px] text-[var(--text-secondary)]">{g.subtitle}</p>
        <p data-testid="agenda-timezone" className="mt-1 text-xs text-[var(--text-faint)]">{fill(g.timeZoneNote, { tz: deviceOffsetLabel(now) })}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {hasAssets ? (
          <div key="mine" role="tablist" aria-label={g.onlyMine} className="flex gap-0.5 rounded-xl bg-[var(--fill-2)] p-[3px]">
            <button type="button" role="tab" aria-selected={onlyMine} data-testid="agenda-mine" onClick={() => changeMine(true)} className={pill(onlyMine)}>{g.onlyMine}</button>
            <button type="button" role="tab" aria-selected={!onlyMine} data-testid="agenda-all" onClick={() => changeMine(false)} className={pill(!onlyMine)}>{g.allAssets}</button>
          </div>
        ) : null}
        <div role="tablist" aria-label={g.high} className="flex gap-0.5 rounded-xl bg-[var(--fill-2)] p-[3px]">
          <button type="button" role="tab" aria-selected={impact === 'high'} data-testid="agenda-impact-high" onClick={() => changeImpact('high')} className={pill(impact === 'high')}>{g.impactHigh}</button>
          <button type="button" role="tab" aria-selected={impact === 'all'} data-testid="agenda-impact-all" onClick={() => changeImpact('all')} className={pill(impact === 'all')}>{g.impactAll}</button>
        </div>
      </div>
      {week && !hasAssets ? <p key="no-assets" className="px-1 text-xs text-[var(--text-secondary)]">{g.noAssets}</p> : null}

      {query.isLoading ? (
        <div key="loading" className={card}><LoadingState label={t.common.loading} /></div>
      ) : query.isError || !week ? (
        <div key="failed" data-testid="agenda-degraded" className={card}>
          <ErrorState title={g.degradedTitle} description={g.degradedBody} retryLabel={t.common.retry} onRetry={() => void query.refetch()} />
        </div>
      ) : (
        <div key="list" className="flex flex-col gap-4">
          {week.degraded ? (
            <div key="degraded" data-testid="agenda-degraded" className={card}>
              <ErrorState title={g.degradedTitle} description={g.degradedBody} retryLabel={t.common.retry} onRetry={() => void query.refetch()} />
            </div>
          ) : upcoming.length === 0 ? (
            <div key="empty" data-testid="agenda-empty" className={card}>
              <EmptyState
                icon={CalendarClock}
                title={onlyMine ? g.emptyMine : g.emptyAll}
                description={g.subtitle}
                ctaLabel={onlyMine ? g.allAssets : t.nav.newAnalysis}
                onCta={onlyMine ? () => changeMine(false) : () => onStartAnalysis()}
              />
            </div>
          ) : null}
          {renderDays(upcoming)}
          {earlierCount > 0 ? (
            <div key="earlier" className="flex flex-col gap-4">
              <button
                type="button"
                data-testid="agenda-earlier"
                onClick={() => setShowEarlier((v) => !v)}
                className="self-start text-xs font-semibold text-[var(--text-secondary)] underline-offset-2 transition-colors hover:text-[var(--text-primary)] hover:underline"
              >
                <span key={showEarlier ? 'hide' : 'show'}>{showEarlier ? g.hideEarlier : fill(g.earlier, { n: earlierCount })}</span>
              </button>
              {showEarlier ? renderDays(earlier) : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};

export default AgendaPage;

/**
 * Cartao do evento (10/12/2026): o cartao inteiro abre e fecha no lugar
 * (clique, Enter ou espaco). Fechado = resumo; aberto = linha do horario,
 * numeros, "What it is" da familia, cenarios em 3 linhas (sempre "tende a",
 * direcao pela posicao da moeda no par), historico de cripto/indice e o aviso
 * de risco. Sem familia: so a frase generica e o aviso.
 */
function EventCard({ event, week, onlyMine, now, locale, onAnalyze }: { event: AgendaEvent; week: AgendaWeek; onlyMine: boolean; now: number; locale: string; onAnalyze: (asset?: string) => void }) {
  const { t, language } = useLanguage();
  const g = t.agenda;
  const [open, setOpen] = useState(false);
  const minutes = minutesFromNow(event, now);
  const past = minutes < 0;
  const mine = week.myAssets.filter((s) => eventTouches(event, s, week.currencies));
  // Os ativos da pessoa primeiro; depois o resto do mapa do calendario, sem repetir.
  const assets = [...new Set([...mine, ...event.affectedSymbols])];
  const shown = assets.slice(0, ASSETS_SHOWN);
  const when = formatEventWhen(event, locale, g.allDay);
  const countdown = minutes >= 0 && minutes < 24 * 60 ? (minutes === 0 ? g.now : fill(g.inTime, { time: formatCountdown(minutes, g) })) : null;
  const num = (v: number) => formatNumber(v, language, { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 2 });
  const signed = (v: number) => `${v > 0 ? '+' : ''}${num(v)}`;
  const impactLabel = event.impact === 'High' ? g.high : g.medium;

  const money = (g.money as Record<string, string>)[event.currency] ?? event.currency;
  const familyId = event.family?.id ?? null;
  const bank = event.family?.bank ? g.banks[event.family.bank] : null;
  const whatTemplate = familyId && familyId in g.whatIs && (!BANK_FAMILIES.has(familyId) || bank)
    ? (g.whatIs as Record<string, string>)[familyId]
    : g.whatIs.generic;
  const whatIs = fill(whatTemplate, { bank: bank?.subj ?? '', of: bank?.of ?? '', money, currency: event.currency });
  const hasFamily = whatTemplate !== g.whatIs.generic;

  const numbers = [event.forecast ? `${g.forecast} ${event.forecast}` : null, event.previous ? `${g.previous} ${event.previous}` : null].filter(Boolean).join(' · ');
  const side = (which: 'above' | 'below') => {
    const s = event.scenarios![which];
    const ordered = [...s.assets].sort((a, b) => Number(mine.includes(b.symbol)) - Number(mine.includes(a.symbol)));
    const list = ordered.slice(0, SCENARIO_ASSETS).map((a) => `${displayAsset(a.symbol)} ${a.tendency === 'up' ? '↑' : '↓'}`).join(', ');
    const more = ordered.length > SCENARIO_ASSETS ? ` +${ordered.length - SCENARIO_ASSETS}` : '';
    const head = fill(s.currency === 'strengthen' ? g.tendStrong : g.tendWeak, { currency: event.currency });
    return [which === 'above' ? g.above : g.below, head, list ? `${list}${more}` : null].filter(Boolean).join(' → ');
  };

  const toggle = () => {
    if (!open) track('agenda_event_expanded', { currency: event.currency, impact: event.impact, family: familyId });
    setOpen((v) => !v);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle();
    }
  };

  const happened = past && event.reaction ? (
    <div key="happened" data-testid="agenda-happened" className="rounded-[12px] bg-[var(--fill-1)] px-3 py-2.5">
      <p className="text-xs font-semibold text-[var(--text-primary)]">{g.happened}</p>
      {event.reaction.status === 'measured' ? (
        <ul key="measured" className="mt-1 flex flex-col gap-0.5 text-xs tabular-nums text-[var(--text-secondary)]">
          {event.reaction.items.map((r) => (
            <li key={r.symbol}>{fill(g.move1h, { symbol: displayAsset(r.symbol), move: signed(r.move1h), pct: `${signed(r.pct1h)}%` })}</li>
          ))}
        </ul>
      ) : (
        <p key="measuring" className="mt-1 text-xs text-[var(--text-secondary)]">{g.measuring}</p>
      )}
    </div>
  ) : null;
  const history = !past && event.history.length > 0 ? (
    <ul key="history" data-testid="agenda-history" className="flex flex-col gap-1 text-xs tabular-nums text-[var(--text-secondary)]">
      {event.history.map((h) => (
        <li key={h.symbol}>{fill(g.history, { n: h.n, symbol: displayAsset(h.symbol), avg: num(h.avgAbs1h), max: num(h.maxAbs1h) })}</li>
      ))}
    </ul>
  ) : null;

  return (
    <li data-testid="agenda-event" data-impact={event.impact} className={`${card} ${past ? 'opacity-90' : ''}`}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        data-testid="agenda-card"
        onClick={toggle}
        onKeyDown={onKey}
        className="flex cursor-pointer flex-col gap-3 rounded-[18px] p-4 outline-none transition-colors hover:bg-[var(--fill-1)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
      >
        {open ? (
          <div key="open" data-testid="agenda-open" className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[15px] font-semibold leading-snug text-[var(--text-primary)]">
                  <span className="tabular-nums">{when}</span>
                  {` · ${event.currency} · ${impactLabel}: `}
                  <span className="font-bold tracking-[-0.02em]">{event.title}</span>
                </p>
                {numbers ? <p key="numbers" data-testid="agenda-numbers" className="mt-1 text-xs tabular-nums text-[var(--text-secondary)]">{numbers}</p> : null}
              </div>
              <ChevronDown aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 rotate-180 text-[var(--text-secondary)] transition-transform" />
            </div>
            <div data-testid="agenda-what" className="text-[13px] leading-relaxed">
              <p className="text-xs font-semibold text-[var(--text-primary)]">{g.whatIt}</p>
              <p className="mt-0.5 text-[var(--text-secondary)]">{whatIs}</p>
            </div>
            {hasFamily && event.scenarios ? (
              <ul key="scenarios" data-testid="agenda-scenarios" className="flex flex-col gap-1.5 text-[13px] tabular-nums text-[var(--text-secondary)]">
                <li>{side('below')}</li>
                <li>{`${g.inLine} → ${familyId === 'rate_decision' ? g.inlineRate : g.inlineOther}`}</li>
                <li>{side('above')}</li>
              </ul>
            ) : hasFamily ? (
              <p key="no-scenario" className="text-[13px] text-[var(--text-secondary)]">{event.family?.kind === 'speech' ? g.speech : g.noScenario}</p>
            ) : null}
            {history}
            {happened}
            <p className="flex gap-2 rounded-[12px] bg-[var(--fill-1)] px-3 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-primary)]" aria-hidden="true" />
              <span>{g.risk}</span>
            </p>
          </div>
        ) : (
          <div key="closed" className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] tabular-nums text-[var(--text-secondary)]">
                  <span data-testid="agenda-when" className="font-semibold text-[var(--text-primary)]">{when}</span>
                  {countdown ? (
                    <span key="countdown" data-testid="agenda-countdown" className="rounded-full bg-[var(--fill-2)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-primary)]">{countdown}</span>
                  ) : null}
                </p>
                <p className="mt-1 text-[17px] font-bold leading-snug tracking-[-0.03em] text-[var(--text-primary)]">{event.title}</p>
              </div>
              <div className="flex shrink-0 items-start gap-2">
                <div className="flex flex-col items-end gap-1">
                  <span className="rounded-[7px] bg-[var(--inverse-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--inverse-fg)]">{event.currency}</span>
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] font-semibold text-[var(--text-secondary)]">
                    <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${event.impact === 'High' ? 'bg-[var(--signal-sell)]' : 'bg-[var(--signal-hold)]'}`} />
                    <span key={event.impact}>{impactLabel}</span>
                  </span>
                </div>
                <ChevronDown aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-secondary)] transition-transform" />
              </div>
            </div>

            {event.forecast || event.previous ? (
              <dl key="numbers" className="flex gap-5 text-xs tabular-nums">
                <div><dt className="text-[var(--text-faint)]">{g.forecast}</dt><dd className="font-semibold text-[var(--text-primary)]">{event.forecast ?? '-'}</dd></div>
                <div><dt className="text-[var(--text-faint)]">{g.previous}</dt><dd className="font-semibold text-[var(--text-primary)]">{event.previous ?? '-'}</dd></div>
              </dl>
            ) : null}

            <div className="flex flex-wrap items-center gap-1.5" data-testid="agenda-assets">
              <span className="mr-0.5 text-xs text-[var(--text-faint)]">{g.affects}</span>
              {shown.map((s) => (
                <span key={s} className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-semibold ${mine.includes(s) && onlyMine ? 'border-[var(--border-heavy)] text-[var(--text-primary)]' : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'}`}>
                  <AssetMark symbol={s} size={14} />
                  {displayAsset(s)}
                </span>
              ))}
              {assets.length > ASSETS_SHOWN ? (
                <span key="more" className="text-xs font-semibold text-[var(--text-secondary)]">{`+${assets.length - ASSETS_SHOWN}`}</span>
              ) : null}
            </div>

            {history}
            {happened}
          </div>
        )}
      </div>
      <MonitorPanel event={event} onAnalyze={onAnalyze} />
    </li>
  );
}

const MONITOR_TONE: Record<'buy' | 'sell', string> = {
  buy: 'border-[var(--signal-buy-border)] bg-[var(--signal-buy-bg)] text-[var(--signal-buy)]',
  sell: 'border-[var(--signal-sell-border)] bg-[var(--signal-sell-bg)] text-[var(--signal-sell)]',
};

/** Depois de T+30 o que nao fechou na tela vira "Encerrado" (o worker grava o mesmo). */
function shownStatus(item: AgendaMonitorItem | undefined, done: boolean): MonitorStatus {
  const status = item?.status ?? 'monitoring';
  if (done && (status === 'monitoring' || status === 'leaning_buy' || status === 'leaning_sell')) return 'expired';
  return status;
}

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
};

/**
 * Monitor de noticia (15/12/2026): de T-10 a T+30 o selo "Monitorando" pulsa
 * com a contagem; por ativo, BUY/SELL da reacao do preco (Tendencia ou
 * Confirmado e o nivel), Sem direcao, Invalidado ou Encerrado. Desde 16/12 o
 * fim diz como terminou: confirmado com o resultado em +1h (verde a favor,
 * vermelho contra) ou a hora em que ele sai (evento + 4h e folga, do servidor) ou
 * que ainda nao saiu; Encerrado e Invalidado dizem o lado.
 * Nome do ativo e estado na mesma linha; so o texto do estado quebra.
 * O icone de grafico so abre a nova analise com o ativo; nunca dispara analise.
 */
function MonitorPanel({ event, onAnalyze }: { event: AgendaEvent; onAnalyze: (asset?: string) => void }) {
  const { t, language } = useLanguage();
  const m = t.agenda.monitor;
  const [now, setNow] = useState(() => Date.now());
  const phase = monitorPhase(event, now);
  const live = phase === 'live';
  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [live]);
  if (phase === 'idle' || (phase === 'done' && event.monitor.length === 0)) return null;
  const at = Date.parse(event.eventAt);
  const countdown = now < at ? fill(m.startsIn, { time: clock(at - now) }) : fill(m.endsIn, { time: clock(at + MONITOR_END_MS - now) });
  const level = (v: number | null) => (v === null ? '' : formatNumber(v, language, { maximumFractionDigits: Math.abs(v) >= 100 ? 2 : 5 }));

  return (
    <div data-testid="agenda-monitor" className="flex flex-col gap-2.5 border-t border-[var(--border-subtle)] px-4 pb-4 pt-3">
      {live ? (
        <p key="live" className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
          <span data-testid="agenda-monitoring" className="inline-flex items-center gap-1.5 rounded-full bg-[var(--fill-2)] px-2 py-0.5 font-semibold text-[var(--text-primary)]">
            <span aria-hidden="true" className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--signal-sell)] opacity-60" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--signal-sell)]" />
            </span>
            {m.monitoring}
          </span>
          <span data-testid="agenda-monitor-countdown" className="text-[var(--text-secondary)]">{countdown}</span>
        </p>
      ) : null}
      <ul className="flex flex-col gap-2">
        {event.monitorSymbols.map((symbol) => {
          const item = event.monitor.find((i) => i.symbol === symbol);
          const status = shownStatus(item, phase === 'done');
          const side = status.endsWith('_buy') ? 'buy' : status.endsWith('_sell') ? 'sell' : null;
          const confirmed = status.startsWith('confirmed');
          // Lado gravado (leaning); linha antiga sem a coluna cai no lado do status.
          const leaned = item?.leaning ?? (item?.status === 'leaning_buy' ? 'buy' : item?.status === 'leaning_sell' ? 'sell' : null);
          const label = side
            ? (confirmed ? m.confirmed : m.leaning)
            : status === 'no_direction' ? m.noDirection : status === 'invalidated' ? m.invalidated : status === 'expired' ? m.expired : m.waiting;
          const result = confirmed ? item?.result1h ?? null : null;
          // O +1h so e gravado junto com o +4h: a hora prometida e a do servidor (result1hAt).
          const releaseAt = item?.result1hAt ? Date.parse(item.result1hAt) : null;
          const points = result
            ? `${result.points > 0 ? '+' : ''}${formatNumber(result.points, language, { maximumFractionDigits: Math.abs(result.points) >= 100 ? 0 : 2 })}`
            : '';
          const detail = confirmed
            ? (result
              ? { key: result.favorable ? 'favor' : 'against', text: fill(result.favorable ? m.result1hFavor : m.result1hAgainst, { points }), tone: result.favorable ? 'text-[var(--signal-buy)]' : 'text-[var(--signal-sell)]' }
              : releaseAt !== null && releaseAt > now
                ? { key: 'pending', text: fill(m.result1hAt, { time: formatEventTime(releaseAt, language) }), tone: 'text-[var(--text-secondary)]' }
                : { key: 'late', text: m.result1hLate, tone: 'text-[var(--text-secondary)]' })
            : status === 'expired'
              ? { key: 'expired', text: leaned ? (leaned === 'buy' ? m.notConfirmedBuy : m.notConfirmedSell) : m.noFirstBar, tone: 'text-[var(--text-secondary)]' }
              : status === 'invalidated' && leaned
                ? { key: 'flipped', text: leaned === 'buy' ? m.flippedBuy : m.flippedSell, tone: 'text-[var(--text-secondary)]' }
                : null;
          const levelText = side && item?.level != null
            ? fill(side === 'buy' ? (confirmed ? m.confirmedAbove : m.confirmAbove) : (confirmed ? m.confirmedBelow : m.confirmBelow), { level: level(item.level) })
            : null;
          return (
            <li key={symbol} data-testid="agenda-monitor-item" data-status={status} className="flex items-center gap-2.5 rounded-[12px] bg-[var(--fill-1)] px-3 py-2">
              <AssetMark symbol={symbol} size={18} />
              <div className="min-w-0 flex-1">
                <p data-testid="agenda-monitor-line" className="flex items-start gap-2 text-[13px]">
                  <span className="shrink-0 whitespace-nowrap font-semibold text-[var(--text-primary)]">{displayAsset(symbol)}</span>
                  {side ? (
                    <span key={side} data-testid="agenda-monitor-side" className={`shrink-0 rounded-[7px] border px-1.5 py-px text-[11px] font-bold tracking-[0.02em] ${MONITOR_TONE[side]}`}>{side === 'buy' ? 'BUY' : 'SELL'}</span>
                  ) : null}
                  <span key={status} data-testid="agenda-monitor-state" className="min-w-0 pt-px text-xs font-semibold text-[var(--text-secondary)]">
                    <span key="label">{label}</span>
                    {detail ? (
                      <span key={detail.key} data-testid="agenda-monitor-detail" data-tone={detail.key} className={`tabular-nums ${detail.tone}`}>{` · ${detail.text}`}</span>
                    ) : null}
                  </span>
                </p>
                {levelText ? <p key="level" className="mt-0.5 text-xs tabular-nums text-[var(--text-secondary)]">{levelText}</p> : null}
              </div>
              <button
                type="button"
                data-testid="agenda-monitor-analyze"
                aria-label={`${m.analyze} ${displayAsset(symbol)}`}
                title={m.analyze}
                onClick={() => onAnalyze(symbol)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-2)] hover:text-[var(--text-primary)]"
              >
                <LineChart className="h-4 w-4" aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      <p className="text-[11px] leading-relaxed text-[var(--text-faint)]">{m.note}</p>
    </div>
  );
}

/**
 * Faixa do inicio: o proximo evento High dos ativos da pessoa nas proximas 24h,
 * com link para a Agenda. Sem evento (ou fonte degradada, ou sem ativos): nada.
 */
export function AgendaStrip({ base }: { base: string }) {
  const { t, language } = useLanguage();
  const g = t.agenda;
  const locale = DATE_LOCALES[language] ?? 'en-US';
  const { data } = useAgendaWeek(true);
  const now = Date.now();
  const next = nextStrongEvent(data, now);
  if (!next) return null;
  const { event, assets } = next;
  const minutes = minutesFromNow(event, now);
  const day = localDayKey(event.eventAt) === localDayKey(now) ? g.today : g.tomorrow;
  const time = formatEventTime(event.eventAt, locale);
  const when = `${day.toLocaleLowerCase(locale)} ${time} (${fill(g.inTime, { time: formatCountdown(minutes, g) })})`;
  return (
    <Link
      to={`${base}/agenda?from=home`}
      data-testid="agenda-strip"
      className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3 text-[13px] transition-colors hover:bg-[var(--fill-1)]"
    >
      <CalendarClock className="h-4 w-4 shrink-0 text-[var(--text-primary)]" aria-hidden="true" />
      <span className="min-w-0 flex-1 text-[var(--text-primary)]">
        <span key={event.id}>{fill(g.nextStrong, { title: `${event.currency} ${event.title}`, when })}</span>
        <span className="text-[var(--text-secondary)]">{` · ${assets.slice(0, 3).map(displayAsset).join(', ')}`}</span>
      </span>
      <span className="font-semibold text-[var(--text-primary)] underline underline-offset-2">{g.open}</span>
    </Link>
  );
}
