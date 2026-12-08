import { interpolate } from '@/lib/i18n';
import { useEffect, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check, Loader2, Lock } from 'lucide-react';
import { useLocalPrices } from '@/hooks/useFoundingOffer';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { track } from '@/lib/analytics';
import UpgradeVideo from './UpgradeVideo';
import { useTestimonials } from '@/lib/ratings';

/**
 * Onde o paywall apareceu. Vai em todo evento (`upgrade_cta_viewed`,
 * `upgrade_cta_clicked`, `upgrade_clicked`, `checkout_started`) para o funil
 * separar "acabou a analise gratis" de "quis abrir o diario".
 */
export type PaywallSurface = 'new_analysis' | 'trades' | 'journal' | 'history' | 'setups' | 'alerts' | 'watching';

interface PaywallProps {
  surface: PaywallSurface;
  /**
   * Checkout do semanal (US$ 7,99, 25 Ticks), o botao PRINCIPAL desde
   * 05/10/2026: em 14 dias, 13 abriram o checkout e 1 pagou, quase todos de
   * paises onde US$ 29 de uma vez pesa e o cartao recusa.
   */
  onWeekly: () => void;
  /** Checkout do mensal. */
  onMonthly: () => void;
  /** True enquanto a sessão de checkout está sendo criada (cold start pode demorar). */
  unlockPending?: boolean;
  /** Planos dentro do painel (o anual mora la). */
  plansHref: string;
  /** O que continua aberto para leitura (ex.: as 3 ultimas analises). */
  children?: ReactNode;
  /**
   * Trial de 3 dias: `daily_limit` = acabou a cota de hoje ("volte amanha ou
   * assine"); `trial_ended` = o trial acabou (modo leitura). Ausente = regra antiga.
   */
  variant?: 'daily_limit' | 'trial_ended';
  /** Surface `alerts`: o ativo real do alerta pausado ("Your XAUUSD alert is paused"). */
  symbol?: string | null;
  /**
   * Limite diario do trial com alertas ativos: diz que eles continuam ligados,
   * e so fala do e-mail com a chave EMAIL_SETUP_ALERTS ligada.
   */
  alertsOn?: 'email' | 'screen' | null;
}

/**
 * Paywall UNICO do painel (05/10/2026): nova analise, My Trades, diario e
 * historico usam este componente, cada um com a sua `surface`. Antes so a nova
 * analise tinha paywall, com texto fixo em ingles.
 *
 * O preview e ESTATICO e borrado: NAO roda a IA. Por isso o texto nunca pode
 * dizer que existe uma analise pronta deste grafico (dizia "Your read is ready"
 * ate 29/09, e nenhuma analise rodava). O rotulo diz o que e: o formato da
 * leitura que o assinante recebe.
 */
const Paywall = ({ surface, onWeekly, onMonthly, unlockPending = false, plansHref, children, variant, symbol, alertsOn }: PaywallProps) => {
  const { t, language } = useLanguage();
  const p = t.paywall;
  // Uma frase real de assinante, so com 2+ depoimentos publicados (com licenca).
  const quote = useTestimonials()[0];
  // Moeda da pessoa (13/11/2026): o checkout do painel cobra nesta mesma.
  const local = useLocalPrices(language);

  useEffect(() => {
    track('upgrade_cta_viewed', { source: 'paywall', surface, ...(variant ? { trial: variant } : {}) });
  }, [surface, variant]);

  const title =
    surface === 'alerts'
      ? p.titleAlerts.replace('{symbol}', symbol || 'Tickrify')
      : variant === 'daily_limit'
        ? p.titleDailyLimit
        : variant === 'trial_ended' && surface === 'new_analysis'
          ? p.titleTrialEnded
          : surface === 'new_analysis'
            ? p.titleNewAnalysis
            : p.titleArea;
  const areaDescription: Record<PaywallSurface, string> = {
    new_analysis: p.descNewAnalysis,
    trades: p.descTrades,
    journal: p.descJournal,
    history: p.descHistory,
    setups: p.descSetups,
    watching: p.descWatching,
    alerts: p.descAlerts,
  };
  const dailyLimitDescription =
    alertsOn === 'email' ? p.descDailyLimitAlertsEmail : alertsOn === 'screen' ? p.descDailyLimitAlerts : p.descDailyLimit;
  const description =
    surface === 'alerts'
      ? p.descAlerts
      : variant === 'daily_limit'
        ? dailyLimitDescription
        : variant === 'trial_ended' && surface === 'new_analysis'
          ? p.descTrialEnded
          : variant === 'trial_ended' && surface === 'trades'
            ? p.descTradesTrial
            : areaDescription[surface];
  const preview: Array<{ label: string; value: string }> = [
    { label: p.previewScenario, value: '•••••••' },
    { label: p.previewEntry, value: '$ 4,261.40' },
    { label: p.previewStop, value: '$ 4,240.00' },
    { label: p.previewTp1, value: '$ 4,300.00' },
    { label: p.previewTp2, value: '$ 4,320.00' },
    { label: p.previewRr, value: '1.8 : 1' },
  ];

  return (
    <div className="flex flex-col gap-3.5 lg:flex-row lg:items-start">
      {/* Coluna da compra: primeiro no celular, a direita no computador. */}
      <div className="flex min-w-0 flex-col gap-3 lg:order-2 lg:w-[380px] lg:shrink-0">
        <div className="flex flex-col gap-3.5 rounded-[22px] bg-[var(--panel-bg)] p-6 text-[var(--panel-fg)] shadow-[inset_0_0_0_1px_var(--panel-ring)]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-base font-bold">Tickrify</span>
            <Lock className="h-4 w-4 text-[var(--panel-muted)]" aria-hidden="true" />
          </div>
          <ul className="flex flex-col gap-2.5 text-sm leading-snug">
            {[p.benefit1, t.commercial.tickCosts, p.benefit2, p.benefit3, p.benefit4].map((benefit) => (
              <li key={benefit} className="flex items-start gap-2.5">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--on-panel-buy)]" />
                <span>{benefit}</span>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={onWeekly}
            disabled={unlockPending}
            className="mt-1 inline-flex items-center justify-center gap-2 rounded-[14px] bg-[var(--panel-fg)] px-5 py-3.5 text-[15px] font-semibold text-[var(--panel-bg)] transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {unlockPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>{p.opening}</span>
              </>
            ) : (
              <span>{interpolate(p.ctaWeekly, local.params)}</span>
            )}
          </button>
          <button
            type="button"
            onClick={onMonthly}
            disabled={unlockPending}
            className="inline-flex items-center justify-center rounded-[14px] border border-[var(--panel-ring)] px-5 py-3 text-sm font-semibold text-[var(--panel-fg)] shadow-[inset_0_0_0_1px_var(--panel-muted)] transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {interpolate(p.orMonthly, local.params)}
          </button>
          <Link
            to={plansHref}
            onClick={() => track('upgrade_cta_clicked', { source: 'paywall', surface, destination: 'plans' })}
            className="text-center text-[13px] text-[var(--panel-muted)] underline-offset-2 hover:text-[var(--panel-fg)] hover:underline"
          >
            {interpolate(p.allPlans, local.params)}
          </Link>
          <p className="text-[11px] leading-relaxed text-[var(--panel-muted)]">{interpolate(t.commercial.weeklyRenewal, local.params)}</p>
        </div>
        {quote ? (
          <p className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
            &ldquo;{quote.comment}&rdquo; · {[quote.displayName, quote.country].filter(Boolean).join(', ') || t.rating.subscriber}
          </p>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 md:p-[26px]">
          <span className="inline-flex items-center gap-2 rounded-full bg-[var(--fill-2)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)]">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            Tickrify
          </span>
          <h2 className="mt-3.5 max-w-[560px] text-[28px] font-bold leading-[1.05] tracking-[-0.05em] text-[var(--text-primary)] md:text-4xl">{title}</h2>
          <p className="mt-3 max-w-[600px] text-[15px] leading-relaxed text-[var(--text-secondary)]">{description}</p>
        </div>

        {/* Previa borrada (estatica): o que a analise traz. */}
        <div className="flex flex-wrap gap-[18px] rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-[18px]" aria-hidden="true">
          <div className="relative grid min-h-[200px] flex-[1_1_240px] place-items-center overflow-hidden rounded-2xl bg-[var(--media-bg)]">
            <span className="absolute left-3 top-3 rounded-[10px] bg-[var(--panel-bg)] px-2.5 py-1.5 text-xs font-semibold text-[var(--panel-fg)]">{p.yourChart}</span>
            <span className="grid h-12 w-12 place-items-center rounded-full bg-[var(--panel-bg)] text-[var(--panel-fg)] shadow-[inset_0_0_0_1px_var(--panel-ring)]">
              <Lock className="h-5 w-5" />
            </span>
          </div>
          <div className="pointer-events-none min-w-0 flex-[1_1_240px] select-none">
            <p className="text-sm font-bold text-[var(--text-primary)]">{p.includesTitle}</p>
            <div className="mt-1.5">
              {preview.map((r) => (
                <div key={r.label} className="flex justify-between gap-2.5 border-b border-[var(--border-subtle)] py-2 text-[13px]">
                  <span className="text-[var(--text-secondary)]">{r.label}</span>
                  <span className="font-semibold tabular-nums text-[var(--text-primary)]" style={{ filter: 'blur(5px)' }}>{r.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {children}

        <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 md:p-5">
          <UpgradeVideo surface="locked" caption={p.videoCaption} />
        </div>
      </div>
    </div>
  );
};

export default Paywall;
