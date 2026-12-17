import { interpolate } from '@/lib/i18n';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check, Lock, Play, Sparkles } from 'lucide-react';
import { useFounderOffer } from '@/hooks/useFoundingOffer';
import { LOCALES } from '@/lib/i18n';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { track } from '@/lib/analytics';
import UpgradeVideo from './UpgradeVideo';
import { useTestimonials } from '@/lib/ratings';
import { PlanCardGrid } from '@/components/pricing/PricingCards';
import type { BillingCycle } from '@/lib/stripe';

/**
 * Onde o paywall apareceu. Vai em todo evento (`upgrade_cta_viewed`,
 * `upgrade_cta_clicked`, `upgrade_clicked`, `checkout_started`) para o funil
 * separar "acabou a analise gratis" de "quis abrir o diario".
 */
export type PaywallSurface = 'new_analysis' | 'trades' | 'journal' | 'history' | 'setups' | 'alerts' | 'watching' | 'market_chat';

interface PaywallProps {
  surface: PaywallSurface;
  /**
   * Checkout do ciclo escolhido num dos tres cartoes. Desde 17/12/2026 o
   * mensal e o botao principal ("Recommended"); o semanal fica de ancora.
   */
  onCheckout: (cycle: BillingCycle) => void;
  /** True enquanto a sessão de checkout está sendo criada (cold start pode demorar). */
  unlockPending?: boolean;
  /** Planos dentro do painel (oferta de Natal e codigo de parceiro). */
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
/** Codigo publico da oferta de Natal (o mesmo dos Planos). */
const FOUNDER_PUBLIC_CODE = 'CHRISTMAS';

const Paywall = ({ surface, onCheckout, unlockPending = false, plansHref, children, variant, symbol, alertsOn }: PaywallProps) => {
  const { t, language } = useLanguage();
  const p = t.paywall;
  // Uma frase real de assinante, so com 2+ depoimentos publicados (com licenca).
  const quote = useTestimonials()[0];
  // Cartao clicado: o spinner aparece so nele enquanto o checkout abre.
  const [chosen, setChosen] = useState<BillingCycle | null>(null);
  // Oferta de Natal (Paywall.dc.html, 10/12/2026): so enquanto o servidor diz que vale; leva aos Planos.
  const founder = useFounderOffer(FOUNDER_PUBLIC_CODE);
  const [videoOpen, setVideoOpen] = useState(false);

  useEffect(() => {
    track('upgrade_cta_viewed', { source: 'paywall', surface, ...(variant ? { trial: variant } : {}) });
  }, [surface, variant]);

  // Market chat so mostra o Paywall depois das 3 perguntas gratis: texto proprio, nunca o do limite do trial.
  const title =
    surface === 'alerts'
      ? p.titleAlerts.replace('{symbol}', symbol || 'Tickrify')
      : surface === 'market_chat'
        ? p.titleMarketChat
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
    market_chat: p.descMarketChat,
  };
  const dailyLimitDescription =
    alertsOn === 'email' ? p.descDailyLimitAlertsEmail : alertsOn === 'screen' ? p.descDailyLimitAlerts : p.descDailyLimit;
  const description =
    surface === 'alerts' || surface === 'market_chat'
      ? areaDescription[surface]
      : variant === 'daily_limit'
        ? dailyLimitDescription
        : variant === 'trial_ended' && surface === 'new_analysis'
          ? p.descTrialEnded
          : variant === 'trial_ended' && surface === 'trades'
            ? p.descTradesTrial
            : areaDescription[surface];
  // Sem numero de exemplo: os valores sao barras borradas (o formato, nunca um preco).
  const preview: Array<{ label: string; width: string; tone: string }> = [
    { label: p.previewScenario, width: '34px', tone: 'var(--fill-5)' },
    { label: p.previewEntry, width: '58px', tone: 'var(--fill-5)' },
    { label: p.previewStop, width: '54px', tone: 'var(--signal-sell)' },
    { label: p.previewTp1, width: '56px', tone: 'var(--signal-buy)' },
    { label: p.previewTp2, width: '56px', tone: 'var(--signal-buy)' },
    { label: p.previewRr, width: '30px', tone: 'var(--fill-5)' },
  ];

  const founderLink = founder ? (
    <Link
      to={`${plansHref}?offer=${FOUNDER_PUBLIC_CODE}`}
      onClick={() => track('upgrade_cta_clicked', { source: 'paywall', surface, destination: 'plans', offer: 'founder' })}
      className="block rounded-[18px] border-[1.5px] border-[var(--tone-info-1)] bg-[var(--bg-card)] px-4 py-3.5 text-[13px] leading-relaxed text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-1)]"
    >
      <span className="font-semibold">{t.pricingChrome.founderEyebrow}</span>
      {`: $${founder.priceUsd}${t.pricingChrome.perMonth} · ${t.pricingChrome.founderSub}.`}
      {founder.expiresAt ? (
        <span className="block text-xs text-[var(--text-secondary)]">
          {interpolate(t.pricingChrome.founderUntil, {
            date: new Date(founder.expiresAt * 1000).toLocaleDateString(LOCALES[language], { month: 'long', day: 'numeric' }),
          })}
        </span>
      ) : null}
    </Link>
  ) : null;

  return (
    <div className="flex flex-col gap-3.5">
      <div className="relative overflow-hidden rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 md:p-[26px]">
        <span aria-hidden="true" className="pointer-events-none absolute -right-24 -top-32 h-[340px] w-[340px] rounded-full bg-[radial-gradient(circle,rgba(46,230,107,.10),rgba(0,102,255,.06)_45%,transparent_70%)]" />
        <span className="relative inline-flex items-center gap-2 rounded-full bg-[var(--fill-2)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)]">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          Tickrify
        </span>
        <h2 className="relative mt-3.5 max-w-[640px] text-[28px] font-bold leading-[1.05] tracking-[-0.05em] text-[var(--text-primary)] md:text-4xl">{title}</h2>
        <p className="relative mt-3 max-w-[640px] text-[15px] leading-relaxed text-[var(--text-secondary)]">{description}</p>
      </div>

      {/* Tres cartoes (17/12/2026): semanal, mensal recomendado no meio, anual. */}
      <PlanCardGrid
        variant="app"
        source="paywall"
        surface={surface}
        onSelect={(cycle) => {
          setChosen(cycle);
          onCheckout(cycle);
        }}
        busy={unlockPending ? chosen : null}
        disabled={unlockPending}
      />
      {founderLink}

      <div className="flex flex-col gap-3.5 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-col gap-3 lg:order-2 lg:w-[380px] lg:shrink-0">
          <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
            <p className="text-sm font-bold text-[var(--text-primary)]">{t.planCards.everyPlan}</p>
            <ul className="mt-2.5 flex flex-col gap-2 text-sm leading-snug text-[var(--text-primary)]">
              {[p.benefit2, p.benefit3].map((benefit) => (
                <li key={benefit} className="flex items-start gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--signal-buy)]" aria-hidden="true" />
                  <span>{benefit}</span>
                </li>
              ))}
            </ul>
          </div>
          {/* Video do assinante: o card do modelo abre o mesmo filme de antes. */}
          <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5">
            {videoOpen ? (
              <UpgradeVideo key="video" surface="locked" caption={p.videoCaption} />
            ) : (
              <button key="cta" type="button" onClick={() => setVideoOpen(true)} className="flex w-full items-center gap-3 text-left">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[12px] bg-[var(--fill-2)] text-[var(--text-primary)]">
                  <Play className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="text-xs leading-relaxed text-[var(--text-secondary)]">{p.videoCaption}</span>
              </button>
            )}
          </div>
          {quote ? (
            <p className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              &ldquo;{quote.comment}&rdquo; · {[quote.displayName, quote.country].filter(Boolean).join(', ') || t.rating.subscriber}
            </p>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {/* Previa borrada (estatica): o que a analise traz. */}
          <div className="flex flex-wrap gap-[18px] rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-[18px]" aria-hidden="true">
            <div className="relative grid min-h-[200px] flex-[1_1_240px] place-items-center overflow-hidden rounded-2xl bg-[var(--media-bg)]">
              {/* Desenho, nao dado: so a forma de um grafico atras do cadeado. */}
              <svg viewBox="0 0 300 200" preserveAspectRatio="none" className="absolute inset-0 h-full w-full opacity-60">
                <polyline points="0,170 30,150 55,160 85,120 110,135 140,100 165,112 195,80 220,92 250,60 300,40" fill="none" stroke="var(--panel-muted)" strokeWidth="2.5" />
              </svg>
              <span className="absolute left-3 top-3 rounded-[10px] bg-[var(--panel-bg)] px-2.5 py-1.5 text-xs font-semibold text-[var(--panel-fg)]">{p.yourChart}</span>
              <span className="relative inline-flex items-center gap-2 rounded-full bg-[var(--panel-bg)] px-3.5 py-2 text-xs font-semibold text-[var(--panel-fg)] shadow-[inset_0_0_0_1px_var(--panel-ring)]">
                <Lock className="h-3.5 w-3.5" />
                {p.unlocks}
              </span>
            </div>
            <div className="pointer-events-none min-w-0 flex-[1_1_240px] select-none">
              <p className="text-sm font-bold text-[var(--text-primary)]">{p.includesTitle}</p>
              <div className="mt-1.5">
                {preview.map((r) => (
                  <div key={r.label} className="flex items-center justify-between gap-2.5 border-b border-[var(--border-subtle)] py-2 text-[13px]">
                    <span className="text-[var(--text-secondary)]">{r.label}</span>
                    <span className="h-3 rounded-full" style={{ width: r.width, background: r.tone, filter: 'blur(3px)', opacity: 0.8 }} />
                  </div>
                ))}
              </div>
            </div>
          </div>

          {children}
        </div>
      </div>
    </div>
  );
};

export default Paywall;
