import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Archive, Eye, RefreshCw } from 'lucide-react';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { useToast } from '@/hooks/use-toast';
import { track } from '@/lib/analytics';
import { useAPIClient, type SignalState, type StrategyProfileDto } from '@/lib/api';
import { WatchPending } from './PendingLevels';
import { entrySide, resolveSignalState, signalStateLabel, signalStateTone } from '@/lib/trading-ui';
import AssetMark from '@/components/dashboard/AssetMark';
import {
  formatSetupDay,
  formatSetupRelative,
  useFollowedSetups,
  useSetupActions,
  type FollowedSetup,
} from '@/lib/setups';

const DATE_LOCALES: Record<string, string> = {
  pt: 'pt-BR', en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ja: 'ja-JP',
};

/**
 * Resumo do perfil de estrategia (instrumentos, tempos, setups), so de assinante.
 * Vazio sem perfil. Usado na linha do inicio e na pagina do setup.
 */
export function useStrategySummary(enabled: boolean): string {
  const { t } = useLanguage();
  const apiClient = useAPIClient();
  const [profile, setProfile] = useState<StrategyProfileDto | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    apiClient
      .getStrategy()
      .then((res) => {
        if (alive && res.paid) setProfile(res.profile);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [apiClient, enabled]);

  const st = t.strategy;
  const instrumentLabel: Record<string, string> = {
    crypto: st.instrumentCrypto, forex: st.instrumentForex, metals: st.instrumentMetals,
    indices: st.instrumentIndices, stocks: st.instrumentStocks,
  };
  const setupLabel: Record<string, string> = {
    breakout: st.setupBreakout, pullback: st.setupPullback, reversal: st.setupReversal,
    range: st.setupRange, trend_continuation: st.setupTrendContinuation,
  };
  const strategySummary = profile
    ? [
        profile.instruments.map((v) => instrumentLabel[v] ?? v).join(', '),
        profile.timeframes.join(', '),
        profile.setups.map((v) => setupLabel[v] ?? v).join(', '),
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
  return strategySummary;
}

/**
 * Linha do perfil de estrategia (inicio do painel) e os setups que a pessoa
 * segue (aba Watching desde 10/11/2026). Nada aqui
 * bloqueia ou obriga: sem perfil (ou no gratis) a linha so tem o atalho, e sem
 * setups aparece uma frase dizendo como seguir um.
 *
 * Honesto sobre o tempo: cada cartao mostra a data da ultima LEITURA, nunca
 * preco atual. Setup que ja aparece num WATCH da aba sai daqui
 * (`hiddenSetupIds`), para nao repetir.
 */
/** Linhas visiveis na aba Watching antes do "Show all (N)". */
const WATCHING_VISIBLE = 5;

const SetupsSection = ({
  base,
  hiddenSetupIds,
  part,
  limit,
  seeAllTo,
}: {
  base: string;
  hiddenSetupIds?: ReadonlySet<string>;
  /** Inicio: so a linha do perfil. Aba Watching: so os setups seguidos (10/11/2026). */
  part: 'strategy' | 'list';
  /** Inicio: no maximo `limit` cartoes compactos (nome, estado, ultima leitura, Open e Update) e "See all". */
  limit?: number;
  seeAllTo?: string;
}) => {
  const { t, language } = useLanguage();
  const s = t.setups;
  const locale = DATE_LOCALES[language] ?? 'en-US';
  const navigate = useNavigate();
  const { toast } = useToast();
  const { data, isError } = useFollowedSetups(part === 'list');
  const { setStatus } = useSetupActions();
  const strategySummary = useStrategySummary(part === 'strategy');

  const all = (data?.items ?? []).filter((setup) => !hiddenSetupIds?.has(setup.id));
  const compact = limit !== undefined;
  // Aba Watching (09/12): ate 5 linhas e "Show all (N)" no lugar; nunca a pagina inteira.
  const [expanded, setExpanded] = useState(false);
  const items = compact ? all.slice(0, limit) : expanded ? all : all.slice(0, WATCHING_VISIBLE);
  // Estado do copiloto pelo servidor; cor de direcao so em ordem/entrada.
  const verdictLabel = (v: { recommendation: string; signalState?: SignalState }) =>
    signalStateLabel(t.analysis, resolveSignalState(v.signalState, v.recommendation), entrySide(null, v.recommendation));
  const verdictDot = (v: { recommendation: string; signalState?: SignalState }) => {
    const tone = signalStateTone(resolveSignalState(v.signalState, v.recommendation), v.recommendation);
    return tone === 'buy' ? 'var(--signal-buy)' : tone === 'sell' ? 'var(--signal-sell)' : 'var(--signal-hold)';
  };

  const archive = (setup: FollowedSetup) =>
    setStatus.mutate(
      { setupId: setup.id, status: 'archived' },
      {
        onSuccess: () => toast({ title: s.archived }),
        onError: () => toast({ title: s.actionFailed, variant: 'destructive' }),
      },
    );

  const showList = part === 'list' && !isError && items.length > 0;
  // Sem perfil salvo e sem setup fora do Today: nada a mostrar (o "New Analysis"
  // fica no cartao de boas-vindas e a frase de como comecar, no Today).
  if (!strategySummary && !showList) return null;

  const iconBtn = 'grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[9px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-2)] hover:text-[var(--text-primary)] disabled:opacity-50';
  return (
    <section aria-label={s.sectionTitle} className="flex flex-col gap-2.5">
      {strategySummary ? (
        <p key="strategy" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3.5 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
          <span className="font-semibold text-[var(--text-primary)]">{`${s.strategyLabel}: `}</span>
          <span>{strategySummary}</span>{' '}
          <Link to={`${base}/strategy`} className="underline underline-offset-2 hover:text-[var(--text-primary)]">
            {s.strategyEdit}
          </Link>
        </p>
      ) : null}

      {!showList ? null : (
        <div key="list" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">{s.sectionTitle}</h2>
            {seeAllTo ? (
              <Link key="all" to={seeAllTo} className="text-xs text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]">
                {all.length > items.length ? `${t.verdict.seeAll} (${all.length})` : t.verdict.seeAll}
              </Link>
            ) : null}
          </div>
          <ul className="mt-1.5 flex flex-col">
            {items.map((setup) => {
              const latest = setup.latest;
              return (
                <li key={setup.id} data-testid="setup-row" className="border-t border-[var(--border-subtle)] py-2 first:border-t-0">
                  <div className="flex items-center gap-2">
                    <AssetMark symbol={setup.symbol} size={16} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-semibold tabular-nums text-[var(--text-primary)]">
                        {`${setup.symbol ?? 'N/A'}${setup.timeframe ? ` ${setup.timeframe}` : ''}`}
                      </p>
                      <p className="flex min-w-0 items-center gap-[5px] text-[11px] text-[var(--text-faint)]" title={s.firstAnalysis.replace('{date}', formatSetupDay(setup.firstAnalysisAt, locale))}>
                        {latest ? (
                          <span key="v" className="inline-flex shrink-0 items-center gap-[5px] text-[var(--text-secondary)]">
                            <span className="h-1.5 w-1.5 rounded-full" style={{ background: verdictDot(latest) }} aria-hidden />
                            {verdictLabel(latest)}
                          </span>
                        ) : null}
                        <span className="truncate tabular-nums">
                          {`${latest ? '· ' : ''}${formatSetupRelative(setup.lastAnalysisAt, locale)}`}
                        </span>
                      </p>
                    </div>
                    <Link
                      to={`${base}/setups/${encodeURIComponent(setup.id)}`}
                      onClick={() => track('setup_opened', { setupId: setup.id, surface: 'home' })}
                      aria-label={`${s.open} ${setup.symbol ?? ''}`}
                      title={s.open}
                      className={iconBtn}
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden />
                    </Link>
                    <button
                      type="button"
                      onClick={() => {
                        track('setup_update_clicked', { setupId: setup.id });
                        navigate(`${base}/new?setup=${encodeURIComponent(setup.id)}`);
                      }}
                      aria-label={`${s.update} ${setup.symbol ?? ''}`}
                      title={s.update}
                      className={iconBtn}
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={() => archive(setup)}
                      disabled={setStatus.isPending}
                      aria-label={`${s.archive} ${setup.symbol ?? ''}`}
                      title={s.archive}
                      className={iconBtn}
                    >
                      <Archive className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </div>
                  {!compact && latest && !latest.watch && latest.recommendation === 'WAIT' && latest.entryCondition ? (
                    <p key="cond" className="mt-1 truncate text-xs text-[var(--text-primary)]">
                      {s.waitingFor
                        .replace('{condition}', latest.entryCondition)
                        .replace('{date}', formatSetupDay(latest.createdAt, locale))}
                    </p>
                  ) : null}
                  {!compact && latest?.watch ? (
                    <div key="watch" className="mt-2 text-xs">
                      <WatchPending analysisId={latest.analysisId} watch={latest.watch} surface="setups"
                      waitingFor={latest.entryCondition && s.waitingFor.replace('{condition}', latest.entryCondition).replace('{date}', formatSetupDay(latest.createdAt, locale))} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {!compact && all.length > WATCHING_VISIBLE ? (
            <button
              key="more"
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              data-testid="setups-show-all"
              className="mt-1.5 text-xs tabular-nums text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]"
            >
              {expanded ? s.showLess : s.showAll.replace('{n}', String(all.length))}
            </button>
          ) : null}
        </div>
      )}
    </section>
  );
};

export default SetupsSection;
