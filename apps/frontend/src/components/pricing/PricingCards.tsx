import { errorText } from '@/lib/i18n/messages';
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { CheckoutError, createCheckoutSession, getCheckoutStatus, getSubscription, type BillingCycle, type Currency, type PlanType } from "../../lib/stripe";
import { Link } from "react-router-dom";
import { Check as CheckIcon } from "lucide-react";
import { buildApiUrl, warmupPaymentsApi } from "../../lib/api";
import { getReferralCoupon, isAffiliateCode, saveReferralCoupon } from "../../lib/attribution";
import { track } from "../../lib/analytics";
import { useToast } from "../../hooks/use-toast";
import { useFounderOffer, useLocalPrices } from "@/hooks/useFoundingOffer";
import { interpolate, LOCALES, type Language, type Translations } from "@/lib/i18n";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import {
  FOUNDER_CODE_PATTERN,
  authUrlForCheckout,
  clearCheckoutIntent,
  loadCheckoutIntent,
  parseCheckoutIntent,
  saveCheckoutIntent,
  type CheckoutIntent,
  type CheckoutSource,
} from "@/lib/checkoutIntent";

const Check = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#2ee66b" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 6 9 17l-5-5" />
  </svg>
);


/**
 * Cupom de parceiro digitado no site. So identifica o afiliado: o servidor
 * valida o codigo aqui e de novo no checkout, e decide sozinho o desconto do
 * afiliado. Fica guardado e vai junto no pedido de checkout, inclusive depois
 * do login.
 */
function PartnerCode({ copy, dash = false }: { copy: Translations["pricingChrome"]; dash?: boolean }) {
  const [applied, setApplied] = useState<string | null>(() => getReferralCoupon());
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [status, setStatus] = useState<"idle" | "checking" | "invalid">("idle");

  const apply = async () => {
    const code = value.trim().toUpperCase();
    if (!isAffiliateCode(code)) {
      setStatus("invalid");
      return;
    }
    setStatus("checking");
    try {
      const res = await fetch(buildApiUrl("/api/affiliates/track"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, kind: "coupon" }),
      });
      const data = res.ok ? ((await res.json()) as { valid?: boolean }) : null;
      if (!data?.valid) {
        setStatus("invalid");
        return;
      }
      saveReferralCoupon(code);
      setApplied(code);
      setStatus("idle");
    } catch {
      setStatus("invalid");
    }
  };

  if (dash) {
    // Painel (Plans.dc.html): card com o campo sempre aberto; mesma validacao.
    return (
      <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
        <div className="text-sm font-semibold text-[var(--text-primary)]">{copy.partnerAsk}</div>
        {applied ? (
          <p className="mt-2 text-sm text-[var(--text-secondary)]">{interpolate(copy.partnerApplied, { code: applied })}</p>
        ) : (
          <div key="form">
            <div className="mt-3 flex gap-2">
              <input
                type="text"
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  setStatus("idle");
                }}
                maxLength={20}
                placeholder={copy.partnerPlaceholder}
                aria-label={copy.partnerAsk}
                className="h-11 min-w-0 flex-1 rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3 text-base uppercase text-[var(--text-primary)] outline-none placeholder:text-[var(--text-faint)]"
              />
              <button
                type="button"
                onClick={apply}
                disabled={status === "checking"}
                className="h-11 shrink-0 rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-card)] px-4 text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-60"
              >
                {copy.partnerApply}
              </button>
            </div>
            {status === "invalid" ? <p className="mt-2 text-xs text-[var(--signal-sell)]">{copy.partnerInvalid}</p> : null}
          </div>
        )}
      </div>
    );
  }
  if (applied) return <p className="site-note">{interpolate(copy.partnerApplied, { code: applied })}</p>;
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="site-note underline underline-offset-2">
        {copy.partnerAsk}
      </button>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <input
        type="text"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setStatus("idle");
        }}
        maxLength={20}
        aria-label={copy.partnerAsk}
        className="w-40 rounded-full border border-[var(--s-hair-2)] bg-white px-4 py-2 text-base uppercase text-[var(--s-ink)]"
      />
      <button type="button" onClick={apply} disabled={status === "checking"} className="site-btn site-btn-sm site-btn-primary">
        {copy.partnerApply}
      </button>
      {status === "invalid" ? <p className="site-note w-full">{copy.partnerInvalid}</p> : null}
    </div>
  );
}

type Plan = {
  id: "starter";
};

// PLANO ÚNICO. Os tiers Pro e Elite saíram da vitrine em 27/07/2026 — eles
// diferiam so em volume e o Starter era mais caro por analise que o pacote
// avulso. Os price IDs antigos continuam no backend para assinaturas legadas.
// O preco mostrado vem de `useLocalPrices` (moeda da pessoa, 13/11/2026).
const PLANS: Plan[] = [{ id: "starter" }];

const CYCLES_FROM_URL: readonly BillingCycle[] = ["weekly", "monthly", "yearly"];

function cycleFromUrl(): BillingCycle | null {
  if (typeof window === "undefined") return null;
  const value = new URLSearchParams(window.location.search).get("cycle");
  return (CYCLES_FROM_URL as readonly string[]).includes(value ?? "") ? (value as BillingCycle) : null;
}

/** Codigo publico da oferta Founding Member de Natal: o card aparece enquanto o servidor diz que ela vale. */
const FOUNDER_PUBLIC_CODE = "CHRISTMAS";

/** Codigo da oferta vindo do link (`?offer=CHRISTMAS`). */
function offerFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const value = (new URLSearchParams(window.location.search).get("offer") ?? "").trim().toUpperCase();
  return FOUNDER_CODE_PATTERN.test(value) ? value : null;
}

function formatOfferDate(seconds: number, lang: Language): string {
  return new Date(seconds * 1000).toLocaleDateString(LOCALES[lang], { month: "long", day: "numeric" });
}

/**
 * `layout="dash"`: a tela Planos do painel (Plans.dc.html). Mesmos precos,
 * checkout, oferta de Natal e codigo de parceiro da /pricing; so muda o desenho.
 */
export function PricingCards({ layout = "site" }: { layout?: "site" | "dash" } = {}) {
  const { getToken, isSignedIn, isLoaded } = useAuth();
  const { toast } = useToast();
  const { language, t } = useLanguage();
  const copy = t.pricingChrome;
  const planCopy = t.pricingPlan;
  const weeklyCopy = t.pricingWeekly;
  const local = useLocalPrices(language);
  // Oferta Founding Member de Natal: so existe com o codigo valido no link. Sem
  // codigo, ou com codigo vencido, a pagina fica exatamente como sempre foi.
  const [offerCode] = useState<string>(() => offerFromUrl() ?? FOUNDER_PUBLIC_CODE);
  const founder = useFounderOffer(offerCode);
  const founderActive = Boolean(founder);
  useEffect(() => {
    if (founderActive) track("founder_offer_viewed");
  }, [founderActive]);
  const [loadingPlan, setLoadingPlan] = useState<PlanType | null>(null);
  const [processingUpgrade, setProcessingUpgrade] = useState(false);
  // `?cycle=weekly` (link do e-mail do plano semanal) abre a pagina ja no
  // ciclo pedido e rola ate os cards: sem isso a pessoa caia no mensal e o
  // semanal ficava escondido abaixo da dobra.
  const [billingCycle, setBillingCycle] = useState<BillingCycle>(() => cycleFromUrl() ?? "monthly");
  const cycleRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (cycleFromUrl()) cycleRef.current?.scrollIntoView?.({ block: "start" });
  }, []);
  // Trava sincrona: o `loadingPlan` e estado e so vale no proximo render, entao
  // clique duplo ou o useEffect de retomada chegavam juntos e abriam duas
  // sessoes (visto na Stripe: pares no mesmo segundo).
  const checkoutInFlight = useRef(false);
  // Painel: ciclo da assinatura viva, para o selo "Current plan". So le.
  const [currentCycle, setCurrentCycle] = useState<BillingCycle | null>(null);
  useEffect(() => {
    if (layout !== "dash" || !isLoaded || !isSignedIn) return;
    let alive = true;
    void (async () => {
      try {
        const token = await getToken();
        if (!token) return;
        const sub = await getSubscription(token);
        const live = sub && "status" in sub && ["active", "trialing", "past_due"].includes(sub.status);
        if (alive && live && "billingCycle" in sub) setCurrentCycle(sub.billingCycle);
      } catch {
        // Sem leitura da assinatura a tela fica como a de quem nao assina.
      }
    })();
    return () => {
      alive = false;
    };
  }, [layout, isLoaded, isSignedIn, getToken]);

  // Voltar da Stripe pelo botao do navegador restaura a pagina do bfcache com
  // a trava ligada e o botao girando para sempre. Destrava nesse caso.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      checkoutInFlight.current = false;
      setLoadingPlan(null);
      setProcessingUpgrade(false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  // Volta da Stripe sem pagar (`cancel_url`). Fica nos cards, e nao numa
  // pagina, porque eles existem em dois lugares: os Planos do painel (destino
  // do cancel_url desde 05/10/2026) e a /pricing (sessoes abertas antes disso).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("canceled") !== "true") return;
    // Sem este evento o funil nao separava "abandonou no checkout" de "nunca chegou".
    track("checkout_canceled", { source: "stripe_cancel_url" });
    // Registro no servidor (log [funnel] + historico do usuario): sem isto,
    // "voltou da Stripe sem pagar" so existia para quem aceitou cookies.
    void getToken().then((token) => (token ? getCheckoutStatus(token, { outcome: "canceled" }) : null));
    toast({ title: copy.canceledTitle, description: copy.canceledDesc });
    const url = new URL(window.location.href);
    url.searchParams.delete("canceled");
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
    // So na montagem: a volta da Stripe e uma entrada nova na pagina.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Price ID sempre o USD (fronteira do servidor). A moeda COBRADA e
  // `local.currency`, a mesma que o card mostra.
  const currency: Currency = "usd";

  // Acorda a API de pagamentos assim que a página de planos monta, para que o
  // clique em "Get Pro" segundos depois não caia no cold start do Render.
  useEffect(() => {
    warmupPaymentsApi();
  }, []);

  const handleUpgrade = useCallback(
    async (
      planType: PlanType,
      options: { cycle?: BillingCycle; source?: CheckoutSource; resumed?: boolean; offer?: string } = {},
    ) => {
      const offer = options.offer;
      // A oferta fundador e so do mensal.
      const cycle = offer ? "monthly" : options.cycle ?? billingCycle;
      const source = options.source ?? "pricing";
      // INTENÇÃO de compra. `resumed` = voltou do login e seguiu sozinho; nao e
      // um segundo clique, entao nao conta outro upgrade_clicked.
      if (!options.resumed) {
        track('upgrade_clicked', { plan: planType, cycle, source, signedIn: Boolean(isSignedIn), ...(offer ? { offer: true } : {}) });
      }
      if (!isSignedIn) {
        // Login/cadastro devolve para /dashboard/plans?checkout=... e o efeito abaixo
        // retoma a compra. Antes ia para /sign-in sem destino e o Clerk
        // mandava todo mundo para o /dashboard: a intencao morria ali.
        const intent: CheckoutIntent = { plan: planType, cycle, source, ...(offer ? { offer } : {}) };
        saveCheckoutIntent(intent);
        window.location.href = authUrlForCheckout(intent);
        return;
      }

      if (checkoutInFlight.current) return;
      checkoutInFlight.current = true;
      // Com o redirect ja disparado a trava fica ligada: o navegador ainda leva
      // um instante para sair da pagina e o botao nao pode voltar a ser clicavel.
      let redirecting = false;

      try {
        setLoadingPlan(planType);
        const token = await getToken({ skipCache: true });
        if (!token) {
          track('checkout_failed', { source, plan: planType, code: 'no_token' });
          toast({
            title: copy.errorTitle,
            description: copy.tokenError,
            variant: "destructive",
          });
          return;
        }

        // Founding Member promete US$ 15: segue em USD (o servidor tambem forca).
        const chargeCurrency = offer ? "usd" : local.currency;
        const { url, sessionId } = await createCheckoutSession(planType, token, cycle, currency, source, offer, chargeCurrency);
        // Dispara SO com a URL da Stripe em maos: antes saia antes da chamada a
        // API e contava clique como checkout, inclusive quando a sessao falhava.
        track('checkout_started', {
          plan: planType,
          billingCycle: cycle,
          currency: chargeCurrency,
          ...(offer ? { offer: true } : {}),
          source,
          sessionId,
          resumedAfterAuth: Boolean(options.resumed),
        });
        clearCheckoutIntent();
        redirecting = true;
        window.location.href = url;
      } catch (error) {
        // Falhou: a intencao sai do storage para nao reabrir o checkout sozinha
        // na proxima visita. O botao continua na tela para tentar de novo.
        clearCheckoutIntent();
        const code = error instanceof CheckoutError ? error.code : undefined;
        track('checkout_failed', {
          source,
          plan: planType,
          resumedAfterAuth: Boolean(options.resumed),
          code: code ?? 'unknown',
          message: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
        });
        if (code === 'already_subscribed') {
          // O aviso vai junto para o painel: um toast aqui morria no
          // recarregamento da pagina e a pessoa via so o painel, sem saber por que.
          try {
            sessionStorage.setItem(
              "tickrify_flash",
              JSON.stringify({ title: copy.alreadySubscribedTitle, description: copy.alreadySubscribedDesc }),
            );
          } catch {
            toast({ title: copy.alreadySubscribedTitle, description: copy.alreadySubscribedDesc });
          }
          redirecting = true;
          window.location.href = "/dashboard/settings";
          return;
        }
        toast({
          title: copy.errorTitle,
          description:
            errorText(t, language, error, copy.checkoutError),
          variant: "destructive",
        });
      } finally {
        if (!redirecting) {
          checkoutInFlight.current = false;
          setLoadingPlan(null);
          setProcessingUpgrade(false);
        }
      }
    },
    [getToken, isSignedIn, toast, billingCycle, currency, local.currency, copy, t, language],
  );

  // Retomada depois do login/cadastro: a URL traz a intencao (caminho normal) e
  // o localStorage cobre quem chegou sem ela (One Tap, e-mail em outra aba).
  // Roda UMA vez por montagem, e so com o Clerk carregado e a sessao valida.
  const resumeAttempted = useRef(false);
  useEffect(() => {
    if (!isLoaded || !isSignedIn || resumeAttempted.current) return;
    const intent = parseCheckoutIntent(window.location.search) ?? loadCheckoutIntent();
    if (!intent) return;
    resumeAttempted.current = true;

    // Tira os parametros da barra: recarregar a pagina nao pode abrir outro
    // checkout, e o botao voltar da Stripe nao deve cair num loop.
    const url = new URL(window.location.href);
    ["checkout", "cycle", "source"].forEach((key) => url.searchParams.delete(key));
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);

    setBillingCycle(intent.cycle);
    setProcessingUpgrade(true);
    void handleUpgrade(intent.plan, { cycle: intent.cycle, source: intent.source, resumed: true, offer: intent.offer });
  }, [handleUpgrade, isLoaded, isSignedIn]);

  if (processingUpgrade) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <span className="site-spin" aria-hidden="true" />
        <p className="font-semibold">{copy.processingTitle}</p>
        <p className="site-note">{copy.processingSub}</p>
      </div>
    );
  }

  const plan = PLANS[0];
  const cardCopy = billingCycle === "weekly" ? weeklyCopy : billingCycle === "yearly"
    ? { ...planCopy, features: planCopy.features.slice(0, 3) }
    : planCopy;
  const renewalNote = interpolate(billingCycle === "yearly" ? copy.yearlyRenewal
    : billingCycle === "monthly" ? copy.monthlyRenewal : weeklyCopy.note, local.params);
  const perCycle = billingCycle === "weekly" ? copy.perWeek : billingCycle === "monthly" ? copy.perMonth : copy.perYear;
  const price = local.price(billingCycle);
  const cycles: { id: BillingCycle; label: string }[] = [
    { id: "weekly", label: copy.weekly },
    { id: "monthly", label: copy.monthly },
    { id: "yearly", label: `${copy.yearly} · ${copy.yearlyBadge}` },
  ];

  if (layout === "dash") {
    const isCurrent = currentCycle === billingCycle;
    const subscribed = currentCycle !== null;
    const tabs: { id: BillingCycle; label: string }[] = [
      { id: "weekly", label: copy.weekly },
      { id: "monthly", label: copy.monthly },
      { id: "yearly", label: copy.yearly },
    ];
    return (
      <div className="flex flex-col gap-4">
        <div ref={cycleRef} className="flex flex-wrap items-center gap-3" style={{ scrollMarginTop: 84 }}>
          <div className="inline-flex rounded-[14px] bg-[var(--fill-2)] p-1" role="group" aria-label={copy.billingCycle}>
            {tabs.map((cycle) => (
              <button
                key={cycle.id}
                type="button"
                aria-pressed={billingCycle === cycle.id}
                onClick={() => setBillingCycle(cycle.id)}
                className={
                  billingCycle === cycle.id
                    ? "rounded-[10px] bg-[var(--bg-card)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] shadow-sm"
                    : "rounded-[10px] px-4 py-2 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }
              >
                {cycle.label}
              </button>
            ))}
          </div>
          {billingCycle === "yearly" ? (
            <span key="yearly-badge" className="rounded-full bg-[var(--fill-2)] px-3 py-1 text-xs font-semibold text-[var(--text-secondary)]">{copy.yearlyBadge}</span>
          ) : null}
        </div>

        <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,548px)_minmax(0,440px)]">
          <div className="rounded-[22px] bg-[var(--panel-bg)] p-6 text-[var(--panel-fg)] shadow-[inset_0_0_0_1px_var(--panel-ring)]">
            <div className="flex items-center justify-between gap-3">
              <span className="text-base font-bold">Tickrify</span>
              <span className="rounded-full bg-[var(--panel-chip)] px-2.5 py-1 text-xs font-semibold">
                <span key={isCurrent ? "current" : "badge"}>{isCurrent ? copy.currentPlan : cardCopy.badge}</span>
              </span>
            </div>
            <div className="mt-4 flex items-baseline gap-2">
              <b className="tk-display text-[52px] leading-none tabular-nums">{price}</b>
              <span className="text-base text-[var(--panel-muted)]">{perCycle}</span>
            </div>
            <ul className="mt-5 flex flex-col gap-2.5">
              {cardCopy.features.map((feature) => (
                <li key={feature} className="flex items-start gap-2.5 text-sm">
                  <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--on-panel-buy)]" aria-hidden="true" />
                  <span>{interpolate(feature, local.params)}</span>
                </li>
              ))}
            </ul>
            {subscribed ? (
              <Link
                key="manage"
                to="/dashboard/settings"
                className="mt-6 flex h-12 w-full items-center justify-center rounded-[14px] bg-[var(--panel-fg)] text-sm font-semibold text-[var(--panel-bg)] transition-opacity hover:opacity-90"
              >
                {copy.manageCta}
              </Link>
            ) : (
              <button
                key="subscribe"
                type="button"
                onClick={() => handleUpgrade(plan.id)}
                disabled={loadingPlan !== null}
                className="mt-6 h-12 w-full rounded-[14px] bg-[var(--panel-fg)] text-sm font-semibold text-[var(--panel-bg)] transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                <span key={loadingPlan === plan.id ? "busy" : "idle"}>{loadingPlan === plan.id ? copy.processing : copy.subscribe}</span>
              </button>
            )}
            <p className="mt-3 text-[11px] leading-relaxed text-[var(--panel-muted)]">{renewalNote}</p>
          </div>

          <div className="flex flex-col gap-3">
            {founder && !subscribed ? (
              <div className="rounded-[18px] border-[1.5px] border-[var(--text-primary)] bg-[var(--bg-card)] p-5">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">{copy.founderEyebrow}</div>
                <div className="mt-2 flex items-baseline gap-1.5">
                  <b className="tk-display text-[38px] leading-none tabular-nums text-[var(--text-primary)]">{`$${founder.priceUsd}`}</b>
                  <span className="text-sm text-[var(--text-secondary)]">{copy.perMonth}</span>
                </div>
                <p className="mt-2 text-sm text-[var(--text-secondary)]">{copy.founderSub}</p>
                <p className="mt-2 flex items-start gap-2 text-sm text-[var(--text-primary)]">
                  <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--signal-buy)]" aria-hidden="true" />
                  <span>{copy.founderPoint}</span>
                </p>
                <button
                  type="button"
                  onClick={() => handleUpgrade(plan.id, { offer: offerCode })}
                  disabled={loadingPlan !== null}
                  className="mt-4 h-11 w-full rounded-[12px] bg-[var(--inverse-bg)] text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60"
                >
                  <span key={loadingPlan === plan.id ? "busy" : "idle"}>{loadingPlan === plan.id ? copy.processing : copy.founderCta}</span>
                </button>
                {founder.expiresAt ? (
                  <p className="mt-2 text-xs text-[var(--text-secondary)]">{interpolate(copy.founderUntil, { date: formatOfferDate(founder.expiresAt, language) })}</p>
                ) : null}
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-faint)]">{copy.founderNote}</p>
              </div>
            ) : null}
            {subscribed ? null : <PartnerCode copy={copy} dash />}
          </div>
        </div>
        {/* Plans.dc.html: a nota de seguranca fica abaixo dos cards, nunca sozinha na coluna da direita. */}
        <p className="px-1 text-xs text-[var(--text-secondary)]">{t.pricingPage.trust.join(" · ")}</p>
      </div>
    );
  }

  return (
    <div>
      <div ref={cycleRef} className="flex justify-center" style={{ scrollMarginTop: 84 }}>
        <div className="site-seg site-seg-soft" role="group" aria-label={copy.billingCycle}>
          {cycles.map((cycle) => (
            <button key={cycle.id} type="button" aria-pressed={billingCycle === cycle.id} onClick={() => setBillingCycle(cycle.id)}>
              {cycle.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-10 flex flex-wrap justify-center gap-5">
        <div className="site-plan">
          <div className="site-plan-head">
            <span>Tickrify</span>
            <span className="site-badge-green">{cardCopy.badge}</span>
          </div>
          <div className="site-price">
            <b>{price}</b>
            <span>{perCycle}</span>
          </div>
          <p className="site-plan-note">{cardCopy.ticks} · {cardCopy.analyses}</p>
          <ul>
            {cardCopy.features.map((feature) => (
              <li key={feature}>
                <Check />
                {interpolate(feature, local.params)}
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => handleUpgrade(plan.id)}
            disabled={loadingPlan !== null}
            className="site-btn site-btn-light site-btn-block mt-7"
          >
            {loadingPlan === plan.id ? copy.processing : `${cardCopy.cta} · ${price}${perCycle}`}
          </button>
          <p className="site-plan-fine">{renewalNote}</p>
        </div>

        <div className="site-side">
          {founder ? (
            <div className="site-offer">
              <small>{copy.founderEyebrow}</small>
              <div className="site-offer-price">
                <b>{`$${founder.priceUsd}`}</b>
                <span>{copy.perMonth}</span>
              </div>
              <p>{copy.founderSub}</p>
              <button
                type="button"
                onClick={() => handleUpgrade(plan.id, { offer: offerCode })}
                disabled={loadingPlan !== null}
                className="site-btn site-btn-primary site-btn-block mt-4"
              >
                {loadingPlan === plan.id ? copy.processing : copy.founderCta}
              </button>
              {founder.expiresAt ? (
                <p className="site-note">{interpolate(copy.founderUntil, { date: formatOfferDate(founder.expiresAt, language) })}</p>
              ) : null}
              <p className="site-note">{copy.founderNote}</p>
            </div>
          ) : null}
          <div className="site-box site-trust">
            {t.pricingPage.trust.map((item) => (
              <div key={item}>{item}</div>
            ))}
          </div>
          <div className="text-center">
            <PartnerCode copy={copy} />
          </div>
        </div>
      </div>
    </div>
  );
}
