import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Eye, RefreshCw, X } from 'lucide-react';
import { formatNumber } from '@/lib/i18n';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { useToast } from '@/hooks/use-toast';
import { track } from '@/lib/analytics';
import { displayAsset } from '@/lib/api';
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
  useWatching,
  watchNeedsReview,
  watchTone,
  type WatchingItem,
  armCheckLabel,
} from '@/lib/setups';
import { NearNote, WatchVerdict } from './PendingLevels';
import SetupsSection from './SetupsSection';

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

function WatchRow({ item, now, base }: { item: WatchingItem; now: number; base: string }) {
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
  const { watch, alert } = item;
  const price = (v: number) => formatAssetPrice(v, item.symbol, locale);
  const open = isWatchOpen(watch, now);
  const tone = watchTone(watch, now);
  const closed = tone !== 'watching';
  const review = watchNeedsReview(item);

  const pct = closed ? null : alertDistancePct({ level: watch.level, lastPrice: item.lastPrice });
  const distance = pct === null
    ? null
    : w.distance
        .replace('{pct}', `${formatNumber(Math.abs(pct), language, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false })}%`)
        .replace('{price}', formatAssetDistance(Math.abs(watch.level - (item.lastPrice as number)), item.symbol, locale, t.analysis.result.watch));
  const levelTemplate = closed
    ? (watch.direction === 'long' ? p.buyLevel : p.sellLevel)
    : (watch.direction === 'long' ? p.watchBuy : p.watchSell);
  const alertLabel = alert?.status === 'triggered' ? w.alertTriggered : alert?.status === 'active' ? w.alertWatching : alert?.status === 'cancelled' ? w.alertCancelled : null;
  const validUntil = !closed && watch.expiresAt ? w.validUntil.replace('{time}', formatUtcMoment(watch.expiresAt, locale)) : null;
  const checked = closed
    ? null
    : [alertLabel, item.checkedAt ? a.lastChecked.replace('{time}', formatUtcTime(item.checkedAt)) : null, checkFrequencyText(a, item)].filter(Boolean).join(' · ');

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
    <li data-testid="watching-item" data-state={closed ? 'closed' : review ? 'reached' : 'open'} className="flex flex-col justify-between gap-3 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
      <div className="min-w-0">
        <div className="flex items-start justify-between gap-2">
          <Link to={`${base}/analysis/${encodeURIComponent(item.analysisId)}`} className="min-w-0 text-[17px] font-bold tracking-[-0.03em] text-[var(--text-primary)] hover:underline">
            <span>{displayAsset(item.symbol)}</span>
            {item.timeframe ? <span key="tf" className="text-sm font-medium text-[var(--text-faint)]">{` ${item.timeframe}`}</span> : null}
          </Link>
          {closed ? (
            <WatchVerdict key="verdict" watch={watch} tone={tone} caption={false} alignEnd />
          ) : (
            <span key="pill" className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--fill-2)] px-2.5 py-1 text-xs font-semibold text-[var(--text-secondary)]">
              <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${review ? 'bg-[var(--signal-buy)]' : 'bg-[var(--signal-hold)]'}`} />
              <span key={review ? 'reached' : 'watching'}>{review ? w.journey.reached : w.journey.watching}</span>
            </span>
          )}
        </div>
        <p className="mt-1.5 text-[13px] tabular-nums text-[var(--text-primary)]">
          <PriceTemplate template={levelTemplate} prices={{ price: { value: watch.level, text: price(watch.level) } }} />
          {distance ? <span key="distance">{` · ${distance}`}</span> : null}
        </p>
        {!closed ? (
          <p key="details" className="mt-0.5 text-xs tabular-nums text-[var(--text-secondary)]">
            <PriceTemplate template={p.invalidation} prices={{ price: { value: watch.invalidation, text: price(watch.invalidation) } }} />
            {validUntil ? <span key="valid">{` · ${validUntil}`}</span> : null}
          </p>
        ) : null}
        {checked ? <p key="checked" className="mt-0.5 text-xs tabular-nums text-[var(--text-secondary)]">{checked}</p> : null}
        {alert?.armCheck ? <p key="arm" data-testid="alert-arm" className="mt-0.5 text-xs font-medium text-[var(--text-primary)]">{armCheckLabel(a, alert.armCheck, locale)}</p> : null}
        {review && open ? <p key="not-signal" className="mt-0.5 text-xs text-[var(--text-secondary)]">{a.notSignal}</p> : null}
        {open ? <NearNote key="near" near={item.alert?.near} /> : null}
        <Journey item={item} base={base} />
      </div>
      <div className="flex items-center justify-end gap-1.5">
        {open || review ? (
          <button
            key="recheck"
            type="button"
            onClick={recheck}
            disabled={follow.isPending}
            className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] px-3 text-[13px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-60"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{w.recheck}</span>
          </button>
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
          className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-[var(--text-faint)] transition-colors hover:bg-[var(--fill-2)] hover:text-[var(--text-primary)] disabled:opacity-60"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </li>
  );
}

function Group({ id, title, note, items, now, base, clearAll = false }: { id: string; title: string; note?: string; items: WatchingItem[]; now: number; base: string; clearAll?: boolean }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const dismiss = useDismissWatching();
  if (items.length === 0) return null;
  const clear = () => {
    track('watch_dismiss_clicked', { count: items.length, surface: id });
    dismiss.mutate(items.map((item) => item.analysisId), { onError: () => toast({ title: t.setups.actionFailed, variant: 'destructive' }) });
  };
  return (
    <section data-testid={`watching-${id}`} aria-label={title}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">{`${title} (${items.length})`}</h2>
        {clearAll && items.length > 1 ? (
          <button
            key="clear"
            type="button"
            data-testid={`watching-${id}-clear`}
            onClick={clear}
            disabled={dismiss.isPending}
            className="text-xs text-[var(--text-secondary)] underline-offset-2 transition-colors hover:text-[var(--text-primary)] hover:underline disabled:opacity-60"
          >
            {t.watching.dismissAll}
          </button>
        ) : null}
      </div>
      {note ? <p className="mt-1 text-xs text-[var(--text-secondary)]">{note}</p> : null}
      <ul className="mt-2.5 grid gap-2.5 md:auto-rows-fr md:grid-cols-2 xl:grid-cols-3">
        {items.map((item) => <WatchRow key={item.analysisId} item={item} now={now} base={base} />)}
      </ul>
    </section>
  );
}

/**
 * Preco chegou (no topo), Vigiando, Setups seguidos e Encerrados. O servidor
 * responde 402 com gratis esgotado; quem chama mostra o Paywall `watching`.
 */
const WatchingPage = ({ base, eyebrow, onStartAnalysis }: { base: string; eyebrow: ReactNode; onStartAnalysis: () => void }) => {
  const { t } = useLanguage();
  const w = t.watching;
  const query = useWatching(true);
  const items = query.data?.items ?? [];
  const current = Date.now();
  const nextExpiry = items.reduce((next, item) => (isWatchOpen(item.watch, current) ? Math.min(next, Date.parse(item.watch.expiresAt as string)) : next), Infinity);
  const now = useExpiryClock(nextExpiry);

  const reached = items.filter(watchNeedsReview);
  const open = items.filter((item) => !watchNeedsReview(item) && isWatchOpen(item.watch, now));
  const closed = items.filter((item) => !watchNeedsReview(item) && !isWatchOpen(item.watch, now));
  // O setup que ja aparece num WATCH acima nao repete na lista de setups.
  const shown = new Set(items.flatMap((item) => [item.alert?.setupId, item.watch.setupId].filter((id): id is string => Boolean(id))));

  return (
    <div className="flex flex-col gap-4">
      <div>
        {eyebrow}
        <h1 className="mt-0.5 text-[26px] font-bold tracking-[-0.045em] text-[var(--text-primary)] md:text-[30px]">{w.title}</h1>
        <p className="mt-1.5 max-w-2xl text-[13px] text-[var(--text-secondary)]">{w.subtitle}</p>
      </div>
      {!query.isLoading && items.length === 0 ? (
        <div key="empty" data-testid="watching-empty" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-center">
          <Eye className="mx-auto h-5 w-5 text-[var(--text-secondary)]" />
          <p className="mt-2 text-sm text-[var(--text-secondary)]">{w.empty}</p>
          <button
            type="button"
            onClick={onStartAnalysis}
            className="mt-4 rounded-xl bg-[var(--inverse-bg)] px-4 py-2.5 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90"
          >
            {t.nav.newAnalysis}
          </button>
        </div>
      ) : null}
      <Group id="reached" title={w.reachedTitle} items={reached} now={now} base={base} clearAll />
      <Group id="open" title={w.openTitle} items={open} now={now} base={base} />
      <SetupsSection base={base} part="list" hiddenSetupIds={shown} />
      <Group id="closed" title={w.closedTitle} note={w.note} items={closed} now={now} base={base} clearAll />
    </div>
  );
};

export default WatchingPage;

/** "N setups being watched": a linha discreta no My Trades e no Diario. */
export function WatchingLink() {
  const { t } = useLanguage();
  const items = useWatching(true).data?.items ?? [];
  const now = Date.now();
  const n = items.filter((item) => watchNeedsReview(item) || isWatchOpen(item.watch, now)).length;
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
