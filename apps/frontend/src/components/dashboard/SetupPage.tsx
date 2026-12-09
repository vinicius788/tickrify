import { useEffect, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { Alert, AlertTitle } from '@/components/ui/alert';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { useToast } from '@/hooks/use-toast';
import { track } from '@/lib/analytics';
import { APIError, isFreeQuotaExhausted, type SignalState } from '@/lib/api';
import { WatchPending } from './PendingLevels';
import { CopyPrice } from './CopyPrice';
import SetupMonitoring from './SetupMonitoring';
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
  const unseenIds = alerts.filter((alert) => alert.status === 'triggered' && !alert.seenAt).map((alert) => alert.id).join(',');

  useEffect(() => {
    if (!unseenIds) return;
    for (const id of unseenIds.split(',')) seen.mutate(id);
    // `seen` muda a cada render; os ids bastam para nao repetir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unseenIds]);

  if (query.isLoading) {
    return <p className="py-8 text-center text-sm text-[var(--text-secondary)]">{t.common.loading}</p>;
  }
  if (query.isError) {
    if (isFreeQuotaExhausted(query.error)) return <>{paywall()}</>;
    const notFound = query.error instanceof APIError && query.error.status === 404;
    return (
      <div className="space-y-4">
        <Alert variant="destructive">
          <AlertTitle>{notFound ? s.notFound : s.loadFailed}</AlertTitle>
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
  const verdictTone = (v: { recommendation: string; signalState?: SignalState }) => {
    const tone = signalStateTone(resolveSignalState(v.signalState, v.recommendation), v.recommendation);
    return tone === 'buy' ? 'text-[var(--signal-buy)]' : tone === 'sell' ? 'text-[var(--signal-sell)]' : 'text-[var(--signal-hold)]';
  };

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

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-end gap-3">
      <div className="mr-auto min-w-0">
        <div className="text-[13px] text-[var(--text-secondary)]">{s.pageEyebrow}</div>
        <h1 className="mt-0.5 text-[26px] font-bold tracking-[-0.045em] text-[var(--text-primary)] md:text-[30px]">
          {`${setup.symbol ?? 'N/A'} `}
          <span className="tabular-nums text-lg text-[var(--text-secondary)]">{setup.timeframe ?? ''}</span>
        </h1>
        <p className="mt-1 tabular-nums text-xs text-[var(--text-secondary)]">
          {tracking ? s.followingSince.replace('{date}', formatSetupDay(setup.createdAt, locale)) : s.notFollowing}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {tracking ? (
          <>
            <button
              key="update"
              type="button"
              onClick={() => onUpdate(setup.id)}
              className="inline-flex h-10 items-center gap-2 rounded-[12px] bg-[var(--inverse-bg)] px-4 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90"
            >
              <RefreshCw className="h-4 w-4" /> {s.update}
            </button>
            <button
              key="unfollow"
              type="button"
              onClick={() => changeStatus('untracked')}
              disabled={busy}
              className="inline-flex h-10 items-center rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 text-[13px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-50"
            >
              {s.unfollow}
            </button>
            <button
              key="archive"
              type="button"
              onClick={() => changeStatus('archived')}
              disabled={busy}
              className="inline-flex h-10 items-center rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 text-[13px] font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-2)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              {s.archive}
            </button>
          </>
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
      </div>

      <SetupMonitoring
        versions={versions} alerts={alerts} base={base}
        paused={alertsQuery.data?.paused === true || !tracking}
        loading={alertsQuery.isLoading} error={alertsQuery.isError}
        cancelling={cancel.isPending}
        onCancel={(id) => cancel.mutate(id, { onSuccess: () => toast({ title: t.alerts.cancelled }) })}
      />

      <section>
        <h2 className="mt-1 text-sm font-semibold text-[var(--text-primary)]">{s.versionsTitle}</h2>
        <ol className="relative mt-2.5 flex flex-col">
          <span aria-hidden="true" className="absolute bottom-2.5 left-[7px] top-2.5 w-0.5 bg-[var(--border-subtle)]" />
          {versions.map((v, i) => (
            <li key={v.analysisId} className="relative pb-3 pl-[30px]">
              <span
                aria-hidden="true"
                className={`absolute left-0 top-[18px] h-4 w-4 rounded-full border-[3px] border-[var(--bg-base)] ${i === 0 ? 'bg-[var(--text-primary)]' : 'bg-[var(--border-default)]'}`}
              />
              <div className="rounded-[16px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5">
              <Link
                to={`${base}/analysis/${encodeURIComponent(v.analysisId)}`}
                className="group flex flex-col gap-2 transition-colors"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-[15px] font-bold tracking-[-0.01em] text-[var(--text-primary)] group-hover:underline">
                    {s.analysisFrom.replace('{date}', formatSetupMoment(v.createdAt, locale))}
                  </p>
                  <p className="flex items-center gap-2 tabular-nums text-[11px] text-[var(--text-secondary)]">
                    <span>{s.version.replace('{n}', String(v.version))}</span>
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--fill-2)] px-2.5 py-1 font-semibold">
                      <span className={verdictTone(v)}>{verdictLabel(v)}</span>
                    </span>
                  </p>
                </div>
                {v.recommendation === 'WAIT' ? (
                  !v.watch && v.entryCondition ? (
                    <p className="text-xs leading-relaxed text-[var(--text-primary)]/85">
                      {s.waitingFor.replace('{condition}', v.entryCondition).replace('{date}', formatSetupDay(v.createdAt, locale))}
                    </p>
                  ) : null
                ) : (
                  <dl className="grid grid-cols-2 gap-2 tabular-nums text-xs sm:grid-cols-4">
                    {([
                      [s.entry, v.entry],
                      [s.stop, v.stopLoss],
                      [s.tp1, v.takeProfit1],
                      [s.tp2, v.takeProfit2],
                    ] as const).map(([label, value]) => (
                      <div key={label} className="rounded-xl bg-[var(--fill-2)] px-3 py-2.5">
                        <dt className="text-[11px] text-[var(--text-secondary)]">{label}</dt>
                        <dd className="mt-0.5 text-[15px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]"><CopyPrice value={value} text={price(value)} /></dd>
                      </div>
                    ))}
                  </dl>
                )}
              </Link>
              {v.watch ? (
                <div className="mt-2">
                  <WatchPending analysisId={v.analysisId} watch={v.watch} surface="setup_page"
                        waitingFor={v.entryCondition && s.waitingFor.replace('{condition}', v.entryCondition).replace('{date}', formatSetupDay(v.createdAt, locale))} />
                </div>
              ) : null}
              </div>
            </li>
          ))}
        </ol>
        {query.hasNextPage ? (
          <button
            type="button"
            onClick={() => void query.fetchNextPage()}
            disabled={query.isFetchingNextPage}
            className="mt-2 inline-flex h-9 items-center rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 text-[13px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-50"
          >
            {s.loadMore}
          </button>
        ) : null}
      </section>
    </div>
  );
};

export default SetupPage;
