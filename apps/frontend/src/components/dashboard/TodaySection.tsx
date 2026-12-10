import type React from 'react';
import { formatNumber } from '@/lib/i18n';
import { Link, useNavigate } from 'react-router-dom';
import { BellRing, RefreshCw } from 'lucide-react';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { track } from '@/lib/analytics';
import { displayAsset, type AIAnalysisResponse, type OpenTrade } from '@/lib/api';
import { formatAssetPrice } from '@/lib/trading-ui';
import { PriceTemplate } from './CopyPrice';
import { NearNote, WatchPending } from './PendingLevels';
import {
  alertDistancePct,
  checkFrequencyText,
  formatAlertLevel,
  formatUtcTime,
  isWatchOpen,
  hasActiveLevel,
  useExpiryClock,
  useAlertActions,
  type AlertLabel,
  type SetupAlert,
  type SetupAlertList,
  armCheckLabel,
} from '@/lib/setups';

const DATE_LOCALES: Record<string, string> = {
  pt: 'pt-BR', en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ja: 'ja-JP',
};

/**
 * Bloco "Today" no topo do inicio do painel (27/10/2026): o que pede acao
 * hoje. Alertas disparados que a pessoa nao abriu (cada um com "Update
 * chart"), os niveis vigiados com a distancia do ultimo preco checado e as
 * operacoes abertas. Substituiu os KPIs, o quadro semanal e a lista de
 * recentes, que so repetiam numeros e o My Trades.
 */
/** Teto do Today no inicio (modelo: 4 linhas); o resto fica no Vigiando, pelo link do cabecalho. */
const TODAY_MAX = 4;

const TodaySection = ({
  base,
  alerts,
  openTrades,
  analyses = [],
}: {
  base: string;
  alerts: SetupAlertList | undefined;
  openTrades: OpenTrade[];
  /** Historico ja carregado no painel: os WATCH ainda valendo aparecem aqui, com ou sem alerta. */
  analyses?: AIAnalysisResponse[];
}) => {
  const { t, language } = useLanguage();
  const a = t.alerts;
  const d = t.today;
  const locale = DATE_LOCALES[language] ?? 'en-US';
  const items = alerts?.items ?? [];
  const watching = new Map<string, SetupAlert[]>();
  for (const alert of items) {
    if (alert.status === 'active') watching.set(alert.setupId, [...(watching.get(alert.setupId) ?? []), alert]);
  }
  const labelText: Record<AlertLabel, string> = {
    entry: a.labelEntry,
    stop: a.labelStop,
    tp1: a.labelTp1,
    invalidation: a.labelInvalidation,
    custom: a.labelCustom,
  };
  const asset = (alert: Pick<SetupAlert, 'symbol' | 'timeframe'>) => `${alert.symbol}${alert.timeframe ? ` ${alert.timeframe}` : ''}`;

  // WATCH ainda valendo e sem alerta ativo (os com alerta ja estao em "Watching").
  const current = Date.now();
  const nextExpiry = analyses.reduce((next, row) => isWatchOpen(row.watch, current)
    ? Math.min(next, Date.parse(row.watch!.expiresAt!)) : next, Infinity);
  const now = useExpiryClock(nextExpiry);
  const pendingWatches = analyses.filter(
    (row) => isWatchOpen(row.watch, now) && !hasActiveLevel(items, row.watch!.setupId, row.id, row.watch!.level),
  );

  // O rastreador fecha a linha 48h depois da validade: 72h cobre a espera e o resultado.
  const resolvedWatches = analyses
    .filter((row) => row.watch?.expiresAt && !isWatchOpen(row.watch, now) && now - Date.parse(row.watch.expiresAt) < 72 * 3_600_000)
    .slice(0, 5);

  const empty = watching.size === 0 && openTrades.length === 0 && pendingWatches.length === 0 && resolvedWatches.length === 0;

  // Linha do modelo (Dashboard.dc.html, bloco Today): ativo e tempo, estado com ponto e o detalhe embaixo.
  const item = (key: string, title: string, state: string, dot: string, body: React.ReactNode, action: React.ReactNode, testId?: string) => (
    <li key={key} data-testid={testId} className="rounded-[12px] border border-[var(--border-subtle)] px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[13px] font-semibold tabular-nums text-[var(--text-primary)]">{title}</span>
        <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: dot }} aria-hidden />
          {state}
        </span>
      </div>
      <div className="mt-1.5 flex items-end justify-between gap-2">
        <div className="min-w-0 text-[11px] text-[var(--text-secondary)]">{body}</div>
        {action}
      </div>
    </li>
  );
  const smallLink = 'shrink-0 rounded-[9px] border border-[var(--border-default)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]';
  const symTf = (symbol: string | null, timeframe: string | null) => `${symbol ? displayAsset(symbol) : 'N/A'}${timeframe ? ` ${timeframe}` : ''}`;

  return (
    <section aria-label={d.title} data-home-grow className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">{d.title}</h2>
        {empty ? null : (
          <Link key="watching" to={`${base}/watching`} data-testid="today-watching-link" className="text-xs text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]">
            {d.seeWatching}
          </Link>
        )}
      </div>

      {empty ? (
        <p key="empty" className="mt-2 text-[13px] leading-relaxed text-[var(--text-secondary)]">
          {alerts?.emailEnabled ? d.emptyEmail : d.emptyScreen}
        </p>
      ) : (
        <ul key="list" className="mt-2.5 flex flex-col gap-1.5">
          {[
          ...openTrades.map((trade) => item(
            `trade-${trade.analysisId}`,
            symTf(trade.symbol, trade.timeframe),
            trade.status === 'pending_order' ? d.pending : d.inTrade,
            trade.status === 'pending_order' ? 'var(--signal-hold)' : 'var(--signal-buy)',
            <span className={trade.direction === 'BUY' ? 'text-[var(--signal-buy)]' : 'text-[var(--signal-sell)]'}>
              {trade.direction === 'BUY' ? t.analysis.buy : t.analysis.sell}
            </span>,
            <Link to={`${base}/analysis/${encodeURIComponent(trade.analysisId)}`} className={smallLink}>{d.markTrade}</Link>,
          )),
          ...[...watching.entries()].map(([setupId, list]) => item(
            `setup-${setupId}`,
            asset(list[0]),
            d.watching,
            'var(--signal-hold)',
            <>
              <ul className="flex flex-col gap-0.5">
                {list.map((alert) => {
                  const pct = alertDistancePct(alert);
                  const distance = pct === null ? '' : ` · ${a.away.replace('{pct}', `${formatNumber(Math.abs(pct), language, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false })}%`)}`;
                  const row = analyses.find((x) => x.id === alert.analysisId && x.watch && x.watch.level === alert.level && isWatchOpen(x.watch, now));
                  if (row?.watch) {
                    const price = (v: number) => formatAssetPrice(v, alert.symbol, locale);
                    const plan = row.watch.plan;
                    return (
                      <li key={alert.id} data-testid="today-watch" className="tabular-nums text-[var(--text-primary)]">
                        <span className="block">
                          <PriceTemplate template={row.watch.direction === 'long' ? t.pending.watchBuy : t.pending.watchSell} prices={{ price: { value: alert.level, text: price(alert.level) } }} />
                          {distance ? <span key="distance">{distance}</span> : null}
                        </span>
                        <NearNote key="near" near={alert.near} />
                        {plan ? (
                          <span key="plan" className="block text-[var(--text-secondary)]">
                            <PriceTemplate
                              template={t.pending.planIf
                                .replace('{side}', row.watch.direction === 'long' ? t.pending.sideBuy : t.pending.sideSell)
                                .replace('{r}', formatNumber(plan.tp1R, language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }))}
                              prices={{
                                level: { value: plan.entry, text: price(plan.entry) },
                                stop: { value: plan.stopLoss, text: price(plan.stopLoss) },
                                target: { value: plan.takeProfit1, text: price(plan.takeProfit1) },
                              }}
                            />
                          </span>
                        ) : null}
                      </li>
                    );
                  }
                  return (
                    <li key={alert.id} className="tabular-nums">{`${labelText[alert.label]} ${formatAlertLevel(alert.level, locale)}${distance}`}</li>
                  );
                })}
              </ul>
              <p className="mt-1 tabular-nums text-[var(--text-faint)]">
                {[list[0].checkedAt ? a.lastChecked.replace('{time}', formatUtcTime(list[0].checkedAt)) : a.notChecked, checkFrequencyText(a, list[0])].filter(Boolean).join(' · ')}
              </p>
            </>,
            <Link to={`${base}/setups/${encodeURIComponent(setupId)}`} onClick={() => track('setup_opened', { setupId, surface: 'today' })} className={smallLink}>{t.setups.open}</Link>,
          )),
          ...pendingWatches.map((row) => item(
            `pending-${row.id}`,
            symTf(row.symbol ?? null, row.timeframe ?? null),
            t.pending.todayTitle,
            'var(--signal-hold)',
            <WatchPending analysisId={row.id} watch={row.watch!} surface="today" now={now} symbol={row.symbol} />,
            <Link to={`${base}/analysis/${encodeURIComponent(row.id)}`} className={smallLink}>{t.setups.open}</Link>,
          )),
          ...resolvedWatches.map((row) => item(
            `resolved-${row.id}`,
            symTf(row.symbol ?? null, row.timeframe ?? null),
            t.pending.marketDid,
            'var(--text-faint)',
            <WatchPending analysisId={row.id} watch={row.watch!} surface="today" now={now} symbol={row.symbol} caption={false} />,
            <Link to={`${base}/analysis/${encodeURIComponent(row.id)}`} className={smallLink}>{t.setups.open}</Link>,
            'today-resolved',
          )),
          ].slice(0, TODAY_MAX)}
        </ul>
      )}
    </section>
  );
};

/**
 * Alerta disparado e ainda nao aberto (card do sino no modelo, abaixo dos setups).
 * Mesmos eventos e a mesma acao "Update chart" de antes.
 */
export const ReachedAlerts = ({ base, alerts }: { base: string; alerts: SetupAlertList | undefined }) => {
  const { t, language } = useLanguage();
  const a = t.alerts;
  const locale = DATE_LOCALES[language] ?? 'en-US';
  const navigate = useNavigate();
  const { seen } = useAlertActions();
  const reached = (alerts?.items ?? []).filter((alert) => alert.status === 'triggered' && !alert.seenAt);
  if (reached.length === 0) return null;
  const labelText: Record<AlertLabel, string> = {
    entry: a.labelEntry, stop: a.labelStop, tp1: a.labelTp1, invalidation: a.labelInvalidation, custom: a.labelCustom,
  };
  const updateChart = (alert: SetupAlert) => {
    track('setup_alert_opened', { source: 'dashboard', alertId: alert.id, setupId: alert.setupId });
    track('setup_alert_update_clicked', { alertId: alert.id, setupId: alert.setupId, surface: 'today' });
    seen.mutate(alert.id);
    navigate(`${base}/new?setup=${encodeURIComponent(alert.setupId)}`);
  };
  return (
    <ul aria-label={a.reachedTitle} className="flex flex-col gap-2.5">
      {reached.map((alert) => (
        <li key={alert.id} className="flex items-center gap-3 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3.5 py-3">
          <span className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[10px] bg-[var(--fill-2)]" aria-hidden>
            <BellRing className="h-4 w-4 text-[var(--text-primary)]" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold tabular-nums text-[var(--text-primary)]">{`${alert.symbol}${alert.timeframe ? ` ${alert.timeframe}` : ''} · ${labelText[alert.label]}`}</p>
            <p className="text-xs tabular-nums text-[var(--text-secondary)]">
              {alert.triggeredAt
                ? a.reachedAt.replace('{level}', formatAlertLevel(alert.level, locale)).replace('{time}', formatUtcTime(alert.triggeredAt))
                : formatAlertLevel(alert.level, locale)}
            </p>
            {alert.armCheck ? <p key="arm" data-testid="alert-arm" className="text-[11px] font-medium text-[var(--text-primary)]">{armCheckLabel(a, alert.armCheck, locale)}</p> : null}
            <p className="text-[11px] text-[var(--text-faint)]">{a.notSignal}</p>
          </div>
          <button
            type="button"
            onClick={() => updateChart(alert)}
            aria-label={`${a.updateChart} ${alert.symbol}`}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-[9px] bg-[var(--inverse-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90"
          >
            <RefreshCw className="h-3.5 w-3.5" /> {a.updateChart}
          </button>
        </li>
      ))}
    </ul>
  );
};

export default TodaySection;
