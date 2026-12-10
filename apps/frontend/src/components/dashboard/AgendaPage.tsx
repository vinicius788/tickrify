import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowDownRight, ArrowUpRight, CalendarClock, ShieldAlert } from 'lucide-react';
import { formatNumber } from '@/lib/i18n';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { track } from '@/lib/analytics';
import { displayAsset } from '@/lib/api';
import { eventTouches, formatCountdown, localDayKey, minutesFromNow, nextStrongEvent, useAgendaWeek, type AgendaEvent, type AgendaWeek } from '@/lib/agenda';
import EmptyState, { ErrorState, LoadingState } from './EmptyState';
import AssetMark from './AssetMark';

const DATE_LOCALES: Record<string, string> = {
  pt: 'pt-BR', en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ja: 'ja-JP',
};
const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ''));

/** Ativos visiveis por cartao antes do "Show all". */
const ASSETS_SHOWN = 4;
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
const AgendaPage = ({ eyebrow, onStartAnalysis }: { eyebrow?: ReactNode; onStartAnalysis: () => void }) => {
  const { t, language } = useLanguage();
  const g = t.agenda;
  const locale = DATE_LOCALES[language] ?? 'en-US';
  const [params] = useSearchParams();
  const query = useAgendaWeek(true);
  const week = query.data;
  const hasAssets = (week?.myAssets.length ?? 0) > 0;
  const [mineChoice, setMineChoice] = useState<boolean | null>(null);
  const onlyMine = hasAssets && (mineChoice ?? true);
  const [impact, setImpact] = useState<Impact>('high');
  const [showEarlier, setShowEarlier] = useState(false);
  const [now, setNow] = useState(() => Date.now());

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
    if (key === today) return g.today;
    if (key === tomorrow) return g.tomorrow;
    const [y, m, d] = key.split('-').map(Number);
    return new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'short' }).format(new Date(y, m - 1, d));
  };
  const earlierCount = earlier.reduce((n, [, list]) => n + list.length, 0);
  const renderDays = (days: Array<[string, AgendaEvent[]]>) =>
    days.map(([key, list]) => (
      <section key={key} aria-label={dayLabel(key)} data-testid={`agenda-day-${key}`} className="flex flex-col gap-2">
        <h2 className="tk-eyebrow px-1 text-[13px] font-semibold text-[var(--text-secondary)]">{dayLabel(key)}</h2>
        <ul className="flex flex-col gap-2.5">
          {list.map((e) => <EventCard key={e.id} event={e} week={week as AgendaWeek} onlyMine={onlyMine} now={now} locale={locale} />)}
        </ul>
      </section>
    ));

  return (
    <div className="flex w-full max-w-[880px] flex-col gap-3" data-testid="agenda-page">
      <div>
        {eyebrow}
        <h1 className="mt-0.5 text-[26px] font-bold tracking-[-0.045em] text-[var(--text-primary)] md:text-[30px]">{g.title}</h1>
        <p className="mt-1.5 max-w-2xl text-[13px] text-[var(--text-secondary)]">{g.subtitle}</p>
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
                onCta={onlyMine ? () => changeMine(false) : onStartAnalysis}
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

function EventCard({ event, week, onlyMine, now, locale }: { event: AgendaEvent; week: AgendaWeek; onlyMine: boolean; now: number; locale: string }) {
  const { t, language } = useLanguage();
  const g = t.agenda;
  const [open, setOpen] = useState(false);
  const [allAssets, setAllAssets] = useState(false);
  const minutes = minutesFromNow(event, now);
  const past = minutes < 0;
  const mine = week.myAssets.filter((s) => eventTouches(event, s, week.currencies));
  // Os ativos da pessoa primeiro; depois o resto do mapa do calendario, sem repetir.
  const assets = [...new Set([...mine, ...event.affectedSymbols])];
  const shown = allAssets ? assets : assets.slice(0, ASSETS_SHOWN);
  const time = event.allDay ? g.allDay : new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(new Date(event.eventAt));
  const countdown = minutes >= 0 && minutes < 24 * 60 ? (minutes === 0 ? g.now : fill(g.inTime, { time: formatCountdown(minutes, g) })) : null;
  const num = (v: number) => formatNumber(v, language, { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 2 });
  const signed = (v: number) => `${v > 0 ? '+' : ''}${num(v)}`;
  const sideLine = (side: 'above' | 'below') => {
    const s = event.scenarios![side];
    const head = fill(side === 'above' ? (s.currency === 'strengthen' ? g.aboveStrong : g.aboveWeak) : (s.currency === 'strengthen' ? g.belowStrong : g.belowWeak), { currency: event.currency });
    const order = (list: string[]) => [...list].sort((a, b) => Number(mine.includes(b)) - Number(mine.includes(a))).slice(0, 3).map(displayAsset).join(', ');
    const up = s.assets.filter((a) => a.tendency === 'up').map((a) => a.symbol);
    const down = s.assets.filter((a) => a.tendency === 'down').map((a) => a.symbol);
    return { head, up: up.length ? fill(g.rise, { list: order(up) }) : null, down: down.length ? fill(g.fall, { list: order(down) }) : null };
  };
  const toggle = () => {
    if (!open) track('agenda_event_expanded', { currency: event.currency, impact: event.impact, family: event.family?.id ?? null });
    setOpen((v) => !v);
  };

  return (
    <li data-testid="agenda-event" data-impact={event.impact} className={`${card} flex flex-col gap-3 p-4 ${past ? 'opacity-90' : ''}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] tabular-nums text-[var(--text-secondary)]">
            <span className="font-semibold text-[var(--text-primary)]">{time}</span>
            {countdown ? (
              <span key="countdown" data-testid="agenda-countdown" className="rounded-full bg-[var(--fill-2)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-primary)]">{countdown}</span>
            ) : null}
          </p>
          <p className="mt-1 text-[17px] font-bold leading-snug tracking-[-0.03em] text-[var(--text-primary)]">{event.title}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className="rounded-[7px] bg-[var(--inverse-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--inverse-fg)]">{event.currency}</span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] font-semibold text-[var(--text-secondary)]">
            <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${event.impact === 'High' ? 'bg-[var(--signal-sell)]' : 'bg-[var(--signal-hold)]'}`} />
            <span key={event.impact}>{event.impact === 'High' ? g.high : g.medium}</span>
          </span>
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
          <button key="more" type="button" onClick={() => setAllAssets((v) => !v)} className="text-xs font-semibold text-[var(--text-secondary)] underline-offset-2 hover:text-[var(--text-primary)] hover:underline">
            <span key={allAssets ? 'less' : 'all'}>{allAssets ? g.showLess : fill(g.showAll, { n: assets.length })}</span>
          </button>
        ) : null}
      </div>

      {!past && event.history.length > 0 ? (
        <ul key="history" data-testid="agenda-history" className="flex flex-col gap-1 text-xs tabular-nums text-[var(--text-secondary)]">
          {event.history.map((h) => (
            <li key={h.symbol}>{fill(g.history, { n: h.n, symbol: displayAsset(h.symbol), avg: num(h.avgAbs1h), max: num(h.maxAbs1h) })}</li>
          ))}
        </ul>
      ) : null}

      {past && event.reaction ? (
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
      ) : null}

      {!past ? (
        <div key="details" className="flex flex-col gap-2.5">
          <button
            type="button"
            aria-expanded={open}
            data-testid="agenda-expand"
            onClick={toggle}
            className="self-start text-xs font-semibold text-[var(--text-primary)] underline underline-offset-2 hover:opacity-80"
          >
            <span key={open ? 'hide' : 'show'}>{open ? g.hideDetails : g.details}</span>
          </button>
          {open ? (
            <div key="open" data-testid="agenda-scenarios" className="flex flex-col gap-2.5">
              {event.scenarios ? (
                <div key="scenarios" className="flex flex-col gap-2">
                  {(['above', 'below'] as const).map((side) => {
                    const line = sideLine(side);
                    return (
                      <div key={side} className="rounded-[12px] border border-[var(--border-subtle)] px-3 py-2.5 text-xs">
                        <p className="font-semibold text-[var(--text-primary)]">{line.head}</p>
                        {line.down ? <p key="down" className="mt-1 flex items-center gap-1.5 text-[var(--text-secondary)]"><ArrowDownRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{line.down}</p> : null}
                        {line.up ? <p key="up" className="mt-0.5 flex items-center gap-1.5 text-[var(--text-secondary)]"><ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{line.up}</p> : null}
                      </div>
                    );
                  })}
                  <p className="px-1 text-xs text-[var(--text-secondary)]">{g.inline}</p>
                </div>
              ) : (
                <p key="no-scenario" className="px-1 text-xs text-[var(--text-secondary)]">{event.family?.kind === 'speech' ? g.speech : g.noScenario}</p>
              )}
              <p className="flex gap-2 rounded-[12px] bg-[var(--fill-1)] px-3 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-primary)]" aria-hidden="true" />
                <span>{g.risk}</span>
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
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
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(new Date(event.eventAt));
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
