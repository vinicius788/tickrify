import { errorText } from '@/lib/i18n/messages';
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "@clerk/clerk-react";
import { CheckoutError, createCheckoutSession, getCheckoutStatus, getSubscription, type BillingCycle, type Currency, type PlanType } from "../../lib/stripe";
import { Link, useInRouterContext } from "react-router-dom";
import { Check as CheckIcon, Loader2, Minus } from "lucide-react";
import { buildApiUrl, warmupPaymentsApi } from "../../lib/api";
import { getReferralCoupon, isAffiliateCode, saveReferralCoupon } from "../../lib/attribution";
import { track } from "../../lib/analytics";
import { useToast } from "../../hooks/use-toast";
import { FREE_PLAN, formatPrice, planFigures, useFounderOffer, useLocalPrices, type PlanFigures } from "@/hooks/useFoundingOffer";
import { interpolate, LOCALES, type Language, type Translations } from "@/lib/i18n";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import {
  FOUNDER_CODE_PATTERN,
  MARKET_CHAT_PATH,
  MARKET_CHAT_SIGNUP_URL,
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

// PLANO ÚNICO (`starter`) em tres ciclos. Os tiers Pro e Elite saíram da
// vitrine em 27/07/2026; os price IDs antigos continuam no backend para
// assinaturas legadas. O preco mostrado vem de `useLocalPrices` (13/11/2026).
const PLAN: PlanType = "starter";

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
  const local = useLocalPrices(language);
  // Oferta Founding Member de Natal: so existe com o codigo valido no link. Sem
  // codigo, ou com codigo vencido, a pagina fica exatamente como sempre foi.
  const [offerCode] = useState<string>(() => offerFromUrl() ?? FOUNDER_PUBLIC_CODE);
  const founder = useFounderOffer(offerCode);
  const founderActive = Boolean(founder);
  useEffect(() => {
    if (founderActive) track("founder_offer_viewed");
  }, [founderActive]);
  // Botao que abriu o checkout (um dos tres cartoes ou a oferta de Natal).
  const [loadingKey, setLoadingKey] = useState<BillingCycle | "founder" | null>(null);
  const [processingUpgrade, setProcessingUpgrade] = useState(false);
  // `?cycle=weekly` (link do e-mail do plano semanal) rola ate os cartoes: o
  // semanal fica a vista, sem escolher por ela.
  const cycleRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (cycleFromUrl()) cycleRef.current?.scrollIntoView?.({ block: "start" });
  }, []);
  // Trava sincrona: o `loadingKey` e estado e so vale no proximo render, entao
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
      setLoadingKey(null);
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
      const cycle = offer ? "monthly" : options.cycle ?? "monthly";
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
        setLoadingKey(offer ? "founder" : cycle);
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
          setLoadingKey(null);
          setProcessingUpgrade(false);
        }
      }
    },
    [getToken, isSignedIn, toast, currency, local.currency, copy, t, language],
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

  const founderBusy = loadingKey === "founder";

  if (layout === "dash") {
    const subscribed = currentCycle !== null;
    return (
      <div className="flex flex-col gap-4">
        <div ref={cycleRef} style={{ scrollMarginTop: 84 }}>
          <PlanCardGrid
            variant="app"
            source="pricing_page"
            surface="plans"
            onSelect={(cycle) => void handleUpgrade(PLAN, { cycle })}
            busy={loadingKey === "founder" ? null : loadingKey}
            disabled={loadingKey !== null}
            currentCycle={currentCycle}
            manageHref={subscribed ? "/dashboard/settings" : undefined}
          />
        </div>
        {subscribed ? null : (
          <div className="grid items-start gap-3 lg:grid-cols-2">
            {founder ? (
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
                  onClick={() => handleUpgrade(PLAN, { offer: offerCode })}
                  disabled={loadingKey !== null}
                  className="mt-4 h-11 w-full rounded-[12px] bg-[var(--inverse-bg)] text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60"
                >
                  <span key={founderBusy ? "busy" : "idle"}>{founderBusy ? copy.processing : copy.founderCta}</span>
                </button>
                {founder.expiresAt ? (
                  <p className="mt-2 text-xs text-[var(--text-secondary)]">{interpolate(copy.founderUntil, { date: formatOfferDate(founder.expiresAt, language) })}</p>
                ) : null}
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-faint)]">{copy.founderNote}</p>
              </div>
            ) : null}
            <PartnerCode copy={copy} dash />
          </div>
        )}
      </div>
    );
  }

  return (
    <div>
      <div ref={cycleRef} style={{ scrollMarginTop: 84 }}>
        <PlanCardGrid
          variant="site"
          source="pricing_page"
          surface="pricing"
          onSelect={(cycle) => void handleUpgrade(PLAN, { cycle })}
          busy={loadingKey === "founder" ? null : loadingKey}
          disabled={loadingKey !== null}
        />
      </div>

      <div className="mt-10 flex flex-col items-center gap-5">
        {founder ? (
          <div className="site-offer w-full max-w-[420px]">
            <small>{copy.founderEyebrow}</small>
            <div className="site-offer-price">
              <b>{`$${founder.priceUsd}`}</b>
              <span>{copy.perMonth}</span>
            </div>
            <p>{copy.founderSub}</p>
            <button
              type="button"
              onClick={() => handleUpgrade(PLAN, { offer: offerCode })}
              disabled={loadingKey !== null}
              className="site-btn site-btn-primary site-btn-block mt-4"
            >
              <span key={founderBusy ? "busy" : "idle"}>{founderBusy ? copy.processing : copy.founderCta}</span>
            </button>
            {founder.expiresAt ? (
              <p className="site-note">{interpolate(copy.founderUntil, { date: formatOfferDate(founder.expiresAt, language) })}</p>
            ) : null}
            <p className="site-note">{copy.founderNote}</p>
          </div>
        ) : null}
        <div className="text-center">
          <PartnerCode copy={copy} />
        </div>
      </div>
    </div>
  );
}

/** Plano no evento `pricing_plan_clicked` (o ciclo `yearly` se chama annual no funil). */
const PLAN_EVENT_NAME: Record<BillingCycle, "weekly" | "monthly" | "annual"> = { weekly: "weekly", monthly: "monthly", yearly: "annual" };

export type PlanGridSource = "pricing_page" | "paywall";

/**
 * "Start free" do cartao Free: sem login vai ao cadastro e volta no Market chat;
 * logado vai direto. Dentro do roteador e um Link (sem recarregar a pagina);
 * fora dele (testes da /pricing sem roteador), um link comum.
 */
function StartFreeLink({ className, label, onClick }: { className: string; label: string; onClick: () => void }) {
  const { isSignedIn } = useAuth();
  const to = isSignedIn ? MARKET_CHAT_PATH : MARKET_CHAT_SIGNUP_URL;
  if (useInRouterContext()) {
    return (
      <Link to={to} onClick={onClick} className={className} data-testid="start-free">
        {label}
      </Link>
    );
  }
  return (
    <a href={to} onClick={onClick} className={className} data-testid="start-free">
      {label}
    </a>
  );
}

/**
 * Tabela embaixo dos cartoes: Free x semanal x mensal x anual. Numeros do Free
 * de `FREE_PLAN` (os limites do backend); dos pagos, dos Ticks de `planFigures`.
 * O que e so de quem paga fica "Not included" no Free.
 */
function PlanCompareTable({ fig, variant }: { fig: ReturnType<typeof planFigures>; variant: "site" | "app" }) {
  const { t } = useLanguage();
  const f = t.freePlan;
  const chrome = t.pricingChrome;
  const yes = <CheckIcon className="mx-auto h-4 w-4 text-[var(--signal-buy)]" aria-label={f.included} role="img" />;
  const no = <Minus className={`mx-auto h-4 w-4 ${variant === "site" ? "text-[var(--s-mute)]" : "text-[var(--text-faint)]"}`} aria-label={f.notIncluded} role="img" />;
  const paidOnly = (label: string) => ({ label, cells: [no, yes, yes, yes] as ReactNode[] });
  const rows: Array<{ label: string; cells: ReactNode[] }> = [
    {
      label: f.rowQuestions,
      cells: [
        interpolate(f.freeQuestions, { welcome: FREE_PLAN.welcomeQuestions, daily: FREE_PLAN.dailyQuestions }),
        interpolate(f.paidWeekly, { ticks: fig.weekly.questions }),
        interpolate(f.paidMonthly, { ticks: fig.monthly.questions }),
        interpolate(f.paidMonthly, { ticks: fig.yearly.questions }),
      ],
    },
    {
      label: f.rowAnalyses,
      cells: [
        interpolate(f.freeAnalyses, { weekly: FREE_PLAN.analysesPerWeek }),
        interpolate(f.paidWeekly, { ticks: fig.weekly.analyses }),
        interpolate(f.paidMonthly, { ticks: fig.monthly.analyses }),
        interpolate(f.paidMonthly, { ticks: fig.yearly.analyses }),
      ],
    },
    { label: f.rowTrades, cells: [yes, yes, yes, yes] },
    paidOnly(f.rowAlerts),
    paidOnly(f.rowHistory),
    paidOnly(f.rowWatching),
    paidOnly(f.rowDeep),
    paidOnly(f.rowAsk),
    paidOnly(f.rowStrategy),
  ];
  const site = variant === "site";
  const border = site ? "border-[var(--s-hair)]" : "border-[var(--border-subtle)]";
  const muted = site ? "text-[var(--s-body)]" : "text-[var(--text-secondary)]";
  return (
    <div className={site ? "mx-auto mt-10 w-full max-w-[1080px]" : "rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4"}>
      <h3 className={site ? "text-center text-2xl font-semibold tracking-[-0.03em]" : "text-base font-bold text-[var(--text-primary)]"}>{f.compareTitle}</h3>
      <div className="mt-4 overflow-x-auto">
        <table data-testid="plan-compare" className="w-full min-w-[560px] border-collapse text-left text-sm">
          <thead>
            <tr className={`border-b ${border}`}>
              <th scope="col" className={`py-2.5 pr-3 font-medium ${muted}`}>{f.feature}</th>
              {[f.name, chrome.weekly, chrome.monthly, chrome.yearly].map((name) => (
                <th key={name} scope="col" className="px-2 py-2.5 text-center font-semibold">{name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className={`border-b ${border} last:border-b-0`}>
                <th scope="row" className={`py-2.5 pr-3 font-normal ${muted}`}>{row.label}</th>
                {row.cells.map((cell, i) => (
                  <td key={i} className="px-2 py-2.5 text-center tabular-nums">{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={`mt-3 text-xs leading-relaxed ${muted}`}>{f.sharedTicks}</p>
    </div>
  );
}

/**
 * Os cartoes de preco (17/12/2026): Free a esquerda, sem destaque; semanal de
 * ancora; mensal maior, "Recommended" e botao principal; anual com a economia
 * contra 12 mensais. Numeros de `planFigures` (precos e Ticks do checkout) e de
 * `FREE_PLAN`. Embaixo, a tabela que compara os quatro. A mesma grade serve a
 * /pricing (`site`), os Planos do painel e o Paywall (`app`).
 */
export function PlanCardGrid({
  variant,
  source,
  surface,
  onSelect,
  busy = null,
  disabled = false,
  currentCycle = null,
  manageHref,
}: {
  variant: "site" | "app";
  source: PlanGridSource;
  /** Onde a grade apareceu (pricing, plans ou a area do Paywall). */
  surface: string;
  onSelect: (cycle: BillingCycle) => void;
  /** Ciclo cujo checkout esta abrindo. */
  busy?: BillingCycle | null;
  disabled?: boolean;
  /** Assinatura viva: selo "Current plan" no ciclo dela. */
  currentCycle?: BillingCycle | null;
  /** Com assinatura viva os botoes viram o link de gerenciar. */
  manageHref?: string;
}) {
  const { language, t } = useLanguage();
  const local = useLocalPrices(language);
  const c = t.planCards;
  const chrome = t.pricingChrome;
  const fig = planFigures(local, language);
  const cards = [
    { cycle: "weekly" as const, name: chrome.weekly, per: chrome.perWeek, f: fig.weekly, ticks: c.ticksWeekly, badge: null, saving: null, cta: c.ctaWeekly, note: t.pricingWeekly.note },
    {
      cycle: "monthly" as const, name: chrome.monthly, per: chrome.perMonth, f: fig.monthly, ticks: c.ticksMonthly, badge: c.recommended,
      saving: fig.monthlySavesVsWeekly === null ? null : interpolate(c.saveVsWeekly, { pct: fig.monthlySavesVsWeekly }),
      cta: c.ctaMonthly, note: chrome.monthlyRenewal,
    },
    {
      cycle: "yearly" as const, name: chrome.yearly, per: chrome.perYear, f: fig.yearly, ticks: c.ticksMonthly, badge: c.bestValue,
      saving: fig.yearlySavesVsMonthly === null ? null : interpolate(c.saveVsMonthly, { pct: fig.yearlySavesVsMonthly }),
      cta: c.ctaYearly, note: chrome.yearlyRenewal,
    },
  ];
  const choose = (cycle: BillingCycle) => {
    track("pricing_plan_clicked", { plan: PLAN_EVENT_NAME[cycle], source, surface });
    onSelect(cycle);
  };
  const usage = (f: PlanFigures) => interpolate(c.usage, { questions: f.questions, analyses: f.analyses });
  const free = t.freePlan;
  const freePrice = formatPrice(0, local.currency, language);
  const freePoints = [
    interpolate(free.questions, { welcome: FREE_PLAN.welcomeQuestions, daily: FREE_PLAN.dailyQuestions }),
    interpolate(free.analyses, { weekly: FREE_PLAN.analysesPerWeek }),
    free.trades,
  ];
  const startFree = () =>
    track("free_plan_started", { source: surface === "plans" ? "plans" : source, surface });

  if (variant === "site") {
    return (
      <div>
        <div className="site-plans">
          <div data-plan="free" className="site-plan-card">
            <div className="site-plan-card-head">
              <span>{free.name}</span>
            </div>
            <div className="site-price">
              <b>{freePrice}</b>
              <span>{free.per}</span>
            </div>
            <p className="site-plan-perday">{free.noCard}</p>
            <ul>
              {freePoints.map((point) => (
                <li key={point}><Check />{point}</li>
              ))}
            </ul>
            <StartFreeLink className="site-btn site-btn-block site-btn-glass" label={free.cta} onClick={startFree} />
            <p className="site-plan-fine">{free.note}</p>
          </div>
          {cards.map((card) => {
            const main = card.cycle === "monthly";
            const isBusy = busy === card.cycle;
            return (
              <div key={card.cycle} data-plan={card.cycle} className={main ? "site-plan-card is-main" : "site-plan-card"}>
                <div className="site-plan-card-head">
                  <span>{card.name}</span>
                  {card.badge ? <span className={main ? "site-badge-green" : "site-badge-blue"}>{card.badge}</span> : null}
                </div>
                <div className="site-price">
                  <b>{card.f.price}</b>
                  <span>{card.per}</span>
                </div>
                <p className="site-plan-perday">{interpolate(c.perDay, { price: card.f.perDay })}</p>
                {card.saving ? <p className="site-plan-save">{card.saving}</p> : null}
                <ul>
                  <li><Check />{interpolate(card.ticks, { ticks: card.f.ticks })}</li>
                  <li><Check />{usage(card.f)}</li>
                </ul>
                <button
                  type="button"
                  onClick={() => choose(card.cycle)}
                  disabled={disabled}
                  className={`site-btn site-btn-block ${main ? "site-btn-light" : "site-btn-glass"}`}
                >
                  <span key={isBusy ? "busy" : "idle"}>{isBusy ? chrome.processing : card.cta}</span>
                </button>
                <p className="site-plan-fine">{interpolate(card.note, local.params)}</p>
              </div>
            );
          })}
        </div>
        <p className="site-plans-foot">{c.tickExplainer}</p>
        <div className="site-plans-trust">
          {c.trust.map((item) => (
            <div key={item}>{item}</div>
          ))}
        </div>
        <PlanCompareTable fig={fig} variant="site" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-[minmax(0,0.92fr)_minmax(0,1fr)_minmax(0,1.12fr)_minmax(0,1fr)] xl:items-center">
        <div data-plan="free" className="flex flex-col rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 text-[var(--text-primary)]">
          <span className="text-base font-bold">{free.name}</span>
          <div className="mt-3 flex items-baseline gap-1.5">
            <b className="tk-display text-[34px] leading-none tabular-nums">{freePrice}</b>
            <span className="text-sm text-[var(--text-secondary)]">{free.per}</span>
          </div>
          <p className="mt-1.5 text-[13px] text-[var(--text-secondary)]">{free.noCard}</p>
          <ul className="mt-4 flex flex-1 flex-col gap-2 text-sm leading-snug">
            {freePoints.map((point) => (
              <li key={point} className="flex items-start gap-2">
                <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--signal-buy)]" aria-hidden="true" />
                <span>{point}</span>
              </li>
            ))}
          </ul>
          {manageHref ? null : (
            <StartFreeLink
              className="mt-5 inline-flex h-11 w-full items-center justify-center rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-card)] text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]"
              label={free.cta}
              onClick={startFree}
            />
          )}
          <p className="mt-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">{free.note}</p>
        </div>
        {cards.map((card) => {
          const main = card.cycle === "monthly";
          const isBusy = busy === card.cycle;
          const current = currentCycle === card.cycle;
          const muted = main ? "text-[var(--panel-muted)]" : "text-[var(--text-secondary)]";
          const badge = current ? chrome.currentPlan : card.badge;
          return (
            <div
              key={card.cycle}
              data-plan={card.cycle}
              className={
                main
                  ? "flex flex-col rounded-[22px] bg-[var(--panel-bg)] p-6 text-[var(--panel-fg)] shadow-[0_0_0_2px_var(--signal-buy)] lg:py-8"
                  : "flex flex-col rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 text-[var(--text-primary)]"
              }
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-base font-bold">{card.name}</span>
                {badge ? (
                  <span
                    className={
                      main && !current
                        ? "rounded-full bg-[var(--panel-chip)] px-2.5 py-1 text-[11px] font-semibold text-[var(--on-panel-buy)]"
                        : main
                          ? "rounded-full bg-[var(--panel-chip)] px-2.5 py-1 text-[11px] font-semibold"
                          : "rounded-full bg-[var(--fill-2)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)]"
                    }
                  >
                    <span key={current ? "current" : "badge"}>{badge}</span>
                  </span>
                ) : null}
              </div>
              <div className="mt-3 flex items-baseline gap-1.5">
                <b className={`tk-display leading-none tabular-nums ${main ? "text-[44px]" : "text-[34px]"}`}>{card.f.price}</b>
                <span className={`text-sm ${muted}`}>{card.per}</span>
              </div>
              <p className={`mt-1.5 text-[13px] ${muted}`}>{interpolate(c.perDay, { price: card.f.perDay })}</p>
              {card.saving ? (
                <p className={`mt-1 text-[13px] font-semibold ${main ? "text-[var(--on-panel-buy)]" : "text-[var(--signal-buy)]"}`}>{card.saving}</p>
              ) : null}
              <ul className="mt-4 flex flex-1 flex-col gap-2 text-sm leading-snug">
                <li className="flex items-start gap-2">
                  <CheckIcon className={`mt-0.5 h-4 w-4 shrink-0 ${main ? "text-[var(--on-panel-buy)]" : "text-[var(--signal-buy)]"}`} aria-hidden="true" />
                  <span>{interpolate(card.ticks, { ticks: card.f.ticks })}</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckIcon className={`mt-0.5 h-4 w-4 shrink-0 ${main ? "text-[var(--on-panel-buy)]" : "text-[var(--signal-buy)]"}`} aria-hidden="true" />
                  <span>{usage(card.f)}</span>
                </li>
              </ul>
              {manageHref ? (
                <Link
                  to={manageHref}
                  className={
                    main
                      ? "mt-5 flex h-12 w-full items-center justify-center rounded-[14px] bg-[var(--panel-fg)] text-sm font-semibold text-[var(--panel-bg)] transition-opacity hover:opacity-90"
                      : "mt-5 flex h-11 w-full items-center justify-center rounded-[12px] border border-[var(--border-default)] text-sm font-semibold transition-colors hover:bg-[var(--fill-2)]"
                  }
                >
                  {chrome.manageCta}
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => choose(card.cycle)}
                  disabled={disabled}
                  className={
                    main
                      ? "mt-5 inline-flex h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[var(--panel-fg)] text-[15px] font-semibold text-[var(--panel-bg)] transition-opacity hover:opacity-90 disabled:opacity-60"
                      : "mt-5 inline-flex h-11 w-full items-center justify-center gap-2 rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-card)] text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-60"
                  }
                >
                  {isBusy ? <Loader2 key="spin" className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                  <span key={isBusy ? "busy" : "idle"}>{isBusy ? chrome.processing : card.cta}</span>
                </button>
              )}
              <p className={`mt-2.5 text-[11px] leading-relaxed ${muted}`}>{interpolate(card.note, local.params)}</p>
            </div>
          );
        })}
      </div>
      <p className="px-1 text-xs leading-relaxed text-[var(--text-secondary)]">{c.tickExplainer}</p>
      <p className="px-1 text-xs font-medium text-[var(--text-primary)]">{c.trust.join(" · ")}</p>
      <PlanCompareTable fig={fig} variant="app" />
    </div>
  );
}
