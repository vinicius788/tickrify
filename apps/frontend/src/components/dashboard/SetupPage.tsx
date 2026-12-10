import { useEffect, useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ImageOff, RefreshCw } from 'lucide-react';
import { ErrorState, LoadingState } from './EmptyState';
import { Alert, AlertTitle } from '@/components/ui/alert';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { useToast } from '@/hooks/use-toast';
import { track } from '@/lib/analytics';
import { APIError, isFreeQuotaExhausted, type SignalState } from '@/lib/api';
import { WatchPending } from './PendingLevels';
import { CopyPrice } from './CopyPrice';
import SetupMonitoring from './SetupMonitoring';
import { useStrategySummary } from './SetupsSection';
import { useAnalyses } from '@/hooks/useAnalyses';
import { entrySide, resolveSignalState, signalStateLabel, signalStateTone } from '@/lib/trading-ui';
import {
  formatSetupDay,
  formatSetupMoment,
  useAlertActions,
  useSetupActions,
  useSetupAlerts,
  useSetupVersions,
} from '@/lib/setups';

const DATE_LOCALES: Record<string, string> = {
  pt: 'pt-BR', en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ja: 'ja-JP',
};

/**
 * Pagina de um setup (/dashboard/setups/:id, 12/10/2026): as versoes da mais
 * nova para a mais antiga. Cada uma diz de quando e ("Analysis from <data>"),
 * nunca "current", "live" ou "now": e a leitura daquele grafico, naquela hora.
 *
 * Alertas de nivel (27/10/2026): o bloco Acompanhamento lista os alertas (com
 * cancelar), os disparados nos ultimos 30 dias e o ultimo preco checado com a
 * hora em UTC. Abrir a pagina marca como vistos os disparados deste setup.
 */
const SetupPage = ({
  setupId,
  base,
  onUpdate,
  paywall,
}: {
  setupId: string;
  base: string;
  onUpdate: (setupId: string) => void;
  /** Gratis esgotado e nenhuma versao entre as analises abertas. */
  paywall: () => ReactNode;
}) => {
  const { t, language } = useLanguage();
  const s = t.setups;
  const locale = DATE_LOCALES[language] ?? 'en-US';
  const { toast } = useToast();
  const query = useSetupVersions(setupId);
  const { follow, setStatus } = useSetupActions();
  const alertsQuery = useSetupAlerts(true, setupId);
  const { cancel, seen } = useAlertActions();
  const alerts = alertsQuery.data?.items ?? [];
  // Miniatura de cada versao: a lista do painel (mesmo cache do Inicio). Versao fora dela fica sem print.
  const { analyses } = useAnalyses(40);
  const images = useMemo(() => new Map(analyses.map((x) => [x.id, typeof x.imageUrl === 'string' && x.imageUrl.trim() ? x.imageUrl : null])), [analyses]);
  const strategySummary = useStrategySummary(true);
  const unseenIds = alerts.filter((alert) => alert.status === 'triggered' && !alert.seenAt).map((alert) => alert.id).join(',');

  useEffect(() => {
    if (!unseenIds) return;
    for (const id of unseenIds.split(',')) seen.mutate(id);
    // `seen` muda a cada render; os ids bastam para nao repetir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unseenIds]);

  if (query.isLoading) {
    return (
      <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)]">
        <LoadingState label={t.common.loading} />
      </div>
    );
  }
  if (query.isError) {
    if (isFreeQuotaExhausted(query.error)) return <>{paywall()}</>;
    const notFound = query.error instanceof APIError && query.error.status === 404;
    if (!notFound) {
      return (
        <div className="space-y-3">
          <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)]">
            <ErrorState title={s.loadFailed} description={t.common.loadFailedBody} retryLabel={t.common.retry} onRetry={() => void query.refetch()} />
          </div>
          <Link to={base} className="text-sm text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]">
            {s.back}
          </Link>
        </div>
      );
    }
    return (
      <div className="space-y-4">
        <Alert variant="destructive">
          <AlertTitle>{s.notFound}</AlertTitle>
        </Alert>
        <Link to={base} className="text-sm text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]">
          {s.back}
        </Link>
      </div>
    );
  }

  const pages = query.data?.pages ?? [];
  const setup = pages[0]?.setup;
  if (!setup) return null;
  const versions = pages.flatMap((page) => page.versions);
  const tracking = setup.status === 'tracking';
  const busy = follow.isPending || setStatus.isPending;
  const price = (value: number | null) => (value === null ? 'n/a' : value.toLocaleString(locale, { maximumFractionDigits: 6 }));
  // Estado do copiloto pelo servidor; cor de direcao so em ordem/entrada.
  const verdictLabel = (v: { recommendation: string; signalState?: SignalState }) =>
    signalStateLabel(t.analysis, resolveSignalState(v.signalState, v.recommendation), entrySide(null, v.recommendation));

  const changeStatus = (status: 'untracked' | 'archived') =>
    setStatus.mutate(
      { setupId: setup.id, status },
      {
        onSuccess: () => toast({ title: status === 'archived' ? s.archived : s.unfollowed }),
        onError: () => toast({ title: s.actionFailed, variant: 'destructive' }),
      },
    );
  const followAgain = () => {
    track('setup_follow_clicked', { surface: 'setup_page', recommendation: versions[0]?.recommendation ?? null });
    follow.mutate(setup.rootAnalysisId, {
      onError: (error) => {
        if (error instanceof APIError && error.code === 'setup_limit') {
          toast({ title: s.limitTitle, description: s.limitDesc });
          return;
        }
        toast({ title: s.followFailed, variant: 'destructive' });
      },
    });
  };

  const sideOf = (v: (typeof versions)[number]): 'buy' | 'sell' | null =>
    v.watch ? (v.watch.direction === 'long' ? 'buy' : 'sell') : entrySide(null, v.recommendation);
  const dotOf = (v: { recommendation: string; signalState?: SignalState }) => {
    const tone = signalStateTone(resolveSignalState(v.signalState, v.recommendation), v.recommendation);
    return tone === 'buy' ? 'bg-[var(--signal-buy)]' : tone === 'sell' ? 'bg-[var(--signal-sell)]' : 'bg-[var(--signal-hold)]';
  };
  const outlineBtn = 'inline-flex h-9 items-center rounded-[11px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 text-[13px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-50';

  return (
    <div className="flex flex-col gap-3">
      {/* ── Topo do Setup.dc.html: "Setup · Following since", titulo e Update ── */}
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto min-w-0">
          <p className="text-[13px] text-[var(--text-secondary)]">
            <span key={tracking ? 'since' : 'off'}>{`${s.pageEyebrow} · ${tracking ? s.followingSince.replace('{date}', formatSetupDay(setup.createdAt, locale)) : s.notFollowing}`}</span>
          </p>
          <h1 className="mt-0.5 text-[26px] font-bold tracking-[-0.045em] text-[var(--text-primary)] md:text-[30px]">
            {`${setup.symbol ?? 'N/A'} `}
            <span className="tabular-nums text-lg text-[var(--text-secondary)]">{setup.timeframe ?? ''}</span>
          </h1>
        </div>
        {tracking ? (
          <button
            key="update"
            type="button"
            onClick={() => onUpdate(setup.id)}
            className="inline-flex h-10 items-center gap-2 rounded-[12px] bg-[var(--inverse-bg)] px-4 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90"
          >
            <RefreshCw className="h-4 w-4" /> {s.update}
          </button>
        ) : (
          <button
            key="follow-again"
            type="button"
            onClick={followAgain}
            disabled={busy}
            className="inline-flex h-10 items-center rounded-[12px] bg-[var(--inverse-bg)] px-4 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {s.followAgain}
          </button>
        )}
      </div>

      {/* Linha da estrategia com Unfollow e Archive (o modelo so tem Archive; Unfollow fica junto). */}
      <div data-testid="setup-strategy" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3">
        <p className="mr-auto min-w-0 text-[13px] text-[var(--text-secondary)]">
          {strategySummary ? (
            <span key="profile">
              {`${s.strategyLabel}: `}
              <span className="font-semibold text-[var(--text-primary)]">{strategySummary}</span>{' '}
              <Link to={`${base}/strategy`} className="underline underline-offset-2 hover:text-[var(--text-primary)]">{s.strategyEdit}</Link>
            </span>
          ) : (
            <Link key="none" to={`${base}/strategy`} className="underline underline-offset-2 hover:text-[var(--text-primary)]">{s.strategyLabel}</Link>
          )}
        </p>
        {tracking ? (
          <span key="actions" className="flex items-center gap-1.5">
            <button type="button" onClick={() => changeStatus('untracked')} disabled={busy} className={outlineBtn}>{s.unfollow}</button>
            <button type="button" onClick={() => changeStatus('archived')} disabled={busy} className={outlineBtn}>{s.archive}</button>
          </span>
        ) : null}
      </div>

      {/* ── Versoes como linha do tempo: miniatura, estado, Entry, Stop e Target 1 ── */}
      <section>
        <h2 className="mt-1 text-sm font-semibold text-[var(--text-primary)]">{s.versionsTitle}</h2>
        <ol className="relative mt-2.5 flex flex-col">
          <span aria-hidden="true" className="absolute bottom-2.5 left-[7px] top-2.5 w-0.5 bg-[var(--border-subtle)]" />
          {versions.map((v, i) => {
            const side = sideOf(v);
            const imageUrl = images.get(v.analysisId) ?? null;
            const levels = ([
              [s.entry, v.watch ? v.watch.plan?.entry ?? v.watch.level : v.entry, 'text-[var(--text-primary)]'],
              [s.stop, v.watch ? v.watch.plan?.stopLoss ?? null : v.stopLoss, 'text-[var(--signal-sell)]'],
              [s.tp1, v.watch ? v.watch.plan?.takeProfit1 ?? null : v.takeProfit1, 'text-[var(--signal-buy)]'],
              ...(v.takeProfit2 !== null && !v.watch ? [[s.tp2, v.takeProfit2, 'text-[var(--signal-buy)]']] : []),
            ] as Array<[string, number | null, string]>);
            const phrase = v.watch
              ? null
              : v.recommendation === 'WAIT'
                ? (v.entryCondition ? s.waitingFor.replace('{condition}', v.entryCondition).replace('{date}', formatSetupDay(v.createdAt, locale)) : null)
                : side ? (side === 'buy' ? t.trades.sideLong : t.trades.sideShort) : null;
            return (
              <li key={v.analysisId} data-testid="setup-version" className="relative pb-2.5 pl-[30px]">
                <span
                  aria-hidden="true"
                  className={`absolute left-0 top-[34px] h-4 w-4 rounded-full border-2 ${i === 0 ? 'border-[var(--text-primary)] bg-[var(--bg-base)] shadow-[inset_0_0_0_3px_var(--bg-base),inset_0_0_0_8px_var(--text-primary)]' : 'border-[var(--border-default)] bg-[var(--bg-base)]'}`}
                />
                <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
                  <Link
                    to={`${base}/analysis/${encodeURIComponent(v.analysisId)}`}
                    aria-label={s.analysisFrom.replace('{date}', formatSetupMoment(v.createdAt, locale))}
                    className="group flex flex-wrap items-center gap-x-4 gap-y-3"
                  >
                    <span className="relative h-14 w-[84px] shrink-0 overflow-hidden rounded-[10px] bg-[var(--media-bg)] ring-1 ring-[var(--border-subtle)]">
                      {imageUrl ? (
                        <img key="img" src={imageUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
                      ) : (
                        <span key="none" className="flex h-full w-full items-center justify-center text-[var(--text-secondary)]"><ImageOff className="h-4 w-4" /></span>
                      )}
                    </span>
                    <span className="min-w-0 flex-1 basis-[calc(100%-100px)] sm:basis-0">
                      <span className="block tabular-nums text-xs text-[var(--text-secondary)]">
                        {`${s.version.replace('{n}', String(v.version))} · ${formatSetupMoment(v.createdAt, locale)}`}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-[15px] font-bold tracking-[-0.01em] text-[var(--text-primary)] group-hover:underline">
                        <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${dotOf(v)}`} />
                        {verdictLabel(v)}
                      </span>
                      {phrase ? <span key="phrase" className="mt-0.5 block text-[13px] text-[var(--text-secondary)]">{phrase}</span> : null}
                    </span>
                    {v.recommendation !== 'WAIT' || v.watch ? (
                      <dl key="levels" className="flex shrink-0 gap-4 tabular-nums">
                        {levels.map(([label, value, tone]) => (
                          <div key={label}>
                            <dt className="text-[11px] text-[var(--text-secondary)]">{label}</dt>
                            <dd className={`mt-0.5 text-[14px] font-semibold ${value === null ? 'text-[var(--text-faint)]' : tone}`}>
                              {value === null ? '–' : <CopyPrice value={value} text={price(value)} />}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    ) : null}
                  </Link>
                  {v.watch ? (
                    <div key="watch" className="mt-3 border-t border-[var(--border-subtle)] pt-3">
                      <WatchPending analysisId={v.analysisId} watch={v.watch} surface="setup_page"
                            waitingFor={v.entryCondition && s.waitingFor.replace('{condition}', v.entryCondition).replace('{date}', formatSetupDay(v.createdAt, locale))} />
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
        {query.hasNextPage ? (
          <button
            type="button"
            onClick={() => void query.fetchNextPage()}
            disabled={query.isFetchingNextPage}
            className="mt-1 inline-flex h-9 items-center rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 text-[13px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-50"
          >
            {s.loadMore}
          </button>
        ) : null}
      </section>

      {/* Acompanhamento e alertas do setup (mesmas funcoes de antes), depois das versoes. */}
      <SetupMonitoring
        versions={versions} alerts={alerts} base={base}
        paused={alertsQuery.data?.paused === true || !tracking}
        loading={alertsQuery.isLoading} error={alertsQuery.isError}
        cancelling={cancel.isPending}
        onCancel={(id) => cancel.mutate(id, { onSuccess: () => toast({ title: t.alerts.cancelled }) })}
      />
    </div>
  );
};

export default SetupPage;
