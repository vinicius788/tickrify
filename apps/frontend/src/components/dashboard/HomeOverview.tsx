import { useMemo, useState, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { formatNumber, type Language } from '@/lib/i18n';
import type { AIAnalysisResponse } from '@/lib/api';
import { computeOutcomeStats, plannedRr, weekStartFor } from '@/lib/journal';
import { isTradeCall, resolveVerdict, type Verdict } from '@/lib/verdict';
import { entrySide, resolveSignalState, signalStateLabel, type SignalStateCanonical } from '@/lib/trading-ui';
import { formatSetupRelative, watchPlanStatus, watchSummaryLabel, WATCH_LABEL_COLOR } from '@/lib/setups';
import AssetMark from '@/components/dashboard/AssetMark';

/**
 * Inicio do painel no visual novo (07/12/2026): numeros, curva de R, semana e
 * recentes. Tudo sai das analises ja carregadas no painel (as 40 mais novas) e
 * das marcacoes de resultado do servidor. Sem dado, o cartao fica no lugar com o
 * estado vazio (09/12); taxa de acerto so com 5 operacoes fechadas, sempre com o n.
 */
const DATE_LOCALES: Record<string, string> = {
  pt: 'pt-BR', en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ja: 'ja-JP',
};
const MIN_CLOSED = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

type Step = { at: number; r: number };

function stateOf(a: AIAnalysisResponse): SignalStateCanonical {
  const raw = a as unknown as Record<string, unknown>;
  return resolveSignalState(raw.signalState, a.recommendation, raw.entryType, raw.alternativeScenario);
}

/** Cor do ponto de estado, a mesma do resultado: entrar verde/vermelho pela direcao, Watch ambar, No trade cinza. */
export function stateDot(state: SignalStateCanonical, side: 'buy' | 'sell' | null): string {
  if (state === 'ENTER_NOW' || state === 'ARMED') return side === 'sell' ? 'var(--signal-sell)' : 'var(--signal-buy)';
  if (state === 'WATCH') return 'var(--signal-hold)';
  return 'var(--text-ghost)';
}

export function useHomeStats(analyses: AIAnalysisResponse[], verdicts: Record<string, Verdict>) {
  return useMemo(() => {
    const completed = analyses.filter((a) => a.status === 'completed');
    const trades = completed.filter((a) => isTradeCall(a.recommendation, (a as unknown as Record<string, unknown>).signalState));
    const verdictOf = (a: AIAnalysisResponse) => resolveVerdict(a, verdicts);
    const outcomes = computeOutcomeStats(trades, verdictOf, plannedRr);
    const steps: Step[] = [];
    for (const a of trades) {
      const v = verdictOf(a);
      const at = new Date(a.createdAt).getTime();
      if (Number.isNaN(at)) continue;
      if (v === 'SL') steps.push({ at, r: -1 });
      else if (v === 'TP1' || v === 'TP2') {
        const r = plannedRr(a, v);
        if (r !== null) steps.push({ at, r });
      }
    }
    steps.sort((x, y) => x.at - y.at);
    const rrValues = trades.map((a) => plannedRr(a, 'TP1')).filter((n): n is number => n !== null);
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const inMonth = completed.filter((a) => new Date(a.createdAt).getTime() >= monthStart);
    const oldest = analyses.length ? Math.min(...analyses.map((a) => new Date(a.createdAt).getTime()).filter((n) => !Number.isNaN(n))) : null;
    // A lista vem cortada em 40: se a mais antiga ainda e deste mes, pode haver mais.
    const monthCapped = analyses.length >= 40 && oldest !== null && oldest >= monthStart;
    const mix = { enter: 0, watch: 0, none: 0 };
    for (const a of inMonth) {
      const s = stateOf(a);
      if (s === 'ENTER_NOW' || s === 'ARMED') mix.enter += 1;
      else if (s === 'WATCH') mix.watch += 1;
      else mix.none += 1;
    }
    return {
      closed: outcomes.targetFirst + outcomes.stopFirst,
      winRate: outcomes.winRate,
      breakeven: outcomes.breakeven,
      totalR: steps.reduce((sum, s) => sum + s.r, 0),
      steps,
      avgRr: rrValues.length ? rrValues.reduce((s, n) => s + n, 0) / rrValues.length : null,
      month: { count: inMonth.length, capped: monthCapped, mix },
      recent: completed.slice(0, 4),
    };
  }, [analyses, verdicts]);
}

type HomeStats = ReturnType<typeof useHomeStats>;

const card = 'rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)]';
const signedR = (n: number, language: Language) =>
  `${n > 0 ? '+' : n < 0 ? '−' : ''}${formatNumber(Math.abs(n), language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })}R`;

export function HomeKpis({ stats }: { stats: HomeStats }) {
  const { t, language } = useLanguage();
  const n = t.nav;
  const showRate = stats.closed >= MIN_CLOSED && stats.winRate !== null;
  const needClosed = n.kpiNeedClosed.replace('{min}', String(MIN_CLOSED)).replace('{n}', String(stats.closed));
  // Os 4 numeros ficam sempre (AppStates.dc.html): sem amostra, "–" e uma linha do que falta, no mesmo tamanho.
  const value = 'mt-1 text-[28px] font-bold leading-none tracking-[-0.05em] tabular-nums';
  const empty = (key: string, label: string, line: string, dark = false) => (
    <div key={key} className={dark ? 'rounded-[18px] bg-[var(--panel-bg)] px-4 py-3.5 text-[var(--panel-fg)] shadow-[inset_0_0_0_1px_var(--panel-ring)]' : `${card} px-4 py-3.5`}>
      <div className={`text-xs ${dark ? 'text-[var(--panel-muted)]' : 'text-[var(--text-faint)]'}`}>{label}</div>
      <div className={`${value} ${dark ? '' : 'text-[var(--text-ghost)]'}`}>–</div>
      <div className={`mt-2 h-1 rounded-full ${dark ? 'bg-[rgba(255,255,255,0.15)]' : 'bg-[var(--fill-2)]'}`} />
      <div className={`mt-1.5 text-[11px] ${dark ? 'text-[var(--panel-muted)]' : 'text-[var(--text-ghost)]'}`}>{line}</div>
    </div>
  );
  const cards: ReactElement[] = [];
  if (showRate) {
    const pct = Math.round((stats.winRate ?? 0) * 100);
    const be = stats.breakeven !== null ? Math.round(stats.breakeven * 100) : null;
    cards.push(
      <div key="rate" className="rounded-[18px] bg-[var(--panel-bg)] px-4 py-3.5 text-[var(--panel-fg)] shadow-[inset_0_0_0_1px_var(--panel-ring)]">
        <div className="text-xs text-[var(--panel-muted)]">{n.hitRate}</div>
        <div className={value}>{`${pct}%`}</div>
        <div className="relative mt-2 h-1 rounded-full bg-[rgba(255,255,255,0.15)]">
          <div className="h-full rounded-full bg-[var(--panel-fg)]" style={{ width: `${pct}%` }} />
          {be !== null ? <span className="absolute -top-[3px] h-2.5 w-0.5 bg-[var(--panel-muted)]" style={{ left: `${be}%` }} /> : null}
        </div>
        <div className="mt-1.5 text-[11px] text-[var(--panel-muted)]">
          {be !== null
            ? n.breakevenClosed.replace('{be}', String(be)).replace('{n}', String(stats.closed))
            : `${stats.closed} ${t.verdict.statsSample}`}
        </div>
      </div>,
    );
    cards.push(
      <div key="r" className={`${card} px-4 py-3.5`}>
        <div className="text-xs text-[var(--text-faint)]">{n.totalR}</div>
        <div className={`${value} ${stats.totalR >= 0 ? 'text-[var(--signal-buy)]' : 'text-[var(--signal-sell)]'}`}>
          {signedR(stats.totalR, language)}
        </div>
        <div className="mt-[18px] text-[11px] text-[var(--text-ghost)]">{n.totalRSub}</div>
      </div>,
    );
  } else {
    cards.push(empty('rate', n.hitRate, needClosed, true));
    cards.push(empty('r', n.totalR, stats.closed === 0 ? n.kpiNeedMarked : needClosed));
  }
  if (stats.avgRr !== null) {
    cards.push(
      <div key="rr" className={`${card} px-4 py-3.5`}>
        <div className="text-xs text-[var(--text-faint)]">{n.avgRrTp1}</div>
        <div className={value}>
          {formatNumber(stats.avgRr, language, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false })}
        </div>
      </div>,
    );
  } else {
    cards.push(empty('rr', n.avgRrTp1, n.kpiNeedPlan));
  }
  if (stats.month.count > 0) {
    const { enter, watch, none } = stats.month.mix;
    const states = t.analysis.states;
    cards.push(
      <div key="month" className={`${card} px-4 py-3.5`}>
        <div className="text-xs text-[var(--text-faint)]">{n.thisMonth}</div>
        <div className={value}>{`${stats.month.count}${stats.month.capped ? '+' : ''}`}</div>
        <div className="mt-2 flex h-1 gap-0.5 overflow-hidden rounded-full">
          {enter ? <span className="bg-[var(--text-primary)]" style={{ flex: enter }} /> : null}
          {watch ? <span className="bg-[var(--text-ghost)]" style={{ flex: watch }} /> : null}
          {none ? <span className="bg-[var(--fill-strong)]" style={{ flex: none }} /> : null}
        </div>
        <div className="mt-1.5 truncate text-[11px] text-[var(--text-ghost)]">
          {[`${enter} ${states.ENTER_NOW}`, `${watch} ${states.WATCH}`, `${none} ${states.NO_TRADE}`].join(' · ')}
        </div>
      </div>,
    );
  } else {
    cards.push(empty('month', n.thisMonth, n.kpiNeedMonth));
  }
  return <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">{cards}</div>;
}

export function HomePerformance({ stats }: { stats: HomeStats }) {
  const { t, language } = useLanguage();
  const [range, setRange] = useState<0 | 1 | 2>(2);
  const steps = useMemo(() => {
    const from = range === 2 ? -Infinity : Date.now() - (range === 0 ? 7 : 30) * DAY_MS;
    return stats.steps.filter((s) => s.at >= from);
  }, [stats.steps, range]);
  const values = [0];
  for (const s of steps) values.push(values[values.length - 1] + s.r);
  const max = Math.max(...values);
  const min = Math.min(0, ...values);
  const pts = values.map((v, k) => [Math.round((k * 640) / Math.max(1, values.length - 1)), Math.round(160 - ((v - min) / (max - min || 1)) * 145)]);
  const line = `M${pts.map((p) => `${p[0]} ${p[1]}`).join(' L')}`;
  const total = values[values.length - 1];
  const labels = ['7d', '30d', t.nav.rangeAll];
  const hasCurve = stats.steps.length >= 2;
  return (
    <div className={`${card} px-[18px] py-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <div className="text-sm font-semibold">{t.nav.performance}</div>
          <div className="text-xs text-[var(--text-faint)]">{t.nav.performanceSub}</div>
        </div>
        {hasCurve ? (
        <div key="ranges" className="inline-flex rounded-[10px] bg-[var(--fill-2)] p-[3px]">
          {labels.map((label, k) => (
            <button
              key={label}
              type="button"
              onClick={() => setRange(k as 0 | 1 | 2)}
              aria-pressed={range === k}
              className={`rounded-lg px-[11px] py-[5px] text-xs font-semibold ${range === k ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-[0_1px_4px_var(--fill-5)]' : 'text-[var(--text-faint)]'}`}
            >
              {label}
            </button>
          ))}
        </div>
        ) : null}
      </div>
      {!hasCurve ? (
        <div key="empty" className="relative mt-2 flex h-[170px] items-center justify-center">
          <svg viewBox="0 0 640 170" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden="true">
            <g stroke="var(--border-subtle)"><path d="M0 42H640M0 85H640M0 127H640" /></g>
          </svg>
          <p className="relative max-w-[280px] text-center text-xs text-[var(--text-faint)]">{t.nav.perfEmpty}</p>
        </div>
      ) : (
      <div key="curve" className="relative mt-2">
        <svg viewBox="0 0 640 170" preserveAspectRatio="none" className="block h-[170px] w-full text-[var(--text-primary)]" aria-hidden="true">
          <g stroke="var(--border-subtle)"><path d="M0 42H640M0 85H640M0 127H640" /></g>
          {values.length > 1 ? (
            <>
              <path d={`${line} L640 170 L0 170 Z`} fill="var(--fill-2)" />
              <path d={line} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            </>
          ) : null}
        </svg>
        <div className={`absolute right-1 top-0 text-[13px] font-semibold tabular-nums ${total >= 0 ? 'text-[var(--signal-buy)]' : 'text-[var(--signal-sell)]'}`}>
          {signedR(total, language)}
        </div>
      </div>
      )}
    </div>
  );
}

/** Semana corrente: R do dia nas operacoes marcadas. Sem operacao fechada na semana, barras vazias e uma linha. */
export function HomeWeek({ stats }: { stats: HomeStats }) {
  const { t, language } = useLanguage();
  const locale = DATE_LOCALES[language] ?? 'en-US';
  const days = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const start = new Date(today);
    start.setDate(today.getDate() - ((today.getDay() - weekStartFor(language) + 7) % 7));
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const from = d.getTime();
      const inDay = stats.steps.filter((s) => s.at >= from && s.at < from + DAY_MS);
      return { d, has: inDay.length > 0, r: inDay.reduce((sum, s) => sum + s.r, 0) };
    });
  }, [stats.steps, language]);
  const anyDay = days.some((d) => d.has);
  const peak = Math.max(1, ...days.map((d) => Math.abs(d.r)));
  const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short' });
  const range = `${days[0].d.toLocaleDateString(locale, { month: 'short', day: 'numeric' })} · ${days[6].d.toLocaleDateString(locale, { month: 'short', day: 'numeric' })}`;
  return (
    <div className={`${card} px-[18px] py-4`}>
      <div className="flex justify-between gap-2">
        <span className="text-sm font-semibold">{t.nav.thisWeek}</span>
        <span className="text-xs text-[var(--text-ghost)]">{range}</span>
      </div>
      <div className="mt-3 flex h-[110px] items-end gap-2">
        {days.map((day) => (
          <div key={day.d.toISOString()} className="flex h-full flex-1 flex-col items-center justify-end gap-[5px]">
            <span className={`text-[10px] font-semibold tabular-nums ${!day.has ? 'text-transparent' : day.r > 0 ? 'text-[var(--signal-buy)]' : day.r < 0 ? 'text-[var(--signal-sell)]' : 'text-[var(--text-ghost)]'}`}>
              {day.has ? formatNumber(day.r, language, { maximumFractionDigits: 1, signDisplay: 'exceptZero', useGrouping: false }) : '0'}
            </span>
            <span
              className={`w-full max-w-[22px] rounded-md ${!day.has ? 'bg-[var(--fill-3)]' : day.r >= 0 ? 'bg-[var(--text-primary)]' : 'bg-[var(--fill-strong)]'}`}
              style={{ height: day.has ? Math.max(6, Math.round((Math.abs(day.r) / peak) * 70)) : 4 }}
            />
            <span className="text-[10px] text-[var(--text-ghost)]">{fmt.format(day.d)}</span>
          </div>
        ))}
      </div>
      {!anyDay ? <p key="empty" className="mt-2 text-xs text-[var(--text-faint)]">{t.nav.weekEmpty}</p> : null}
    </div>
  );
}

export function HomeRecent({ stats, base, verdicts, seeAllTo }: { stats: HomeStats; base: string; verdicts: Record<string, Verdict>; seeAllTo: string }) {
  const { t, language } = useLanguage();
  const locale = DATE_LOCALES[language] ?? 'en-US';
  if (!stats.recent.length) return null;
  const outcomeLabel = (v: Verdict) =>
    v === 'TP1' ? t.trades.tp1Hit : v === 'TP2' ? t.trades.tp2Hit : v === 'SL' ? t.trades.slHit : v === 'NO_FILL' ? t.trades.noFill : null;
  return (
    <div className={`${card} p-1.5`}>
      <div className="flex justify-between px-3 py-2.5">
        <span className="text-sm font-semibold">{t.nav.recentAnalyses}</span>
        <Link to={seeAllTo} className="text-xs text-[var(--text-faint)] hover:text-[var(--text-primary)]">{t.verdict.seeAll}</Link>
      </div>
      {stats.recent.map((a) => {
        const raw = a as unknown as Record<string, unknown>;
        const state = stateOf(a);
        const side = entrySide(raw.watchPlan, a.recommendation);
        // WATCH: a direcao do plano e o que o rastreador gravou (17/12/2026).
        const watchLabel = state === 'WATCH' && a.watch ? watchSummaryLabel(a.watch) : null;
        const outcome = a.watch && watchLabel && watchLabel !== 'wait' ? t.pending.planStatus[watchPlanStatus(a.watch)] : outcomeLabel(resolveVerdict(a, verdicts));
        return (
          <Link
            key={a.id}
            to={`${base}/analysis/${a.id}`}
            className="tk-hov flex items-center gap-3 rounded-xl border-t border-[var(--border-subtle)] p-3 text-[var(--text-primary)]"
          >
            <AssetMark symbol={String(raw.symbol || '')} size={22} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">
                {String(raw.symbol || 'N/A')} <span className="font-medium text-[var(--text-ghost)]">{String(raw.timeframe || '')}</span>
              </span>
              {outcome ? <span key="outcome" className="mt-0.5 block text-xs text-[var(--text-faint)]">{outcome}</span> : null}
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--fill-2)] px-2.5 py-[5px] text-xs font-semibold">
              <span className="h-[7px] w-[7px] shrink-0 rounded-full" style={{ background: watchLabel ? WATCH_LABEL_COLOR[watchLabel] : stateDot(state, side) }} />
              <span key={watchLabel ?? state} data-testid={watchLabel ? 'recent-watch-label' : undefined}>{watchLabel ? t.pending.planLabel[watchLabel] : signalStateLabel(t.analysis, state, side)}</span>
            </span>
            <span className="hidden w-[70px] text-right text-xs text-[var(--text-ghost)] sm:block">{formatSetupRelative(a.createdAt, locale)}</span>
          </Link>
        );
      })}
    </div>
  );
}
