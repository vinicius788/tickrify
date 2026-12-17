import { useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BellRing, BookmarkCheck, X } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { LOCALES, formatNumber } from '@/lib/i18n';
import { usePush } from '@/lib/push';
import { PushInvite } from './PushCard';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { useToast } from '@/hooks/use-toast';
import { track } from '@/lib/analytics';
import { type WatchLevels, type WatchPlan, type WatchQuality, type WatchReach, type WatchSummary } from '@/lib/api';
import { formatAssetDistance } from '@/lib/trading-ui';
import {
  formatTimeLeft,
  formatUtcTime,
  useAlertActions,
  useAlertOptions,
  useSetupForAnalysis,
  watchPlanStatus,
} from '@/lib/setups';
import { AlertLevelButton, WatchVerdict } from './PendingLevels';
import { CopyPrice } from './CopyPrice';

// Plano do WATCH: o que a pessoa faz se o preco chegar la, com os numeros do
// servidor num lugar so. Aberto, e o Key levels da coluna direita (ResultWatch.dc.html,
// 11/12/2026); nunca usa as cores de compra/venda: nao e um sinal ativo. Verde e
// vermelho so no desfecho, com a janela encerrada.

export function isWatchPlan(value: unknown): value is WatchPlan {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  const n = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  return (p.direction === 'long' || p.direction === 'short') &&
    (p.triggerType === 'zone_reaction' || p.triggerType === 'sweep_reclaim' || p.triggerType === 'breakout_close') &&
    n(p.zoneLow) && n(p.zoneHigh) && n(p.invalidation) && n(p.target1) &&
    (p.target2 === null || n(p.target2)) && typeof p.validForCandles === 'number';
}

export function isWatchLevels(value: unknown): value is WatchLevels {
  if (!value || typeof value !== 'object') return false;
  const l = value as Record<string, unknown>;
  const n = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  return n(l.entry) && n(l.stopLoss) && n(l.takeProfit1) && (l.takeProfit2 === null || n(l.takeProfit2)) && n(l.tp1R) && n(l.riskAtr);
}

/** A janela do WATCH ainda vale: passou da validade ou ja tem desfecho, acabou. */
export function watchWindowOpen(watch: WatchSummary | null | undefined, now: number): boolean {
  const expires = Date.parse(watch?.expiresAt ?? '');
  return !(Number.isFinite(expires) && expires <= now) && (watch?.outcome ?? 'pending') === 'pending';
}

/** Motivos do WATCH fraco em palavras: volatilidade baixa e alta viram um texto so. */
export function weakReasonText(quality: WatchQuality, words: { volatility: string; reach: string }): string {
  return [
    quality.reasons.some((r) => r === 'vol_regime_low' || r === 'vol_regime_high') ? words.volatility : null,
    quality.reasons.includes('reach_above_60') ? words.reach : null,
  ].filter(Boolean).join(', ');
}

/** Borda da area que o preco alcanca primeiro: o nivel do alerta. */
export const watchPlanLevel = (plan: WatchPlan) => (plan.direction === 'long' ? plan.zoneHigh : plan.zoneLow);

export function WatchPlanActions({
  analysisId,
  level,
  price,
  base,
}: {
  analysisId: string;
  level: number;
  price: string;
  base: string;
}) {
  const { t } = useLanguage();
  const w = t.analysis.result.watch;
  const a = t.alerts;
  const s = t.setups;
  const { toast } = useToast();
  const options = useAlertOptions(analysisId);
  const setupQuery = useSetupForAnalysis(analysisId);
  const { cancel } = useAlertActions();
  const push = usePush();
  const data = options.data;
  const suggested = useMemo(() => data?.suggestions.find((item) => item.label === 'entry' && item.level === level), [data, level]);
  if (options.isLoading || options.isError || !data || data.autoAlertPending) return null;

  const setup = setupQuery.data?.setup ?? null;
  const following = setup?.status === 'tracking';
  const alertOn = data.watchAlert ?? data.alerts.find((alert) => alert.status === 'active' && alert.level === level) ?? null;
  return (
    <div data-testid="watch-actions" className="mt-3 flex flex-col gap-3">
      {!data.available ? (
        <p key="broker" data-testid="watch-broker" className="min-w-0 text-sm leading-relaxed text-[var(--text-secondary)]">{w.brokerAlert.replace('{price}', price)}</p>
      ) : alertOn ? (
        <p key="alert-on" data-testid="watch-alert-on" className="flex min-w-0 items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
          <BellRing className="h-4 w-4 shrink-0" />
          <span>{(push.subscribed ? w.alertOnPush : data.emailEnabled ? w.alertOnEmail : w.alertOnScreen).replace('{price}', price)}</span>
          <button
            type="button"
            aria-label={a.cancel}
            disabled={cancel.isPending}
            onClick={() => cancel.mutate(alertOn.id, {
              onSuccess: () => toast({ title: a.cancelled }),
              onError: () => toast({ title: s.actionFailed, variant: 'destructive' }),
            })}
            className="rounded-md p-1 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </p>
      ) : (
        <AlertLevelButton
          key="alert"
          analysisId={analysisId}
          setupId={data.setupId}
          level={level}
          label={suggested ? 'entry' : 'custom'}
          surface="result"
          kind="watch"
          format={() => price}
        />
      )}
      {following && setup ? (
        <Link
          key="open"
          to={`${base}/setups/${encodeURIComponent(setup.id)}`}
          onClick={() => track('setup_opened', { setupId: setup.id, surface: 'result' })}
          className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-default)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]"
        >
          <BookmarkCheck className="h-3.5 w-3.5" />
          <span>{s.openSetup}</span>
        </Link>
      ) : null}
      {data.available && alertOn ? <PushInvite /> : null}
    </div>
  );
}

interface WatchPlanCardProps {
  plan: WatchPlan;
  /**
   * Niveis do motor ao destravar no nivel. null = geometria rejeitada (so zona
   * e invalidacao); ausente = print ou analise antiga (sem stop nem R calculados).
   */
  levels?: WatchLevels | null;
  currentPrice: number | null;
  symbol: string;
  formatPrice: (value: number | null) => string;
  estimated?: boolean;
  /** Mostra o plano como entrada pendente (`pendingEntry` do resultado). */
  pending?: boolean;
  /** O TP1 do plano esta no proximo nivel (`targetMoved` do resultado). */
  targetMoved?: boolean;
  watch?: WatchSummary | null;
  reach?: WatchReach | null;
  /** Qualidade pelo historico: selo no "bom", aviso no "fraco"; null = nada. */
  quality?: WatchQuality | null;
  /** Condicao em uma linha, escrita pelo modelo. */
  condition: string | null;
  /** Janela encerrada: so o nivel e o desfecho, nunca o plano nem o alerta. */
  closed: boolean;
  now: number;
  /** Registro de entrada do trader no plano, com a janela encerrada (aberta, ele fica no Your trade). */
  footer?: ReactNode;
}

export function WatchPlanCard({
  plan,
  levels,
  currentPrice,
  symbol,
  formatPrice,
  estimated = false,
  pending = false,
  targetMoved = false,
  watch,
  reach,
  quality = null,
  condition,
  closed,
  now,
  footer = null,
}: WatchPlanCardProps) {
  const { t, language } = useLanguage();
  const w = t.analysis.result.watch;
  const locale = LOCALES[language];
  const long = plan.direction === 'long';
  const expires = Date.parse(watch?.expiresAt ?? '');
  const rText = (r: number) => `${formatNumber(r, language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })}R`;
  const money = (value: number) => formatPrice(value).replace(/ /g, '\u00a0');
  const zone = plan.zoneLow === plan.zoneHigh
    ? money(plan.zoneLow)
    : w.zoneRange.replace('{low}', money(plan.zoneLow)).replace('{high}', money(plan.zoneHigh));
  const stopLabel = levels ? w.stop : w.invalidation;
  const stopPrice = levels ? levels.stopLoss : plan.invalidation;
  const rejected = levels === null;
  const target1 = rejected ? null : levels ? levels.takeProfit1 : plan.target1;
  const target2 = rejected ? null : levels ? levels.takeProfit2 : plan.target2;

  const tiles: Array<{ key: string; label: string; value: string; raw?: number; note?: string }> = [
    levels
      ? { key: 'entry', label: long ? w.buyAt : w.sellAt, value: money(levels.entry), raw: levels.entry }
      : { key: 'zone', label: long ? w.buyZone : w.sellZone, value: zone },
    { key: 'stop', label: stopLabel, value: money(stopPrice), raw: stopPrice },
  ];
  if (target1 !== null) tiles.push({ key: 't1', label: w.target1, value: money(target1), raw: target1, note: levels ? rText(levels.tp1R) : undefined });
  if (target2 !== null) tiles.push({ key: 't2', label: w.target2, value: money(target2), raw: target2 });

  const distance = currentPrice === null
    ? null
    : currentPrice >= plan.zoneLow && currentPrice <= plan.zoneHigh
      ? w.inZone
      : (currentPrice > plan.zoneHigh ? w.distanceAbove : w.distanceBelow).replace(
          '{distance}',
          formatAssetDistance(currentPrice > plan.zoneHigh ? currentPrice - plan.zoneHigh : plan.zoneLow - currentPrice, symbol, locale, w),
        );
  const validity = watch?.expiresAt
    ? w.validUntil.replace('{time}', formatUtcTime(watch.expiresAt)).replace('{left}', formatTimeLeft(expires - now, locale))
    : null;
  const alertLevel = watchPlanLevel(plan);

  if (closed) {
    return (
      <Card className="surface-terminal rounded-xl fade-in-stagger" data-testid="watch-plan-closed" style={{ animationDelay: '40ms' }}>
        <CardContent className="p-5 md:p-6">
          <h3 className="tk-display text-base text-[var(--text-primary)]">
            {watch?.expiresAt ? w.windowClosed.replace('{time}', formatUtcTime(watch.expiresAt)) : t.watching.windowClosed}
          </h3>
          <p data-testid="watch-closed-level" className="mt-1 tabular-nums text-xs text-[var(--text-secondary)]">
            {(long ? t.pending.buyLevel : t.pending.sellLevel).replace('{price}', money(alertLevel))}
          </p>
          {watch ? <div key="verdict" className="mt-3"><WatchVerdict watch={watch} status={watchPlanStatus(watch, now)} /></div> : null}
          {footer}
        </CardContent>
      </Card>
    );
  }

  return (
    <section data-testid="watch-plan" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 text-sm">
      <h3 className="text-sm font-semibold text-[var(--text-primary)]">{t.analysis.levels}</h3>
      <p data-testid="watch-plan-title" className="mt-1 text-[13px] font-semibold text-[var(--text-primary)]">{pending ? (long ? w.pendingBuy : w.pendingSell) : w.planTitle.replace('{zone}', zone)}</p>
      <p data-testid="watch-not-signal" className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">{pending ? w.pendingNote : w.notSignal}</p>
      {quality?.grade === 'bom' ? (
        <span key="quality-good" data-testid="watch-quality-good" className="mt-2 inline-flex w-fit items-center rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
          {w.qualityGood}
        </span>
      ) : null}
      {quality?.grade === 'fraco' ? (
        <p key="quality-weak" data-testid="watch-quality-weak" className="mt-2 text-xs leading-relaxed text-[var(--accent-yellow)]">
          {w.qualityWeak.replace('{reason}', weakReasonText(quality, w.qualityReasons))}
        </p>
      ) : null}
      {currentPrice !== null ? (
        <div key="price" data-testid="watch-current" className="mt-1.5 flex items-center gap-2 border-b border-[var(--border-subtle)] py-2.5">
          <span className="flex-1 text-[13px] text-[var(--text-secondary)]">{t.analysis.currentPrice}</span>
          <span className="text-[15px] font-semibold tabular-nums text-[var(--text-secondary)]">{formatPrice(currentPrice)}</span>
          <CopyPrice variant="icon" value={currentPrice} text={formatPrice(currentPrice)} field="current" className="ml-1" />
        </div>
      ) : null}
      <dl data-testid="watch-numbers" className={currentPrice === null ? 'mt-1.5 flex flex-col' : 'flex flex-col'}>
        {tiles.map((tile) => (
          <div key={tile.key} className="flex items-center gap-2 border-b border-[var(--border-subtle)] py-2.5">
            <dt className="flex-1 text-[13px] text-[var(--text-primary)]">{tile.label}</dt>
            <dd className="flex items-center gap-1.5 tabular-nums">
              <span className="text-[15px] font-semibold text-[var(--text-primary)]">{tile.value}</span>
              {tile.note ? <span key="note" className="text-[11px] text-[var(--text-faint)]">{`(${tile.note})`}</span> : null}
              <CopyPrice variant="icon" value={tile.raw} text={tile.value} field={tile.key === 't1' ? 'tp1' : tile.key === 't2' ? 'tp2' : tile.key} className="ml-1" />
            </dd>
          </div>
        ))}
      </dl>
      {rejected ? <p key="rejected" data-testid="targets-rejected" className="mt-2.5 text-xs text-[var(--text-secondary)]">{w.targetsRejected}</p> : null}
      {estimated ? <p key="estimated" data-testid="levels-estimated" className="mt-2.5 text-xs text-[var(--text-secondary)]">{t.analysis.result.levelsEstimated}</p> : null}
      {targetMoved ? <p key="target-moved" data-testid="target-moved" className="mt-2.5 text-xs text-[var(--accent-yellow)]">{t.analysis.result.entryWarningNextTarget}</p> : null}
      {condition ? <p key="condition" data-testid="watch-condition" className="mt-3 text-[13px] leading-relaxed text-[var(--text-primary)]">{condition}</p> : null}
      {distance || validity ? (
        <p key="timing" data-testid="watch-timing" className="mt-2 tabular-nums text-xs text-[var(--text-secondary)]">
          {[distance, validity].filter(Boolean).join(' · ')}
        </p>
      ) : null}
      {reach ? (
        <p key="reach" data-testid="watch-reach" className="mt-1 text-xs text-[var(--text-secondary)]">
          {t.analysis.result.readMode.reach.replace('{pct}', String(Math.round(reach.probability * 100))).replace('{n}', String(reach.candles))}
        </p>
      ) : null}
    </section>
  );
}
