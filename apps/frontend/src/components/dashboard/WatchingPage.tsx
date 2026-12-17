import { useMemo, useState, type ReactNode } from 'react';
import { useAuth } from '@clerk/clerk-react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CalendarClock, Eye, ImageOff, X } from 'lucide-react';
import { formatNumber } from '@/lib/i18n';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { useToast } from '@/hooks/use-toast';
import { track } from '@/lib/analytics';
import { buildApiUrl, displayAsset } from '@/lib/api';
import { useAnalyses } from '@/hooks/useAnalyses';
import { usePush } from '@/lib/push';
import EmptyState, { ErrorState, LoadingState } from './EmptyState';
import { formatAssetDistance, formatAssetPrice } from '@/lib/trading-ui';
import { PriceTemplate } from './CopyPrice';
import {
  alertDistancePct,
  checkFrequencyText,
  formatUtcMoment,
  formatUtcTime,
  isWatchOpen,
  useAlertActions,
  useDismissWatching,
  useExpiryClock,
  useSetupActions,
  useSetupAlerts,
  useWatching,
  watchNeedsReview,
  splitWatching,
  watchReachedLapsed,
  reachedUntil,
  watchPlanStatus,
  watchSummaryLabel,
  type WatchingItem,
  armCheckLabel,
} from '@/lib/setups';
import { NearNote, WatchPlanHeadline, WatchVerdict } from './PendingLevels';
import SetupsSection from './SetupsSection';
import AssetMark from '@/components/dashboard/AssetMark';
import { formatCountdown, minutesFromNow, strongEventBefore, useAgendaWeek, type AgendaWeek } from '@/lib/agenda';

// Aba Watching (10/11/2026). O WATCH e o inicio do trade, nao o trade: mora
// aqui, fora do My Trades e do Diario. Desfecho = o que o mercado fez, pela
// regra unica de `watchTone`; nunca P&L, acerto do usuario ou /accuracy.

const DATE_LOCALES: Record<string, string> = {
  pt: 'pt-BR', en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ja: 'ja-JP',
};

type Step = { key: string; label: string; to?: string; tone: 'done' | 'end' };

/** Watching, Price reached, Re-checked (link), e o fim: Entered (link) | Skipped | Invalidated | Expired. */
function Journey({ item, base }: { item: WatchingItem; base: string }) {
  const { t } = useLanguage();
  const j = t.watching.journey;
  const { journey } = item;
  const steps: Step[] = [{ key: 'watching', label: j.watching, tone: 'done' }];
  if (journey.priceReached) steps.push({ key: 'reached', label: j.reached, tone: 'done' });
  if (journey.recheck) steps.push({ key: 'rechecked', label: j.rechecked, to: `${base}/analysis/${encodeURIComponent(journey.recheck.analysisId)}`, tone: 'done' });
  if (journey.end === 'entered' && journey.entered) steps.push({ key: 'entered', label: j.entered, to: `${base}/trades`, tone: 'end' });
  else if (journey.end) steps.push({ key: journey.end, label: j[journey.end], tone: 'end' });
  // So "Watching": o selo ja diz isso.
  if (steps.length < 2) return null;
  return (
    <ol data-testid="watch-journey" aria-label={t.watching.journeyLabel} className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-[var(--text-secondary)]">
      {steps.map((step, i) => (
        <li key={step.key} data-step={step.key} className="flex items-center gap-1.5">
          {i > 0 ? <span key="sep" aria-hidden="true" className="text-[var(--text-muted)]">{'>'}</span> : null}
          {step.to ? (
            <Link key="link" to={step.to} className="text-[var(--text-primary)] underline underline-offset-2 hover:opacity-80">{step.label}</Link>
          ) : (
            <span key="text" className={step.tone === 'end' ? 'text-[var(--text-primary)]' : ''}>{step.label}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

type WatchTab = 'waiting' | 'reached' | 'closed';

/** Canais de alerta ligados na conta: Telegram, push (qualquer aparelho) e e-mail. So leitura. */
function useAlertChannels(t: ReturnType<typeof useLanguage>['t']) {
  const { getToken, isSignedIn } = useAuth();
  const telegram = useQuery({
    queryKey: ['telegram', 'status'],
    queryFn: async () => {
      const token = await getToken();
      if (!token) throw new Error('no token');
      const res = await fetch(buildApiUrl('/api/telegram/status'), { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(String(res.status));
      return (await res.json()) as { linked?: boolean };
    },
    enabled: isSignedIn === true,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const push = usePush();
  const alerts = useSetupAlerts(true);
  const known = telegram.isFetched && alerts.isFetched;
  const channels = [
    telegram.data?.linked ? 'Telegram' : null,
    push.devices > 0 ? t.watching.channelPush : null,
    alerts.data?.emailEnabled ? t.watching.channelEmail : null,
  ].filter((c): c is string => Boolean(c));
  return { known, channels };
}

function WatchRow({ item, now, base, imageUrl, agenda }: { item: WatchingItem; now: number; base: string; imageUrl: string | null; agenda: AgendaWeek | undefined }) {
  const { t, language } = useLanguage();
  const w = t.watching;
  const p = t.pending;
  const a = t.alerts;
  const locale = DATE_LOCALES[language] ?? 'en-US';
  const navigate = useNavigate();
  const { toast } = useToast();
  const { seen } = useAlertActions();
  const { follow } = useSetupActions();
  const dismiss = useDismissWatching();
  const [broken, setBroken] = useState(false);
  const { watch, alert } = item;
  const price = (v: number) => formatAssetPrice(v, item.symbol, locale);
  // Reached que venceu sem abrir (24h ou fim da validade) aparece como encerrado.
  const lapsed = watchReachedLapsed(item, now);
  const open = isWatchOpen(watch, now) && !lapsed;
  const review = watchNeedsReview(item, now);
  const baseStatus = watchPlanStatus(watch, now, review);
  const status = lapsed && (baseStatus === 'waiting' || baseStatus === 'active') ? 'checking' : baseStatus;
  const closed = status !== 'waiting' && status !== 'active';
  const label = watchSummaryLabel(watch);
  // Evento High do ativo antes do fim da validade do nivel (Agenda, so leitura).
  const strong = closed ? null : strongEventBefore(agenda, item.symbol, watch.expiresAt ? Date.parse(watch.expiresAt) : now + 24 * 3_600_000, now);

  const pct = closed ? null : alertDistancePct({ level: watch.level, lastPrice: item.lastPrice });
  const distance = pct === null
    ? null
    : w.distance
        .replace('{pct}', `${formatNumber(Math.abs(pct), language, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false })}%`)
        .replace('{price}', formatAssetDistance(Math.abs(watch.level - (item.lastPrice as number)), item.symbol, locale, t.analysis.result.watch));
  const alertLabel = alert?.status === 'triggered' ? w.alertTriggered : alert?.status === 'active' ? w.alertWatching : alert?.status === 'cancelled' ? w.alertCancelled : null;
  const validUntil = !closed && watch.expiresAt ? formatUtcMoment(watch.expiresAt, locale) : null;
  const checked = closed
    ? null
    : [alertLabel, item.checkedAt ? a.lastChecked.replace('{time}', formatUtcTime(item.checkedAt)) : null, checkFrequencyText(a, item)].filter(Boolean).join(' · ');
  const title = `${displayAsset(item.symbol)}${item.timeframe ? ` · ${item.timeframe}` : ''}`;

  const setupId = alert?.setupId ?? watch.setupId;
  const recheck = () => {
    track('watch_recheck_clicked', { analysisId: item.analysisId, reached: review, surface: 'watching' });
    if (alert && review) {
      track('setup_alert_opened', { source: 'dashboard', alertId: alert.id, setupId: alert.setupId });
      seen.mutate(alert.id);
      navigate(`${base}/new?setup=${encodeURIComponent(alert.setupId)}&alert=${encodeURIComponent(alert.id)}`);
      return;
    }
    if (setupId) {
      navigate(`${base}/new?setup=${encodeURIComponent(setupId)}`);
      return;
    }
    // Sem setup ainda: segue no mesmo clique, para a reanalise entrar na jornada.
    follow.mutate(item.analysisId, {
      onSuccess: (res) => navigate(`${base}/new?setup=${encodeURIComponent(res.setup.id)}`),
      onError: () => toast({ title: t.setups.followFailed, variant: 'destructive' }),
    });
  };

  return (
    <li data-testid="watching-item" data-state={closed ? 'closed' : review ? 'reached' : 'open'} className="flex flex-col gap-3 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
      <div className="min-w-0">
        <div className="flex items-start justify-between gap-2">
          <Link to={`${base}/analysis/${encodeURIComponent(item.analysisId)}`} className="flex min-w-0 items-center gap-2 text-[17px] font-bold tracking-[-0.03em] text-[var(--text-primary)] hover:underline">
            <AssetMark symbol={item.symbol} size={22} />
            <span>{displayAsset(item.symbol)}</span>
            {item.timeframe ? <span key="tf" className="text-sm font-medium text-[var(--text-faint)]">{` ${item.timeframe}`}</span> : null}
          </Link>
          {label === 'wait' ? null : closed ? (
            <WatchVerdict key="verdict" watch={watch} status={status} caption={false} alignEnd />
          ) : (
            <span key="pill" data-testid="watch-status" data-status={status} className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--fill-2)] px-2.5 py-1 text-xs font-semibold text-[var(--text-primary)]">
              <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${review ? 'bg-[var(--signal-buy)]' : 'bg-[var(--signal-hold)]'}`} />
              <span key={status}>{p.planStatus[status]}</span>
            </span>
          )}
        </div>
        {strong ? (
          <Link
            key="agenda"
            to={`${base}/agenda?from=watching`}
            data-testid="watch-agenda-badge"
            className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
          >
            <CalendarClock className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span key={strong.id}>{t.agenda.badge.replace('{title}', `${strong.currency} ${strong.title}`).replace('{time}', formatCountdown(minutesFromNow(strong, now), t.agenda))}</span>
          </Link>
        ) : null}
        <div className="mt-0.5">
          <WatchPlanHeadline label={label} zone={watch.zone ?? { low: watch.level, high: watch.level }} waiting={status === 'waiting'} price={price} className="text-[13px]" />
        </div>
      </div>

      {/* Miniatura do print da analise com o nivel em destaque (sem buscar velas). */}
      <Link
        to={`${base}/analysis/${encodeURIComponent(item.analysisId)}`}
        data-testid="watch-thumb"
        aria-label={title}
        className="relative block h-[104px] overflow-hidden rounded-[12px] bg-[var(--media-bg)] ring-1 ring-[var(--border-subtle)]"
      >
        {imageUrl && !broken ? (
          <img key="img" src={imageUrl} alt={title} loading="lazy" onError={() => setBroken(true)} className="h-full w-full object-cover" />
        ) : (
          <span key="none" className="flex h-full w-full flex-col items-center justify-center gap-1 text-[11px] text-[var(--text-secondary)]">
            <ImageOff className="h-4 w-4" />
            {t.trades.noChart}
          </span>
        )}
        <span className="absolute bottom-2 right-2 inline-flex items-center gap-1.5 rounded-[7px] bg-[var(--inverse-bg)] px-2 py-1 tabular-nums text-[11px] font-semibold text-[var(--inverse-fg)]">
          <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${watch.direction === 'long' ? 'bg-[var(--signal-buy)]' : 'bg-[var(--signal-sell)]'}`} />
          {price(watch.level)}
        </span>
      </Link>

      <div className="min-w-0">
        {distance || validUntil ? (
          <div key="dv" className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs tabular-nums text-[var(--text-secondary)]">
            {distance ? <span key="distance">{w.distanceLabel} <span className="font-semibold text-[var(--text-primary)]">{distance}</span></span> : null}
            {validUntil ? <span key="valid">{w.validLabel} <span className="text-[var(--text-primary)]">{validUntil}</span></span> : null}
          </div>
        ) : null}
        {!closed ? (
          <p key="inval" className="mt-1 text-[11px] tabular-nums text-[var(--text-secondary)]">
            <PriceTemplate template={p.invalidation} prices={{ price: { value: watch.invalidation, text: price(watch.invalidation) } }} />
          </p>
        ) : null}
        {checked ? <p key="checked" className="mt-0.5 text-[11px] tabular-nums text-[var(--text-faint)]">{checked}</p> : null}
        {alert?.armCheck ? <p key="arm" data-testid="alert-arm" className="mt-0.5 text-xs font-medium text-[var(--text-primary)]">{armCheckLabel(a, alert.armCheck, locale)}</p> : null}
        {review && open ? <p key="not-signal" className="mt-0.5 text-xs text-[var(--text-secondary)]">{a.notSignal}</p> : null}
        {open ? <NearNote key="near" near={item.alert?.near} /> : null}
        <Journey item={item} base={base} />
      </div>

      <div className="mt-auto flex items-center gap-1.5">
        {open || review ? (
          <button
            key="recheck"
            type="button"
            onClick={recheck}
            disabled={follow.isPending}
            className="inline-flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--inverse-bg)] px-3 text-[13px] font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <span className="truncate">{w.recheck}</span>
          </button>
        ) : null}
        {(open || review) && !item.journey.entered ? (
          <Link
            key="entered"
            data-testid="watch-entered"
            to={`${base}/analysis/${encodeURIComponent(item.analysisId)}#your-trade`}
            onClick={() => track('watch_entered_clicked', { surface: review ? 'reached' : 'open' })}
            className="inline-flex h-10 shrink-0 items-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] px-3 text-[13px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]"
          >
            {w.iEntered}
          </Link>
        ) : null}
        <button
          key="dismiss"
          type="button"
          data-testid="watch-dismiss"
          aria-label={w.dismissAria.replace('{asset}', displayAsset(item.symbol))}
          title={w.dismiss}
          disabled={dismiss.isPending}
          onClick={() => {
            track('watch_dismiss_clicked', { count: 1, surface: closed ? 'closed' : review ? 'reached' : 'open' });
            dismiss.mutate([item.analysisId], { onError: () => toast({ title: t.setups.actionFailed, variant: 'destructive' }) });
          }}
          className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-[var(--border-default)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-2)] hover:text-[var(--text-primary)] disabled:opacity-60 ${open || review ? '' : 'ml-auto'}`}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </li>
  );
}

/**
 * Abas do Watching.dc.html: Esperando, Chegou e Encerrados, cada uma com a contagem.
 * Abaixo, a linha "Alerts on" e os setups seguidos. O servidor responde 402 com
 * gratis esgotado; quem chama mostra o Paywall `watching`.
 */
const WatchingPage = ({ base, eyebrow, onStartAnalysis }: { base: string; eyebrow: ReactNode; onStartAnalysis: () => void }) => {
  const { t } = useLanguage();
  const w = t.watching;
  const { toast } = useToast();
  const dismiss = useDismissWatching();
  const query = useWatching(true);
  const items = query.data?.items ?? [];
  const current = Date.now();
  const nextExpiry = items.reduce((next, item) => Math.min(next, isWatchOpen(item.watch, current) ? Date.parse(item.watch.expiresAt as string) : Infinity, watchNeedsReview(item, current) && item.alert ? reachedUntil(item.alert, item.watch.expiresAt) : Infinity), Infinity);
  const now = useExpiryClock(nextExpiry);
  // Print de cada analise: a lista do painel (mesmo cache do Inicio e do My Trades). Nada de velas.
  const { analyses } = useAnalyses(40);
  // Agenda: moedas dos ativos do Vigiando, para o selo de evento forte.
  const agenda = useAgendaWeek(items.length > 0, items.map((item) => item.symbol ?? '').filter(Boolean)).data;
  const images = useMemo(() => new Map(analyses.map((x) => [x.id, typeof x.imageUrl === 'string' && x.imageUrl.trim() ? x.imageUrl : null])), [analyses]);
  const { known, channels } = useAlertChannels(t);

  const { reached, open, closed } = splitWatching(items, now);
  // O setup que ja aparece num WATCH acima nao repete na lista de setups.
  const shown = new Set(items.flatMap((item) => [item.alert?.setupId, item.watch.setupId].filter((id): id is string => Boolean(id))));

  // ?tab=reached vem do card "Price reached" do inicio.
  const [searchParams] = useSearchParams();
  const asked = searchParams.get('tab');
  const [picked, setPicked] = useState<WatchTab | null>(asked === 'waiting' || asked === 'reached' || asked === 'closed' ? asked : null);
  // Sem escolha: o que pede acao primeiro (Chegou), senao Esperando.
  const tab: WatchTab = picked ?? (reached.length > 0 ? 'reached' : open.length > 0 || closed.length === 0 ? 'waiting' : 'closed');
  const tabs: Array<{ id: WatchTab; label: string; items: WatchingItem[] }> = [
    { id: 'waiting', label: w.tabWaiting, items: open },
    { id: 'reached', label: w.tabReached, items: reached },
    { id: 'closed', label: w.closedTitle, items: closed },
  ];
  const visible = tabs.find((x) => x.id === tab)?.items ?? [];
  const groupId = tab === 'waiting' ? 'open' : tab;
  const clear = () => {
    track('watch_dismiss_clicked', { count: visible.length, surface: groupId });
    dismiss.mutate(visible.map((item) => item.analysisId), { onError: () => toast({ title: t.setups.actionFailed, variant: 'destructive' }) });
  };

  return (
    <div className="flex flex-col gap-3">
      <div>
        {eyebrow}
        <h1 className="mt-0.5 text-[26px] font-bold tracking-[-0.045em] text-[var(--text-primary)] md:text-[30px]">{w.title}</h1>
        <p className="mt-1.5 max-w-2xl text-[13px] text-[var(--text-secondary)]">{w.subtitle}</p>
      </div>
      {query.isLoading ? (
        <div key="loading" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)]">
          <LoadingState label={t.common.loading} />
        </div>
      ) : query.isError && items.length === 0 ? (
        <div key="failed" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)]">
          <ErrorState title={t.common.loadFailedTitle} description={t.common.loadFailedBody} retryLabel={t.common.retry} onRetry={() => void query.refetch()} />
        </div>
      ) : items.length === 0 ? (
        <div key="empty" data-testid="watching-empty">
          <EmptyState icon={Eye} title={w.title} description={w.empty} ctaLabel={t.nav.newAnalysis} onCta={onStartAnalysis} />
        </div>
      ) : (
        <div key="list" className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="tablist" aria-label={w.title} className="flex max-w-full gap-0.5 overflow-x-auto rounded-xl bg-[var(--fill-2)] p-[3px]">
              {tabs.map((x) => {
                const on = tab === x.id;
                return (
                  <button
                    key={x.id}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    data-testid={`watching-tab-${x.id}`}
                    onClick={() => setPicked(x.id)}
                    className={`shrink-0 whitespace-nowrap rounded-[10px] px-3.5 py-2 text-[13px] font-semibold transition-colors ${on ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
                  >
                    {x.label}
                    {x.items.length > 0 ? <span key="n" className="ml-1.5 tabular-nums text-[var(--text-faint)]">{x.items.length}</span> : null}
                  </button>
                );
              })}
            </div>
            {tab !== 'waiting' && visible.length > 1 ? (
              <button
                key="clear"
                type="button"
                data-testid={`watching-${groupId}-clear`}
                onClick={clear}
                disabled={dismiss.isPending}
                className="text-xs text-[var(--text-secondary)] underline-offset-2 transition-colors hover:text-[var(--text-primary)] hover:underline disabled:opacity-60"
              >
                {w.dismissAll}
              </button>
            ) : null}
          </div>
          <section data-testid={`watching-${groupId}`} aria-label={tabs.find((x) => x.id === tab)?.label}>
            {tab === 'closed' ? <p key="note" className="mb-2 text-xs text-[var(--text-secondary)]">{w.note}</p> : null}
            {visible.length === 0 ? (
              <p key="none" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-8 text-center text-sm text-[var(--text-secondary)]">{w.empty}</p>
            ) : (
              <ul key="grid" className="grid items-stretch gap-2.5 md:grid-cols-2 xl:grid-cols-3">
                {visible.map((item) => <WatchRow key={item.analysisId} item={item} now={now} base={base} imageUrl={images.get(item.analysisId) ?? null} agenda={agenda} />)}
              </ul>
            )}
          </section>
          {known ? (
            <div key="alerts" data-testid="watching-alerts-on" className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3 text-[13px]">
              <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${channels.length > 0 ? 'bg-[var(--signal-buy)]' : 'bg-[var(--text-faint)]'}`} />
              <span className="font-semibold text-[var(--text-primary)]">{w.alertsOn}</span>
              <span key={channels.join('-') || 'screen'} className="min-w-0 flex-1 text-[var(--text-secondary)]">{channels.length > 0 ? channels.join(' · ') : w.alertsScreen}</span>
              <Link to={`${base}/settings`} className="font-semibold text-[var(--text-primary)] underline underline-offset-2 hover:opacity-80">{w.manage}</Link>
            </div>
          ) : null}
        </div>
      )}
      <SetupsSection base={base} part="list" hiddenSetupIds={shown} />
    </div>
  );
};

export default WatchingPage;

/** "N setups being watched": a linha discreta no My Trades e no Diario. */
export function WatchingLink() {
  const { t } = useLanguage();
  const items = useWatching(true).data?.items ?? [];
  const { reached, open } = splitWatching(items);
  const n = reached.length + open.length;
  if (n === 0) return null;
  return (
    <Link
      to="/dashboard/watching"
      data-testid="watching-link"
      className="inline-flex items-center gap-2 whitespace-nowrap rounded-full border border-dashed border-[var(--border-default)] px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
    >
      <span aria-hidden="true" className="h-[7px] w-[7px] shrink-0 rounded-full bg-[var(--signal-hold)]" />
      <span>{n === 1 ? t.watching.lineOne : t.watching.line.replace('{n}', String(n))}</span>
    </Link>
  );
}
