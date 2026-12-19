// Wrapper fino de analytics (PostHog).
// Centraliza init, identify e captura de eventos para que nenhum `posthog.capture`
// cru seja espalhado pelo código. Trocar de ferramenta = mexer só aqui.
import type { PostHog } from 'posthog-js';

// O pacote do PostHog (~300 kB de codigo) e baixado DEPOIS da pagina carregar,
// fora do caminho critico. Todo uso abaixo passa por `ready`, que so vira true
// depois que ele chegou; ate la os eventos ficam na fila (ver enqueue/flushPending).
//
// DOIS MODOS (24/09/2026):
// - Sem aceite de cookies (recusou ou ainda nao escolheu): PostHog em modo SEM
//   COOKIES (`cookieless_mode: 'on_reject'`). Nada e gravado no navegador; a
//   identidade vira um hash diario calculado no servidor do PostHog. Conta
//   visita, pagina, origem (UTM) e pais, e nunca identifica a pessoa.
// - Com aceite: modo completo, como antes (cookie + identify no login).
// Antes o PostHog nem carregava sem aceite, e quem chegava pelo anuncio e
// ignorava o banner era invisivel: 19 cliques no Meta em 22-24/09 e zero
// visitas no PostHog. Meta Pixel e Google tag continuam SO com aceite.
//
// ⚠️ O modo sem cookies exige a opcao "Cookieless server hash mode" ligada nas
// configuracoes do projeto no PostHog; sem ela o servidor descarta esses eventos.
let posthog = undefined as unknown as PostHog;
let loading: Promise<void> | null = null;

const KEY = String(import.meta.env.VITE_POSTHOG_KEY || '').trim();
const HOST = String(import.meta.env.VITE_POSTHOG_HOST || 'https://us.i.posthog.com').trim();

let ready = false;
/**
 * Servidor local de desenvolvimento (`vite`, localhost:5173) nao manda nada:
 * usa a mesma chave do PostHog/Meta de producao, e cada teste local virava
 * visita "real" no painel (visto em 24/09/2026, logo apos o modo sem cookies).
 * Build de producao e testes (MODE 'test') seguem normais.
 */
const TRACKING_ENABLED = import.meta.env.MODE !== 'development';
/** true = a pessoa aceitou cookies nesta sessao ou numa anterior. */
let fullConsent = false;

function loadPostHog(): Promise<void> {
  if (ready || !KEY || !TRACKING_ENABLED) return Promise.resolve();
  if (loading) return loading;
  loading = import('posthog-js')
    .then(({ default: ph }) => {
      ph.init(KEY, {
        api_host: HOST,
        capture_pageview: false, // SPA: controlamos pageview manualmente via React Router
        capture_pageleave: true,
        autocapture: false, // só eventos nomeados — menos ruído, menos cota
        persistence: 'localStorage+cookie',
        cookieless_mode: 'on_reject',
        opt_out_capturing_by_default: true,
      });
      posthog = ph;
      ready = true;
      if (fullConsent) optIn();
      flushPending();
    })
    .catch((err) => {
      // Nunca deixar analytics derrubar o app. Sem `loading`, a proxima
      // chamada tenta de novo (ex.: rede caiu no meio do download).
      console.warn('[analytics] init falhou:', err);
      loading = null;
    });
  return loading;
}

function optIn(): void {
  try {
    posthog.opt_in_capturing({ captureEventName: false });
  } catch {
    /* noop */
  }
}

/** Aceite de cookies: modo completo do PostHog + Meta Pixel + Google tag. */
export function initAnalytics(): Promise<void> {
  initMetaPixel();
  initGoogleTag();
  const wasAnonymous = !fullConsent;
  fullConsent = true;
  if (ready) {
    if (wasAnonymous) optIn();
    flushPending();
    return Promise.resolve();
  }
  return loadPostHog();
}

/** Sem aceite: so o PostHog, sem cookies. Chamado pelo main.tsx depois do `load`. */
export function initAnonymousAnalytics(): Promise<void> {
  return loadPostHog();
}

/**
 * Recusa de cookies. O PostHog segue contando sem cookies; o que sai e tudo
 * que dependia do aceite: conversoes de anuncio na fila e o identify.
 */
export function revokeAnalyticsConsent(): void {
  fullConsent = false;
  pendingIdentify = null;
  pending = pending.filter((item) => !item.adsOnly);
  if (!ready) return;
  try {
    posthog.opt_out_capturing();
  } catch {
    /* noop */
  }
}

// ─── Meta Pixel ───────────────────────────────────────────────────────────────
// Fecha o loop Reels → site → conversão e habilita remarketing/lookalike no Meta.
// No-op silencioso se VITE_META_PIXEL_ID não estiver configurado.
const META_PIXEL_ID = String(import.meta.env.VITE_META_PIXEL_ID || '').trim();

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[];
  push: unknown;
  loaded: boolean;
  version: string;
};

declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
    dataLayer?: unknown[];
    gtag?: Gtag;
  }
}

function initMetaPixel(): void {
  if (!TRACKING_ENABLED || !META_PIXEL_ID || typeof window === 'undefined' || window.fbq) return;
  try {
    const fbq = function (...args: unknown[]) {
      if (fbq.callMethod) {
        fbq.callMethod(...args);
      } else {
        fbq.queue.push(args);
      }
    } as Fbq;
    fbq.queue = [];
    fbq.push = fbq;
    fbq.loaded = true;
    fbq.version = '2.0';
    window.fbq = fbq;
    if (!window._fbq) window._fbq = fbq;

    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.appendChild(script);

    window.fbq('init', META_PIXEL_ID);
    window.fbq('track', 'PageView');
  } catch (err) {
    console.warn('[analytics] meta pixel init falhou:', err);
  }
}

// Espelha eventos-chave do funil para o Meta Pixel (nomes padrão do Meta,
// para o algoritmo de ads otimizar por conversão real).
// `eventID` = o mesmo `event_id` que o servidor manda pela Conversions API
// (meta-capi.ts no backend). O Meta junta os dois e conta um so:
//   CompleteRegistration signup_<id do Clerk> · InitiateCheckout checkout_<sessao> · Purchase purchase_<sessao>
function metaEventOptions(eventId: unknown): { eventID: string } | undefined {
  return typeof eventId === 'string' && eventId ? { eventID: eventId } : undefined;
}

function trackMeta(event: FunnelEvent | AdEvent, props?: Record<string, unknown>): void {
  if (typeof window === 'undefined' || !window.fbq) return;
  try {
    switch (event) {
      case 'ad_signup':
        window.fbq('track', 'CompleteRegistration', {}, metaEventOptions(props?.eventId));
        break;
      case 'pricing_viewed':
        window.fbq('track', 'ViewContent', { content_name: 'pricing' });
        break;
      case 'checkout_started':
        // So existe DEPOIS que a Stripe devolveu a sessao (nunca no clique).
        window.fbq(
          'track',
          'InitiateCheckout',
          {},
          metaEventOptions(props?.sessionId ? `checkout_${String(props.sessionId)}` : undefined),
        );
        break;
      case 'ad_purchase':
        // So chamado com pagamento CONFIRMADO pelo servidor (checkout-status).
        window.fbq(
          'track',
          'Purchase',
          {
            currency: String(props?.currency || 'USD').toUpperCase(),
            value: Number(props?.value) || 0,
          },
          metaEventOptions(props?.eventId),
        );
        break;
      case 'analysis_completed':
        window.fbq('trackCustom', 'AnalysisCompleted', {
          analysisNumber: props?.analysisNumber ?? null,
        });
        break;
      default:
        break;
    }
  } catch {
    /* noop */
  }
}

// ─── Google tag (GA4) ──────────────────────────────────────────────────────
// Mede o funil pro lado Google (canal de origem: orgânico, Instagram, direto...
// dado que o PostHog não separa bem). No-op silencioso se VITE_GA_TRACKING_ID
// não estiver configurado — sobe sem medo.
const GA_ID = String(import.meta.env.VITE_GA_TRACKING_ID || '').trim();
// Google Ads (AW-...) roda na MESMA gtag.js do GA4: um unico <script>, um
// `config` por id. E o que habilita remarketing e atribuicao das campanhas
// de Search. No-op silencioso se VITE_GOOGLE_ADS_ID nao estiver configurado.
const ADS_ID = String(import.meta.env.VITE_GOOGLE_ADS_ID || '').trim();
// Alvos ativos do gtag. Eventos vao para os dois ids quando ambos existem.
const GOOGLE_TARGETS: string[] = [GA_ID, ADS_ID].filter(Boolean);

/**
 * Rotulos de conversao do Google Ads (criados em 15/09/2026).
 *
 * POR QUE ISTO PRECISA EXISTIR, se os eventos `sign_up` e `purchase` abaixo
 * ja vao para o AW: **nao contam como conversao**. O Google Ads so registra
 * conversao num evento chamado literalmente `conversion` cujo `send_to` traz
 * o ROTULO da acao (`AW-<id>/<label>`). Um `sign_up` generico alimenta
 * relatorio e remarketing e some da coluna "Conversoes". Foi exatamente por
 * isso que a campanha de 14/09 rodou com "Conversoes: 0" sem nada quebrado.
 *
 * Os rotulos ficam NO CODIGO, nao em env var, de proposito. Env var ausente
 * no Vite nao e erro, e ausencia silenciosa: some do bundle e o disparo nunca
 * acontece, sem log e sem sintoma. Este projeto ja foi mordido tres vezes
 * assim (RESEND_API_KEY, ENABLE_QUICK_GROUNDING e o proprio
 * VITE_GA_TRACKING_ID, que ate hoje nao existe na Vercel). Rotulo de conversao
 * tambem nao e segredo: ele viaja no bundle publico de qualquer jeito.
 *
 * ⚠️ Se a conta de anuncios mudar, `VITE_GOOGLE_ADS_ID` E estes dois rotulos
 * precisam ser trocados JUNTOS. O guard abaixo protege o caso de esquecer:
 * rotulo de outra conta simplesmente nao dispara.
 */
const ADS_CONVERSION_LABELS = {
  signup: 'AW-18439434622/C582CKGYlvgcEP7izdhE',
  purchase: 'AW-18439434622/Bgg3CKSYlvgcEP7izdhE',
} as const;

/**
 * Dispara uma conversao do Google Ads.
 *
 * So dispara quando o rotulo pertence a MESMA conta configurada em
 * `VITE_GOOGLE_ADS_ID`. Sem isso, trocar de conta e esquecer os rotulos
 * mandaria conversao para a conta antiga, que e pior que nao mandar: o numero
 * aparece, no lugar errado, e ninguem desconfia.
 */
function trackAdsConversion(
  label: keyof typeof ADS_CONVERSION_LABELS,
  params?: { value?: number; currency?: string; transactionId?: string },
): void {
  if (!ADS_ID || typeof window === 'undefined' || !window.gtag) return;
  const sendTo = ADS_CONVERSION_LABELS[label];
  if (!sendTo.startsWith(`${ADS_ID}/`)) return;
  try {
    window.gtag('event', 'conversion', {
      send_to: sendTo,
      ...(typeof params?.value === 'number' ? { value: params.value } : {}),
      ...(params?.currency ? { currency: params.currency } : {}),
      ...(params?.transactionId ? { transaction_id: params.transactionId } : {}),
    });
  } catch {
    /* noop */
  }
}

type Gtag = ((...args: unknown[]) => void) & { q?: unknown[] };

function initGoogleTag(): void {
  if (!TRACKING_ENABLED || GOOGLE_TARGETS.length === 0 || typeof window === 'undefined' || window.gtag) return;
  try {
    window.dataLayer = window.dataLayer || [];
    const dataLayer = window.dataLayer;
    const gtag: Gtag = (...args: unknown[]) => {
      dataLayer.push(args);
    };
    window.gtag = gtag;
    gtag('js', new Date());

    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${GOOGLE_TARGETS[0]}`;
    document.head.appendChild(script);

    // SPA: pageview manual via React Router, igual PostHog/Meta — nunca o
    // send_page_view automático do gtag (double counting).
    for (const id of GOOGLE_TARGETS) {
      gtag('config', id, { send_page_view: false });
    }
  } catch (err) {
    console.warn('[analytics] google tag init falhou:', err);
  }
}

// Espelha eventos-chave do funil pro GA4 (nomenclatura recomendada do Google:
// sign_up, begin_checkout, purchase...).
function trackGoogle(event: FunnelEvent | AdEvent, props?: Record<string, unknown>): void {
  if (typeof window === 'undefined' || !window.gtag || GOOGLE_TARGETS.length === 0) return;
  try {
    switch (event) {
      case 'ad_signup':
        window.gtag('event', 'sign_up', { send_to: GOOGLE_TARGETS });
        // `sign_up` alimenta o GA4; a conversao do Ads exige o evento
        // `conversion` com o rotulo. Os dois, nao um ou outro.
        trackAdsConversion('signup');
        break;
      case 'pricing_viewed':
        window.gtag('event', 'view_item', { send_to: GOOGLE_TARGETS, item_name: 'pricing' });
        break;
      case 'checkout_started':
        window.gtag('event', 'begin_checkout', { send_to: GOOGLE_TARGETS });
        break;
      case 'ad_purchase': {
        const value = Number(props?.value) || 0;
        const currency = String(props?.currency || 'USD').toUpperCase();
        const transactionId = String(props?.transactionId ?? props?.subscriptionId ?? props?.userId ?? Date.now());
        window.gtag('event', 'purchase', {
          send_to: GOOGLE_TARGETS,
          value,
          currency,
          transaction_id: transactionId,
        });
        // Mesmo valor e mesma transacao na conversao do Ads: sem isso o painel
        // conta a assinatura mas nao sabe quanto ela vale, e o ROAS fica cego.
        trackAdsConversion('purchase', { value, currency, transactionId });
        break;
      }
      case 'analysis_completed':
        window.gtag('event', 'analysis_completed', {
          send_to: GOOGLE_TARGETS,
          analysisNumber: props?.analysisNumber ?? null,
        });
        break;
      default:
        break;
    }
  } catch {
    /* noop */
  }
}

/**
 * Conversoes que so existem para os pixels de anuncio (Meta, Google Ads). NAO
 * vao para o PostHog: la, cadastro e receita vem do BACKEND
 * (`signup_completed`, `checkout_completed`, `payment_succeeded`...). Antes o
 * navegador mandava os mesmos nomes e o PostHog contava em dobro.
 */
type AdEvent = 'ad_signup' | 'ad_purchase';

// União fechada de eventos do funil: o TypeScript impede inventar nome errado.
export type FunnelEvent =
  | 'landing_viewed'
  // Botao da landing (17/12/2026): `cta` = market_chat (cadastro -> /dashboard/market) | print_analysis (/try).
  | 'landing_cta_clicked'
  | 'demo_opened'
  | 'signup_started'
  | 'analysis_started'
  | 'analysis_completed'
  | 'analysis_failed'
  // A imagem escolhida nao pôde ser lida no aparelho (Android + Google Fotos ou
  // pasta na nuvem). A pessoa ve o aviso na tela; sem este evento, nao vemos.
  // `surface`: dashboard | try.
  | 'upload_read_failed'
  // Abriu o "How to choose your charts" na tela de nova analise (prints extras, 24/11/2026).
  | 'upload_guide_opened'
  | 'chart_pasted'
  | 'analysis_question_clicked'
  | 'analysis_questions_opened'
  | 'analysis_questions_invite_viewed'
  | 'analysis_questions_invite_clicked'
  // Composer de compartilhar (08/12/2026; leitura da analise desde 09/12, mode read, no lugar do analysis_shared):
  // source trades|journal|analysis; mode read|single|day; kind preset|photo (nunca a imagem); nunca valor.
  | 'share_card_opened'
  | 'share_card_background_set'
  | 'share_card_shared'
  // Preco do resultado copiado com um clique (09/12/2026): so o campo (entry, stop, tp1...), nunca o valor.
  | 'price_copied'
  // Kit do afiliado (/affiliate): mesmos `step` do card acima.
  | 'affiliate_kit_shared'
  // Legenda pronta copiada no kit: `kind` = post | bio | dm.
  | 'affiliate_caption_copied'
  // Pagina publica /affiliates: "Apply with this code" com a previa preenchida.
  | 'affiliate_apply_clicked'
  | 'free_limit_reached'
  | 'upgrade_modal_viewed'
  | 'pricing_viewed'
  // Secao de precos da landing entrou na tela. Era `pricing_viewed` e inflava
  // "quem foi para pricing" com quem so rolou a home.
  | 'pricing_section_viewed'
  // CTA de assinatura visto/clicado dentro do produto (contador, resultado da
  // ultima gratis, menu). `source` diz qual. O clique no BOTAO DE COMPRA em si
  // continua sendo `upgrade_clicked`.
  | 'upgrade_cta_viewed'
  // /try: leitura ja feita devolvida de novo (a resposta tinha se perdido).
  | 'demo_result_recovered'
  // Quadrinho de opiniao do painel (o texto fica so no banco, nunca no PostHog).
  | 'feedback_sent'
  // Opiniao que vale 3 analises: pedido na tela { source }. O envio aceito e
  // `feedback_submitted` (servidor, com a origem).
  | 'feedback_prompt_shown'
  // Envio de relato/opiniao recusado ou sem rede { status, kind }.
  | 'report_send_failed'
  // Clique num plano { plan: weekly|monthly|annual, source: pricing_page|paywall|upgrade_modal|last_free_result, surface }.
  | 'pricing_plan_clicked'
  // "Start free" no cartao Free { source: pricing_page|plans|paywall, surface }.
  | 'free_plan_started'
  | 'upgrade_cta_clicked'
  | 'upgrade_clicked'
  // Disparado quando a Stripe DEVOLVEU a URL do checkout, nao no clique.
  | 'checkout_started'
  // A criacao da sessao falhou (API fora, cold start, erro da Stripe).
  | 'checkout_failed'
  // Voltou da Stripe pelo cancel_url sem pagar.
  | 'checkout_canceled'
  // Aviso de pagamento recusado (assinatura past_due/unpaid): visto e clique no
  // botao que abre o portal da Stripe para trocar o cartao.
  | 'billing_alert_viewed'
  | 'billing_alert_clicked'
  | 'billing_alert_weekly_clicked'
  | 'billing_email_link_opened'
  // Estrelas abaixo do resultado da analise paga (07/10/2026). Texto nunca vai ao PostHog.
  | 'analysis_usefulness_viewed'
  | 'rating_card_viewed'
  | 'rating_card_dismissed'
  | 'rating_given'
  | 'rating_details_sent'
  // Voltou da Stripe na success_url. So UX: a confirmacao de pagamento e o
  // `checkout_completed` do backend.
  | 'checkout_success_viewed'
  // Oferta Founding Member (27/10/2026; de Natal com o codigo CHRISTMAS desde
  // 02/12/2026): so aparece para quem abre o link com o codigo valido. A compra e o `checkout_*` com `offer: true`.
  | 'founder_offer_viewed'
  // Filme 04 no paywall/janela de upgrade (`surface`: locked | upgrade_modal).
  | 'upgrade_video_played'
  | 'upgrade_video_completed'
  // Barra do topo do resultado WAIT para o plano gratis (29/09): 65% das
  // analises gratis dao WAIT e metade das pessoas saia depois da primeira.
  | 'wait_nudge_viewed'
  | 'wait_nudge_clicked'
  // Tres analises de exemplo fixas no painel de quem ainda nao analisou
  // (`sample`: bullish | bearish | neutral). Nada chama a IA nem gasta cota.
  | 'sample_analysis_opened'
  // "Agora e sua vez" depois dos exemplos (`viewed`: quantos a pessoa abriu).
  | 'sample_cta_clicked'
  // Setups acompanhados (12/10/2026). Clique, envio e conclusao sao eventos
  // separados; a conclusao (`setup_update_completed`) e o seguir de verdade
  // (`setup_followed`) saem do servidor. So ids e enums, nunca texto ou preco.
  | 'setup_follow_clicked'
  // "48 hours later" na analise e "Your track record" no inicio (12/10/2026).
  | 'market_result_viewed'
  | 'track_record_viewed'
  | 'setup_opened'
  | 'setup_update_clicked'
  | 'setup_update_submitted'
  | 'setup_update_failed'
  // Alertas de nivel (27/10/2026): aberto pelo e-mail ou pelo Today, e o "Update chart".
  | 'setup_alert_opened'
  | 'setup_alert_update_clicked'
  | 'pending_alert_clicked'
  | 'watch_recheck_clicked'
  // "Esquecer" no Vigiando (01/12/2026): `count` linhas; o servidor emite `watch_dismissed`.
  | 'watch_dismiss_clicked'
  | 'watch_entered_clicked'
  // Novidades do painel (01/12/2026): `unseen` ao abrir e o item clicado.
  // "Seu espelho" no topo do painel (02/12/2026): `cards` que apareceram e o clicado.
  | 'mirror_viewed'
  | 'mirror_card_clicked'
  // Recap mensal (02/12/2026): visto no painel e passos do card (`step`: opened | copied | downloaded | x_opened | native_shared | video_downloaded).
  | 'recap_viewed'
  | 'recap_shared'
  // Rituais (02/12/2026): aberto pelo link do resumo semanal ou dos niveis do dia (`source`).
  | 'weekly_digest_opened'
  | 'premarket_levels_opened'
  // Indique e ganhe (02/12/2026): copiar o link proprio nas Configuracoes.
  | 'referral_link_copied'
  | 'whats_new_viewed'
  | 'agenda_viewed'
  | 'clerk_load_failed'
  | 'agenda_filter_changed'
  | 'agenda_event_expanded'
  | 'whats_new_item_clicked'
  // Guia "How to use Tickrify" no topo das Novidades (10/12/2026).
  | 'guide_step_clicked'
  | 'guide_toggled'
  // Faixas do resultado (19/12/2026). Operacao aberta: { choice: check | closed | dismiss };
  // analise recente do mesmo ativo: { choice: compare | dismiss }.
  | 'open_trade_banner_shown'
  | 'open_trade_banner_choice'
  | 'recent_analysis_banner_shown'
  | 'recent_analysis_banner_choice'
  // Chat com o fundador (12/10/2026). Nunca leva o texto: so superficie,
  // nao lidas e tamanho. O envio confirmado e `chat_message_sent` (servidor).
  | 'chat_opened'
  | 'chat_message_submitted'
  // Mensagem do chat que nao foi aceita { status, code }.
  | 'chat_send_failed'
  // Market chat (16/12/2026). Nunca leva o texto. Nomes proprios: o `chat_message_sent`
  // e do chat com o fundador (servidor). Resposta: { symbol, timeframe, tools_used, ms_first_token, ms_total }.
  | 'market_chat_message_sent'
  | 'market_chat_answer_received'
  // Funil da demo anônima (/try) — Fase 0 de ativação:
  | 'demo_page_view'
  | 'demo_analysis_started'
  | 'demo_analysis_completed'
  // Falha da demo com o motivo (`code`). Antes so o limite era rastreado e 20
  // de 83 demos iniciadas em set/26 sumiam sem explicacao.
  | 'demo_analysis_failed'
  | 'demo_network_retry'
  | 'demo_after_viewed'
  | 'demo_limit_hit'
  | 'signup_from_demo'
  // Link da comunidade no Discord. `location`: footer_public | app.
  | 'community_clicked'
  | 'telegram_connect_clicked'
  | 'telegram_disconnect_clicked'
  // Notificacao no celular (30/11/2026). O inscrito de verdade e `push_subscribed` (servidor).
  | 'push_enable_clicked'
  | 'push_disable_clicked'
  | 'push_test_clicked'
  | 'push_permission_denied'
  | 'push_install_hint_viewed'
  | 'push_invite_viewed'
  | 'push_invite_dismissed'
  | 'analysis_ready_push_requested'
  // Print compartilhado de outro app (Android, pelo app instalado).
  | 'shared_chart_received'
  | 'watch_assets_edit_clicked'
  | 'watch_assets_saved'
  | 'watch_asset_alert_toggled'
  | 'watch_entry_clicked'
  | 'watch_entry_logged'
  | 'watch_entry_removed'
  | 'onboarding_quiz_viewed'
  | 'onboarding_quiz_answered'
  | 'onboarding_quiz_completed'
  | 'onboarding_quiz_skipped'
  | 'onboarding_quiz_cta_clicked'
  | 'watch_assets_analyze_clicked'
  | 'language_changed'
  | 'tour_tab_clicked'
  | 'demo_run';

// ─── Fila de pré-consentimento ────────────────────────────────────────────────
// O banner de cookies só é respondido DEPOIS que a rota já montou, e a rota que
// monta é justamente a que dispara `landing_view` / `demo_page_view`. Sem esta
// fila, o primeiro evento de todo visitante era descartado em silêncio e quem
// chegava, usava a demo e saía não gerava evento nenhum. Agora o evento espera
// o PostHog carregar (com ou sem cookies). Conversão de anúncio (adsOnly) fica
// na fila até o aceite e sai dela na recusa.
type Pending = { event: FunnelEvent | AdEvent | '$pageview'; props?: Record<string, unknown>; adsOnly?: boolean };

const PENDING_MAX = 20;
let pending: Pending[] = [];
let pendingIdentify: { userId: string; traits?: Record<string, unknown> } | null = null;

function enqueue(event: Pending['event'], props?: Record<string, unknown>, adsOnly = false): void {
  if (pending.length >= PENDING_MAX) return;
  pending.push({ event, props, adsOnly });
}

function flushPending(): void {
  if (!ready) return;

  applyAttributionContext();

  if (pendingIdentify && fullConsent) {
    const id = pendingIdentify;
    pendingIdentify = null;
    try {
      posthog.identify(id.userId, id.traits);
    } catch {
      /* noop */
    }
  }

  applyPlanContext();

  const queued = pending;
  pending = [];
  for (const item of queued) {
    // Conversão de anúncio só existe com aceite: sem ele, continua esperando.
    if (item.adsOnly && !fullConsent) {
      pending.push(item);
      continue;
    }
    // Meta Pixel e Google tag também estavam desligados quando o evento entrou na fila.
    if (item.event !== '$pageview') {
      trackMeta(item.event, item.props);
      trackGoogle(item.event, item.props);
    }
    if (item.adsOnly) continue;
    try {
      posthog.capture(item.event, item.props);
    } catch {
      /* noop */
    }
  }
}

export function track(event: FunnelEvent, props?: Record<string, unknown>): void {
  trackMeta(event, props);
  trackGoogle(event, props);
  if (!ready) {
    enqueue(event, props);
    return;
  }
  try {
    posthog.capture(event, props);
  } catch {
    /* noop */
  }
}

/** Convite da comunidade no Discord: o mesmo link no rodape do site e no app. */
export const COMMUNITY_URL = 'https://discord.gg/bztF6yzPK';

export function trackCommunityClick(location: 'footer_public' | 'app'): void {
  track('community_clicked', { location });
}

/**
 * `signup_started` uma vez por sessao do navegador. Ele nasce em tres lugares
 * (rota /sign-up, botao do cabecalho, CTA da /try) e as sub-rotas do Clerk
 * repetiam o da rota: o mesmo cadastro contava 2 ou 3 inicios.
 */
export function trackSignupStartedOnce(source: string): void {
  const key = 'tickrify_signup_started_sent';
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, source);
  } catch {
    /* storage bloqueado: melhor contar uma vez a mais do que nenhuma */
  }
  track('signup_started', { source });
}

/** Conversao so para Meta/Google Ads (ver AdEvent). Espera o consentimento como o resto. */
export function trackAdConversion(kind: 'signup' | 'purchase', props?: Record<string, unknown>): void {
  const event: AdEvent = kind === 'signup' ? 'ad_signup' : 'ad_purchase';
  trackMeta(event, props);
  trackGoogle(event, props);
  if (!ready) enqueue(event, props, true);
}

// ─── Origem (UTM/referrer) no PostHog ────────────────────────────────────────
// O PostHog so descobre UTM sozinho na URL do primeiro pageview DEPOIS do init,
// e o init espera o aceite de cookies: quando ele liga, a SPA ja trocou de rota
// e a UTM sumiu da barra. Medido em 21/09/2026: 0 eventos com utm_source e so
// 22 de 45 cadastros com origem no perfil. Agora a origem capturada pelo
// attribution.ts vai para o PostHog de duas formas:
//   - super propriedades (`utm_source`...): todo evento carrega o ultimo toque;
//   - perfil: `first_*` com $set_once (primeiro toque) e `last_*` com $set.
export type AttributionTouch = {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  clickId?: string;
  referrerDomain?: string;
  landingPath?: string;
};
let attributionContext: { first: AttributionTouch | null; last: AttributionTouch | null } | null = null;

function touchProps(touch: AttributionTouch | null, prefix: string): Record<string, string> {
  if (!touch) return {};
  const map: Array<[keyof AttributionTouch, string]> = [
    ['utmSource', 'utm_source'],
    ['utmMedium', 'utm_medium'],
    ['utmCampaign', 'utm_campaign'],
    ['utmContent', 'utm_content'],
    ['utmTerm', 'utm_term'],
    ['clickId', 'click_id'],
    ['referrerDomain', 'referrer_domain'],
    ['landingPath', 'landing_path'],
  ];
  const out: Record<string, string> = {};
  for (const [key, name] of map) {
    const value = touch[key];
    if (value) out[`${prefix}${name}`] = value;
  }
  return out;
}

function applyAttributionContext(): void {
  if (!ready || !attributionContext) return;
  const { first, last } = attributionContext;
  try {
    const current = touchProps(last ?? first, '');
    // Sem aceite: origem sim (UTM, referrer), identificador de clique nao.
    if (!fullConsent) delete current.click_id;
    if (Object.keys(current).length > 0) posthog.register(current);
    if (fullConsent) {
      posthog.setPersonProperties(touchProps(last, 'last_'), touchProps(first ?? last, 'first_'));
    }
  } catch {
    /* noop */
  }
}

export function setAttributionContext(first: AttributionTouch | null, last: AttributionTouch | null): void {
  if (!first && !last) return;
  attributionContext = { first, last };
  applyAttributionContext();
}

// Plano de quem esta logado, em TODO evento do navegador (super propriedade):
// sem isto, pagante e gratis faziam "a mesma coisa" na lista do PostHog e so o
// `analysis_completed` dizia o plano. Vem do /usage (useAnalysisLimit).
// `trial_day` (13/10/2026): dia de uso do trial de 3 dias (null fora dele). Vai
// em todo evento, inclusive no `upgrade_clicked`, para medir em que dia a
// pessoa clica para assinar.
export type PlanContext = { plan: string; billingCycle: string | null; isSubscriber: boolean; trialDay?: number | null };
let planContext: PlanContext | null = null;
const PLAN_KEYS = ['plan', 'billing_cycle', 'is_subscriber', 'trial_day'] as const;

function applyPlanContext(): void {
  if (!ready) return;
  try {
    if (!planContext) {
      for (const key of PLAN_KEYS) posthog.unregister(key);
      return;
    }
    posthog.register({
      plan: planContext.plan,
      billing_cycle: planContext.billingCycle,
      is_subscriber: planContext.isSubscriber,
      trial_day: planContext.trialDay ?? null,
    });
  } catch {
    /* noop */
  }
}

export function setPlanContext(context: PlanContext | null): void {
  planContext = context;
  applyPlanContext();
}

// Liga o usuário anônimo ao usuário logado (Clerk). Chamar no signup/login.

export function identifyUser(userId: string, traits?: Record<string, unknown>): void {
  if (!ready || !fullConsent) {
    // Sem isto, quem já estava logado quando aceitou os cookies ficava anônimo
    // para sempre: o efeito que chama esta função não roda de novo. Sem aceite
    // o identify espera: o modo sem cookies nunca liga visita a pessoa.
    pendingIdentify = { userId, traits };
    return;
  }
  try {
    posthog.identify(userId, traits);
  } catch {
    /* noop */
  }
}

// Chamar no logout para encerrar a sessão identificada.
export function resetAnalytics(): void {
  if (!ready) return;
  try {
    posthog.reset();
  } catch {
    /* noop */
  }
}

// Pageview manual para a SPA (chamado a cada mudança de rota).
export function trackPageview(path: string): void {
  if (typeof window !== 'undefined' && window.fbq) {
    try {
      window.fbq('track', 'PageView');
    } catch {
      /* noop */
    }
  }
  if (typeof window !== 'undefined' && window.gtag && GOOGLE_TARGETS.length > 0) {
    try {
      window.gtag('event', 'page_view', {
        send_to: GOOGLE_TARGETS,
        page_location: window.location.origin + path,
        page_path: path,
      });
    } catch {
      /* noop */
    }
  }
  const props = { $current_url: window.location.origin + path, path };
  if (!ready) {
    enqueue('$pageview', props);
    return;
  }
  try {
    posthog.capture('$pageview', props);
  } catch {
    /* noop */
  }
}
