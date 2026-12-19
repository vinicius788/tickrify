import { BellPlus, BellRing } from 'lucide-react';
import { formatNumber } from '@/lib/i18n';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { useToast } from '@/hooks/use-toast';
import { track } from '@/lib/analytics';
import { formatAssetPrice } from '@/lib/trading-ui';
import { PriceTemplate } from './CopyPrice';
import { APIError, type AiLevel, type LevelMap, type LevelMapSide, type StrongZone, type WatchSummary, type ZoneScenarios } from '@/lib/api';
import {
  formatAlertLevel,
  formatTimeLeft,
  findActiveLevel,
  hasActiveLevel,
  useExpiryClock,
  useAlertOptions,
  isWatchOpen,
  watchPlanStatus,
  watchStatusTone,
  watchSummaryLabel,
  WATCH_LABEL_COLOR,
  type WatchPlanLabel,
  WATCH_TONE_CLASSES,
  type WatchPlanStatus,
  useAlertActions,
  useSetupAlerts,
  type AlertLabel,
} from '@/lib/setups';

// WATCH pendente e mapa de niveis do NO_TRADE (03/11/2026). Arquivo proprio
// porque Today, setups, a aba Watching e o resultado mostram o mesmo bloco.
// Nunca acerto, P&L ou "win": o WATCH nao e operacao.

const DATE_LOCALES: Record<string, string> = {
  pt: 'pt-BR', en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ja: 'ja-JP',
};

type Surface = 'today' | 'setups' | 'setup_page' | 'result';

/** Selo e aviso quando o preco chegou perto do nivel. Nunca sinal de entrada. */
export function NearNote({ near }: { near?: boolean }) {
  const { t } = useLanguage();
  if (!near) return null;
  return (
    <span data-testid="alert-near" className="flex flex-col gap-0.5">
      <span className="w-fit text-[11px] font-medium text-[var(--accent-yellow)]">{t.pending.nearBadge}</span>
      <span className="text-[11px] text-[var(--text-tertiary)]">{t.pending.nearNote}</span>
    </span>
  );
}

/**
 * "Alert me at <nivel>": cria o SetupAlert de sempre (mesmas regras, tetos e
 * 402 de conta travada, conferidos no servidor) e segue o setup no mesmo clique.
 */
export function AlertLevelButton({
  analysisId,
  setupId,
  level,
  label,
  surface,
  kind,
  format,
}: {
  analysisId: string;
  setupId?: string | null;
  level: number;
  label: AlertLabel;
  surface: Surface;
  kind: 'watch' | 'level_map';
  /** Formato do preco do bloco em volta; sem ele, o dos alertas. */
  format?: (value: number) => string;
}) {
  const { t, language } = useLanguage();
  const p = t.pending;
  const a = t.alerts;
  const locale = DATE_LOCALES[language] ?? 'en-US';
  const { toast } = useToast();
  const alerts = useSetupAlerts(true);
  const { create } = useAlertActions();
  const price = format ? format(level) : formatAlertLevel(level, locale);
  const active = findActiveLevel(alerts.data?.items ?? [], setupId, analysisId, level);

  if (active) {
    return (
      <span key="active" className="inline-flex flex-col gap-1">
        <span className="inline-flex items-center gap-1.5 tabular-nums text-[11px] text-[var(--text-secondary)]">
          <BellRing className="h-3.5 w-3.5 text-[var(--accent-green)]" />
          <span>{p.alertActive.replace('{price}', price)}</span>
        </span>
        <NearNote near={active.near} />
      </span>
    );
  }

  const onClick = () => {
    track('pending_alert_clicked', { surface, kind });
    create.mutate(
      { analysisId, label, level },
      {
        onSuccess: () => toast({ title: a.created.replace('{level}', price) }),
        onError: (error) => {
          const code = error instanceof APIError ? error.code : undefined;
          const status = error instanceof APIError ? error.status : 0;
          if (status === 402) toast({ title: p.alertPaused });
          else if (code === 'alert_limit' || code === 'alert_setup_limit' || code === 'setup_limit') toast({ title: a.limitDesc });
          else if (code === 'alert_level_out_of_range' || code === 'alert_level_at_price' || code === 'alert_level_mismatch') {
            toast({ title: a.invalidLevel, variant: 'destructive' });
          } else toast({ title: a.failed, variant: 'destructive' });
        },
      },
    );
  };

  return (
    <button
      key="create"
      type="button"
      onClick={onClick}
      disabled={create.isPending}
      className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-[var(--border-default)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-60"
    >
      <BellPlus className="h-3.5 w-3.5" />
      <span>{p.alertMe.replace('{price}', price)}</span>
    </button>
  );
}

/** "Plan if price reaches X": condicional, nunca ordem executada. Sem geometria valida, nada. */
function useConditionalPlan() {
  const { t, language } = useLanguage();
  const p = t.pending;
  return (direction: WatchSummary['direction'], plan: WatchSummary['plan'], price: (v: number) => string) =>
    plan
      ? (
          <PriceTemplate
            template={p.planIf
              .replace('{side}', direction === 'long' ? p.sideBuy : p.sideSell)
              .replace('{r}', formatNumber(plan.tp1R, language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }))}
            prices={{
              level: { value: plan.entry, text: price(plan.entry) },
              stop: { value: plan.stopLoss, text: price(plan.stopLoss) },
              target: { value: plan.takeProfit1, text: price(plan.takeProfit1) },
            }}
          />
        )
      : null;
}

/**
 * A direcao do plano condicional ("Compra no recuo"), na cor do lado mais clara,
 * com a zona de entrada embaixo e, enquanto espera, o que fazer. Sem niveis: so "Aguardar".
 */
export function WatchPlanHeadline({
  label,
  zone,
  waiting,
  price,
  className = 'text-sm',
}: {
  label: WatchPlanLabel;
  zone?: { low: number; high: number } | null;
  waiting: boolean;
  price: (v: number) => string;
  className?: string;
}) {
  const { t } = useLanguage();
  const p = t.pending;
  const zoneText = !zone ? null : zone.low === zone.high ? price(zone.low) : t.analysis.result.watch.zoneRange.replace('{low}', price(zone.low)).replace('{high}', price(zone.high));
  return (
    <span data-testid="watch-plan-label" data-label={label} className="flex flex-col gap-0.5">
      <span key={label} className={`font-semibold ${className}`} style={{ color: WATCH_LABEL_COLOR[label] }}>{p.planLabel[label]}</span>
      {label !== 'wait' && zoneText ? <span key="zone" data-testid="watch-plan-zone" className="tabular-nums text-xs text-[var(--text-secondary)]">{p.planZone.replace('{zone}', zoneText)}</span> : null}
      {label !== 'wait' && waiting ? <span key="wait" data-testid="watch-plan-wait" className="text-xs text-[var(--text-secondary)]">{p.planWaitZone}</span> : null}
    </span>
  );
}

/**
 * Plano aberto no topo do resultado: "Espere o preco chegar na zona" enquanto
 * espera e o status. null = sem resumo do servidor: so a frase de esperar.
 */
export function WatchOpenStatus({ status }: { status: WatchPlanStatus | null }) {
  const { t } = useLanguage();
  const p = t.pending;
  return (
    <>
      {status === null || status === 'waiting' ? <span key="wait" data-testid="watch-plan-wait" className="text-[var(--panel-muted)]">{p.planWaitZone}</span> : null}
      {status ? (
        <span key={status} data-testid="watch-plan-status" data-status={status} className={`mt-1 w-fit rounded-lg border px-2 py-0.5 text-[11px] ${WATCH_TONE_CLASSES[watchStatusTone(status)]}`}>{p.planStatus[status]}</span>
      ) : null}
    </>
  );
}

/** Na conta logada: "Plano ativo" quando o alerta do nivel deste WATCH ja disparou. */
export function WatchOpenStatusLive({ analysisId, watch, now }: { analysisId: string; watch: WatchSummary; now: number }) {
  const alerts = useSetupAlerts(isWatchOpen(watch, now));
  const active = (alerts.data?.items ?? []).some((a) => a.analysisId === analysisId && a.status === 'triggered');
  return <WatchOpenStatus status={watchPlanStatus(watch, now, active)} />;
}

/** Status do plano: aberto (esperando o preco ou ativo) ou o que o rastreador gravou no fim. */
export function WatchVerdict({ watch, status, caption = true, alignEnd = false }: { watch: WatchSummary; status: WatchPlanStatus; caption?: boolean; alignEnd?: boolean }) {
  const { t, language } = useLanguage();
  const p = t.pending;
  const label = status === 'target' && watch.targetR
    ? p.planStatus.targetR.replace('{r}', `+${formatNumber(watch.targetR, language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })}`)
    : p.planStatus[status];
  const tone = watchStatusTone(status);
  const open = status === 'waiting' || status === 'active';
  return (
    <div data-testid="watch-outcome" data-tone={tone} data-status={status} data-outcome={watch.outcome} className={`flex flex-col gap-1 ${alignEnd ? 'sm:items-end' : 'items-start'}`}>
      {caption && !open ? <span key="caption" className="tabular-nums text-xs text-[var(--text-tertiary)]">{p.marketDid}</span> : null}
      <span key={status} className={`w-fit rounded-lg border px-2.5 py-1 tabular-nums text-[11px] ${WATCH_TONE_CLASSES[tone]}`}>{label}</span>
    </div>
  );
}

/**
 * O WATCH como item pendente: direcao e nivel, invalidacao, validade com o
 * tempo que falta e, depois da janela, o desfecho que o rastreador gravou.
 */
export function WatchPending({
  analysisId,
  watch,
  surface,
  alerts = true,
  now: fixedNow,
  waitingFor,
  alignEnd = false,
  symbol,
  caption = true,
}: {
  analysisId: string;
  watch: WatchSummary;
  surface: Surface;
  /** false: so a leitura, sem o botao (demo, exemplo). */
  alerts?: boolean;
  now?: number;
  waitingFor?: string | null;
  /** Coluna da direita (My Trades): alinha a direita a partir do sm. */
  alignEnd?: boolean;
  /** Ativo, para a unidade do preco (indice sem "$"). */
  symbol?: string | null;
  /** false: o bloco em volta ja diz que e o que o mercado fez. */
  caption?: boolean;
}) {
  const { t, language } = useLanguage();
  const p = t.pending;
  const locale = DATE_LOCALES[language] ?? 'en-US';
  const price = (v: number) => (symbol ? formatAssetPrice(v, symbol, locale) : formatAlertLevel(v, locale));
  const conditionalPlan = useConditionalPlan()(watch.direction, watch.plan, price);
  const now = useExpiryClock(Date.parse(watch.expiresAt ?? ''), fixedNow);
  const open = isWatchOpen(watch, now);
  const left = watch.expiresAt ? Date.parse(watch.expiresAt) - now : null;
  const validity = open && left !== null
    ? p.validLeft.replace('{n}', String(watch.validForCandles)).replace('{time}', formatTimeLeft(left, locale))
    : watch.outcome === 'pending' && watch.expiresAt === null
      ? p.validFor.replace('{n}', String(watch.validForCandles))
      : null;
  const status = watchPlanStatus(watch, now);
  // Janela fechada: so a direcao e o desfecho, sem mandar esperar algo que ja passou.
  const closed = status !== 'waiting';
  const label = watchSummaryLabel(watch);

  // Sem niveis gravados: so "Aguardar" (e o alerta de preco no nivel, enquanto vale).
  if (label === 'wait') {
    return (
      <div data-testid="watch-pending" data-outcome={watch.outcome} className={`flex flex-col gap-1.5 ${alignEnd ? 'sm:items-end sm:text-right' : ''}`}>
        <WatchPlanHeadline label="wait" waiting={false} price={price} />
        {alerts && open && watch.alertAvailable ? (
          <AlertLevelButton analysisId={analysisId} setupId={watch.setupId} level={watch.level} label="entry" surface={surface} kind="watch" />
        ) : null}
      </div>
    );
  }

  return (
    <div data-testid="watch-pending" data-outcome={watch.outcome} className={`flex flex-col gap-1.5 ${alignEnd ? 'sm:items-end sm:text-right' : ''}`}>
      <WatchPlanHeadline label={label} zone={watch.zone ?? { low: watch.level, high: watch.level }} waiting={!closed} price={price} />
      <WatchVerdict key="verdict" watch={watch} status={status} caption={caption} alignEnd={alignEnd} />
      {!closed && conditionalPlan && <p data-testid="conditional-plan" className="tabular-nums text-[11px] text-[var(--text-primary)]">{conditionalPlan}</p>}
      {!closed && waitingFor && <p className="text-xs text-[var(--text-secondary)]">{waitingFor}</p>}
      {!closed && <p className="tabular-nums text-[11px] text-[var(--text-secondary)]">
        <PriceTemplate template={p.invalidation} prices={{ price: { value: watch.invalidation, text: price(watch.invalidation) } }} />
        {validity ? <span key="validity">{` · ${validity}`}</span> : null}
      </p>}
      {alerts && open && watch.alertAvailable ? (
        <AlertLevelButton analysisId={analysisId} setupId={watch.setupId} level={watch.level} label="entry" surface={surface} kind="watch" />
      ) : null}
    </div>
  );
}

/** Alerta de um toque num nivel da analise; so aparece quando o alerta esta disponivel para a conta. */
export function MapAlertButton({ analysisId, level, format }: { analysisId: string; level: number; format: (value: number) => string }) {
  const options = useAlertOptions(analysisId);
  if (!options.data?.available || options.isError) return null;
  return <AlertLevelButton analysisId={analysisId} setupId={options.data.setupId} level={level} label="custom" surface="result" kind="level_map" format={format} />;
}

/** So promete o aviso quando o alerta existe de verdade. */
function AiLevelAlertNote({ analysisId, level }: { analysisId: string; level: number }) {
  const { t } = useLanguage();
  const options = useAlertOptions(analysisId);
  const alerts = useSetupAlerts(true);
  if (!hasActiveLevel(alerts.data?.items ?? [], options.data?.setupId, analysisId, level)) return null;
  return <span data-testid="ai-level-alert">{` ${t.pending.aiLevelAlert}`}</span>;
}

/** NO_TRADE com velas reais: os dois lados do preco, montados pelo codigo. Nao e sinal. */
export function LevelMapCard({
  levelMap,
  aiLevel = null,
  analysisId,
  alerts,
  formatPrice,
}: {
  levelMap: LevelMap | null;
  aiLevel?: AiLevel | null;
  analysisId: string | null;
  alerts: boolean;
  formatPrice: (value: number | null) => string;
}) {
  const { t, language } = useLanguage();
  const p = t.pending;
  // "$78,310.00" (e o milhar com espaco de alguns idiomas) nunca quebra.
  const price = (v: number) => formatPrice(v).replace(/ /g, '\u00a0');
  const line = (side: LevelMapSide, up: boolean) =>
    side.next !== null && side.nextAtr !== null
      ? (up ? p.above : p.below)
          .replace('{level}', price(side.level))
          .replace('{next}', price(side.next))
          .replace('{n}', formatNumber(Math.round(side.nextAtr * 10) / 10, language, { minimumFractionDigits: 1, maximumFractionDigits: 1 }))
      : (up ? p.aboveEdge : p.belowEdge).replace('{level}', price(side.level));
  const sides: Array<{ key: 'above' | 'below'; side: LevelMapSide; up: boolean }> = [];
  if (levelMap?.above) sides.push({ key: 'above', side: levelMap.above, up: true });
  if (levelMap?.below) sides.push({ key: 'below', side: levelMap.below, up: false });

  return (
    <section data-testid="level-map" className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-overlay)] p-4">
      <h4 className="tabular-nums text-xs font-medium text-[var(--text-secondary)]">{p.levelMapTitle}</h4>
      <ul className="mt-2 flex flex-col gap-3">
        {aiLevel ? (
          <li key="ai" data-testid="ai-level" className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <div className="min-w-0">
              {aiLevel.direction ? (
                <>
                  <p className="tabular-nums text-xs font-medium text-[var(--text-secondary)]">{p.aiLevelLabel}</p>
                  <p className="mt-0.5 text-sm leading-relaxed text-[var(--text-primary)]">
                    <span><PriceTemplate template={aiLevel.direction === 'long' ? p.aiLevelBuy : p.aiLevelSell} prices={{ price: { value: aiLevel.price, text: price(aiLevel.price) } }} /></span>
                    {alerts && analysisId ? <AiLevelAlertNote analysisId={analysisId} level={aiLevel.price} /> : null}
                  </p>
                </>
              ) : (
                <>
                  <p className="tabular-nums text-sm text-[var(--text-primary)]"><PriceTemplate template={p.aiLevel} prices={{ price: { value: aiLevel.price, text: price(aiLevel.price) } }} /></p>
                  <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">{p.aiLevelNote}</p>
                </>
              )}
            </div>
            {alerts && analysisId ? (
              <MapAlertButton analysisId={analysisId} level={aiLevel.price} format={price} />
            ) : null}
          </li>
        ) : null}
        {sides.map(({ key, side, up }) => (
          <li key={key} className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <p className="tabular-nums text-sm text-[var(--text-primary)]">{line(side, up)}</p>
            {alerts && analysisId ? (
              <MapAlertButton analysisId={analysisId} level={side.level} format={price} />
            ) : null}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">{p.levelMapNote}</p>
    </section>
  );
}

/** Valida o campo gravado: analise antiga (sem o campo) ou campo estranho nao mostra nada. */
export function readZoneScenarios(value: unknown): ZoneScenarios | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<ZoneScenarios>;
  const zones = Array.isArray(v.zones)
    ? v.zones.filter((z): z is StrongZone => !!z && Number.isFinite(z.low) && Number.isFinite(z.high) && typeof z.what === 'string' && (z.side === 'above' || z.side === 'below' || z.side === 'at'))
    : [];
  const n = v.nearest;
  const nearest = zones.length && n && typeof n.reaction === 'string' && typeof n.breakout === 'string' && (n.plan === 'behind' || n.plan === 'ahead' || n.plan === 'none') ? n : null;
  const needsHigherTimeframe = v.needsHigherTimeframe === true;
  return zones.length || needsHigherTimeframe ? { zones, nearest, needsHigherTimeframe } : null;
}

export type ZonePlanLevels = { entry: number; stop: number; tp1: number };
type ZonePlanKey = `${'behind' | 'ahead' | 'none'}${'Reaction' | 'Breakout'}` | 'stopHit' | 'targetHit';

/**
 * Texto "Com o plano atual" (19/12/2026): o lado da zona nao basta. Zona inteira
 * alem do stop = o stop ja foi atingido antes; zona inteira alem do alvo 1 = o
 * alvo ja foi atingido. Entre os dois, vale o texto gravado. So tela: a decisao
 * e o que e gravado nao mudam.
 */
export function zonePlanKey(key: 'reaction' | 'breakout', plan: 'behind' | 'ahead' | 'none', zone: StrongZone | null | undefined, levels: ZonePlanLevels | null | undefined): ZonePlanKey {
  if (plan !== 'none' && zone && levels && levels.entry !== levels.stop) {
    const long = levels.stop < levels.entry;
    if (long ? zone.high <= levels.stop : zone.low >= levels.stop) return 'stopHit';
    if (long ? zone.low >= levels.tp1 : zone.high <= levels.tp1) return 'targetHit';
  }
  return `${plan}${key === 'reaction' ? 'Reaction' : 'Breakout'}`;
}

/** Zonas fortes e "Se chegar na zona" (18/12/2026): so texto por cima da decisao, sem acao. */
export function StrongZonesCard({ data, formatPrice, levels }: { data: ZoneScenarios; formatPrice: (value: number) => string; levels?: ZonePlanLevels | null }) {
  const { t } = useLanguage();
  const z = t.zones;
  const price = (v: number) => formatPrice(v).replace(/ /g, '\u00a0');
  const range = (zone: StrongZone) => (zone.low === zone.high ? price(zone.low) : z.range.replace('{low}', price(zone.low)).replace('{high}', price(zone.high)));
  const first = data.zones[0];
  const nearest = data.nearest;
  const planKey = (key: 'reaction' | 'breakout') => zonePlanKey(key, nearest?.plan ?? 'none', first, levels);
  const scenario = (key: 'reaction' | 'breakout', text: string) => (
    <div key={key} data-testid={`zone-${key}`} className="rounded-xl bg-[var(--fill-2)] p-3">
      <p className="text-[13px] font-semibold text-[var(--text-primary)]">{z[key]}</p>
      <p className="mt-1 text-[13px] leading-relaxed text-[var(--text-secondary)]">
        <span key="label" className="font-medium text-[var(--text-primary)]">{z.confirms}</span>
        <span key="text">{` ${text}`}</span>
      </p>
      <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">
        <span key="label" className="font-medium text-[var(--text-primary)]">{z.planLabel}</span>
        <span key={planKey(key)}>{` ${z.plan[planKey(key)]}`}</span>
      </p>
    </div>
  );
  return (
    <section data-testid="strong-zones" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-[18px]">
      {data.zones.length ? (
        <div key="zones">
          <h3 className="text-[11px] font-medium text-[var(--text-secondary)]">{z.title}</h3>
          <ul className="mt-2 flex flex-col gap-2">
            {data.zones.map((zone) => (
              <li key={`${zone.low}-${zone.high}`} data-testid="strong-zone" className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-3">
                <span className="whitespace-nowrap tabular-nums text-sm font-semibold text-[var(--text-primary)]">{range(zone)}</span>
                <span className="text-sm leading-relaxed text-[var(--text-secondary)]">
                  <span key="what">{zone.what}</span>
                  <span key="side" className="text-[var(--text-faint)]">{` · ${z.side[zone.side]}`}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {first && nearest ? (
        <div key="nearest" data-testid="zone-scenarios" className="mt-3.5 border-t border-[var(--border-subtle)] pt-3.5">
          <h3 className="tabular-nums text-[11px] font-medium text-[var(--text-secondary)]">{z.ifReaches.replace('{zone}', range(first))}</h3>
          <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
            {scenario('reaction', nearest.reaction)}
            {scenario('breakout', nearest.breakout)}
          </div>
        </div>
      ) : null}
      {data.needsHigherTimeframe ? (
        <p key="htf" data-testid="zone-needs-htf" className={`${data.zones.length ? 'mt-3' : ''} text-[13px] leading-relaxed text-[var(--text-secondary)]`}>{z.needsHtf}</p>
      ) : null}
      {data.zones.length ? <p key="note" className="mt-3 text-xs leading-relaxed text-[var(--text-faint)]">{z.note}</p> : null}
    </section>
  );
}
