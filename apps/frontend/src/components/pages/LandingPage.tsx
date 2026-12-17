import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@clerk/clerk-react';
import SiteLayout from '@/components/layout/SiteLayout';
import ProductTour from '@/components/landing/ProductTour';
import SiteFaq from '@/components/landing/SiteFaq';
import { PricingCards } from '@/components/pricing/PricingCards';
import { useFounderOffer } from '@/hooks/useFoundingOffer';
import { seoFor, useSeo } from '@/hooks/useSeo';
import { interpolate, LOCALES } from '@/lib/i18n';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { track } from '@/lib/analytics';
import { warmupPaymentsApi } from '@/lib/api';
import { MARKET_CHAT_PATH, MARKET_CHAT_SIGNUP_URL } from '@/lib/checkoutIntent';

/** Código público da oferta de Natal (CLAUDE.md 6.2). */
const FOUNDER_CODE = 'CHRISTMAS';

const ArrowIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#0a0a0f" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

type LandingCta = 'market_chat' | 'print_analysis';
const trackCta = (cta: LandingCta) => track('landing_cta_clicked', { cta });

/** Os dois botoes da landing (topo e fim): Market chat (cadastro antes, para quem nao tem conta) e analise de print. */
function LandingActions({ className, style }: { className: string; style?: CSSProperties }) {
  const { t } = useLanguage();
  const { isSignedIn } = useAuth();
  const h = t.landing.hero;
  return (
    <div className={className} style={style}>
      <Link
        to={isSignedIn ? MARKET_CHAT_PATH : MARKET_CHAT_SIGNUP_URL}
        className="site-btn site-btn-primary site-btn-arrow"
        onClick={() => trackCta('market_chat')}
      >
        {h.cta}
        <span>
          <ArrowIcon />
        </span>
      </Link>
      <Link to="/try" className="site-btn site-btn-glass" onClick={() => trackCta('print_analysis')}>
        {h.secondary}
      </Link>
    </div>
  );
}

/** Faixa do Founding Member: só existe enquanto o servidor diz que a oferta vale. */
function FounderBanner() {
  const { t, language } = useLanguage();
  const promo = t.landing.promo;
  const offer = useFounderOffer(FOUNDER_CODE);
  const [copied, setCopied] = useState(false);
  if (!offer) return null;

  const date = offer.expiresAt
    ? new Date(offer.expiresAt * 1000).toLocaleDateString(LOCALES[language], { month: 'short', day: 'numeric' })
    : '';
  const copy = () => {
    void navigator.clipboard?.writeText(FOUNDER_CODE).catch(() => undefined);
    setCopied(true);
  };

  return (
    <div className="site-promo">
      <div className="site-glass">
        <Link to={`/pricing?offer=${FOUNDER_CODE}`}>
          <b>{promo.title}</b>
        </Link>
        <span>{interpolate(promo.text, { price: `$${offer.priceUsd}`, date })}</span>
        <code>
          {FOUNDER_CODE}
          <button type="button" onClick={copy}>
            <span key={copied ? 'copied' : 'copy'}>{copied ? promo.copied : promo.copy}</span>
          </button>
        </code>
      </div>
    </div>
  );
}

function Hero() {
  const { t } = useLanguage();
  const h = t.landing.hero;
  return (
    <section id="top" className="site-hero site-sec-m">
      <div className="site-dots site-hero-dots" aria-hidden="true" />
      <div className="site-float site-hero-mark site-hero-mark-left" aria-hidden="true"><img src="/logo.png" width="507" height="607" decoding="async" fetchPriority="high" alt="" aria-hidden="true" /></div>
      <div className="site-float site-hero-mark site-hero-mark-right" aria-hidden="true"><img src="/logo.png" width="507" height="607" decoding="async" fetchPriority="high" alt="" aria-hidden="true" /></div>

      <div className="site-hero-copy">
        <div className="site-reveal site-chip">
          <span className="site-live" />
          {h.badge}
        </div>
        <h1 className="site-reveal site-h1" style={{ animationDelay: '.15s' }}>
          {h.titleTop}
          <br />
          <span style={{ color: 'var(--s-blue)' }}>{h.titleBottom}</span>
        </h1>
        <p className="sr-only">{h.seoLine}</p>
        <p className="site-reveal" style={{ animationDelay: '.3s' }}>{h.sub}</p>
        <LandingActions className="site-reveal site-actions site-hero-actions" style={{ animationDelay: '.45s' }} />
        <p className="site-reveal site-hero-note" data-disclaimer="" style={{ animationDelay: '.5s' }}>{h.disclaimer}</p>
        <div className="site-reveal site-stats" style={{ animationDelay: '.6s' }}>
          {h.stats.map(([value, label]) => (
            <div key={label}>
              <b>{value}</b>
              <span>{label}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="site-floats">
        <div className="site-glass site-float site-fcard site-fcard-1" style={{ ['--r' as string]: '-2deg', animationDuration: '11s' }}>
          <div className="flex items-center justify-between">
            <span className="text-[13px]" style={{ color: 'var(--s-mute)' }}>{h.chatTitle}</span>
            <span className="site-tag">{h.example}</span>
          </div>
          <p className="mt-3.5 text-[15px] font-semibold leading-[1.35]">{h.chatQuestion}</p>
          <p className="mt-2.5 text-[13px] leading-[1.5]" style={{ color: 'var(--s-body)' }}>{h.chatAnswer}</p>
        </div>
        <div className="site-glass site-float site-fcard site-fcard-2 site-hide-m" style={{ ['--r' as string]: '1.5deg', animationDelay: '-3s', animationDuration: '12s' }}>
          <b className="block text-[17px] font-semibold tracking-[-0.02em]">{h.habitTitle}</b>
          <p className="mt-1 text-[13px]" style={{ color: 'var(--s-mute)' }}>{h.habitSub}</p>
          <p className="mt-4 text-[15px] leading-[1.4]">{h.habitBody}</p>
        </div>
        <div className="site-glass site-float site-fcard site-fcard-3 site-hide-m" style={{ ['--r' as string]: '-1deg', animationDelay: '-6s', animationDuration: '10s' }}>
          <span className="site-icon-tile">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#2ee66b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />
            </svg>
          </span>
          <div>
            <b className="block text-sm font-semibold">{h.alertTitle}</b>
            <span className="mt-[3px] block text-xs" style={{ color: 'var(--s-mute)' }}>{h.alertSub}</span>
          </div>
        </div>
      </div>
    </section>
  );
}

function Platforms() {
  const p = useLanguage().t.landing.platforms;
  const items = p.items.map(([name, kind]) => ({ name, kind, initials: initialsOf(name) }));
  return (
    <section className="site-platforms site-sec-m">
      <div className="site-wrap site-split-head">
        <h2 className="site-h2 site-h2-52">
          <span className="site-faint">{p.titleMuted}</span> {p.title}
        </h2>
        <p className="site-lead" style={{ maxWidth: 380 }}>{p.sub}</p>
      </div>
      <div className="site-marquee" aria-hidden="true">
        <div className="site-marquee-track">
          {[...items, ...items].map((item, index) => (
            <div key={index} className="site-glass site-marquee-item">
              <i>{item.initials}</i>
              <span>
                <b>{item.name}</b>
                <small>{item.kind}</small>
              </span>
            </div>
          ))}
        </div>
      </div>
      <ul className="sr-only">
        {items.map((item) => (
          <li key={item.name}>{item.name}</li>
        ))}
      </ul>
    </section>
  );
}

/** Sigla do quadradinho: "MetaTrader 5" -> M5, "TradingView" -> TV, "Bybit" -> By. */
function initialsOf(name: string): string {
  const caps = name.replace(/[^A-Z0-9]/g, '');
  if (caps.length >= 2) return `${caps[0]}${caps[caps.length - 1]}`;
  if (name.length > 1 && /[a-z]/.test(name[1]) && name.length <= 5) return name.slice(0, 2);
  return name[0];
}

function Band() {
  const b = useLanguage().t.landing.band;
  return (
    <section className="site-night site-band site-sec-m">
      <div className="site-band-glow" aria-hidden="true" />
      <img className="site-float site-band-mark" src="/mark-white.png" alt="" aria-hidden="true" />
      <div className="relative mx-auto max-w-[1100px] text-center">
        <h2 className="site-h2-xl">{b.title}</h2>
        <p>{b.sub}</p>
      </div>
    </section>
  );
}

/** Os tres blocos do que a Tickrify entrega: Market chat, analise de print e controle de risco. */
function Features() {
  const f = useLanguage().t.landing.features;
  return (
    <section id="features" className="site-sec site-sec-m">
      <div className="site-eyebrow">{f.eyebrow}</div>
      <h2 className="site-h2" style={{ marginTop: 12, maxWidth: 760 }}>{f.title}</h2>
      <div className="site-grid-3" style={{ marginTop: 52 }}>
        {f.items.map(([title, body], index) => (
          <div key={title} className="site-step">
            <span>{String(index + 1).padStart(2, '0')}</span>
            <h3>{title}</h3>
            <p>{body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function How() {
  const h = useLanguage().t.landing.how;
  return (
    <section id="how" className="site-sec site-sec-m" style={{ paddingTop: 110, paddingBottom: 110 }}>
      <h2 className="site-h2">
        {h.title} <span className="site-faint">{h.titleMuted}</span>
      </h2>
      <div className="site-grid-3" style={{ marginTop: 50 }}>
        {h.steps.map(([title, body], index) => (
          <div key={title} className="site-step">
            <span>{String(index + 1).padStart(2, '0')}</span>
            <h3>{title}</h3>
            <p>{body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function Pricing() {
  const p = useLanguage().t.landing.pricing;
  const ref = useRef<HTMLElement | null>(null);

  // Acorda a API de pagamentos (o Render hiberna) já na landing, antes do clique.
  useEffect(() => {
    warmupPaymentsApi();
  }, []);

  // Quem vê o preço na home conta no funil: uma vez por carga, quando a seção
  // entra de fato na tela.
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    let seen = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (seen || !entries.some((entry) => entry.isIntersecting)) return;
        seen = true;
        track('pricing_section_viewed', { source: 'landing_section' });
        observer.disconnect();
      },
      { threshold: 0.4 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <section id="pricing" ref={ref} className="site-sec site-sec-m text-center" style={{ paddingTop: 40, paddingBottom: 110 }}>
      <h2 className="site-h2 site-h2-60">
        {p.title} <span className="site-faint">{p.titleMuted}</span>
      </h2>
      <p className="site-lead" style={{ marginTop: 16 }}>{p.sub}</p>
      <div style={{ marginTop: 30 }}>
        <PricingCards />
      </div>
    </section>
  );
}

function Faq() {
  const f = useLanguage().t.landing.faq;
  return (
    <section className="site-narrow site-sec-m" style={{ paddingBottom: 110 }}>
      <h2 className="site-h2 site-h2-44" style={{ marginBottom: 28 }}>{f.title}</h2>
      <SiteFaq items={f.items.map(([q, a]) => ({ q, a }))} />
    </section>
  );
}

function Close() {
  const c = useLanguage().t.landing.close;
  return (
    <section id="close" className="site-close site-sec-m">
      <div className="site-dots site-close-dots" aria-hidden="true" />
      <img className="site-float site-close-mark" src="/logo.png" alt="" aria-hidden="true" style={{ ['--r' as string]: '8deg' }} />
      <h2>{c.title}</h2>
      <LandingActions className="site-actions site-hero-actions relative" style={{ marginTop: 34 }} />
      <p className="relative" style={{ marginTop: 18, fontSize: 14, color: 'var(--s-mute)' }}>{c.trial}</p>
    </section>
  );
}

const LandingPage = () => {
  // Canonical da home: sem ele cada variação de UTM vira URL distinta.
  useSeo(seoFor('/'));

  return (
    <SiteLayout banner={<FounderBanner />} active={null}>
      <Hero />
      <Features />
      <Platforms />
      <Band />
      <ProductTour />
      <How />
      <Pricing />
      <Faq />
      <Close />
    </SiteLayout>
  );
};

export default LandingPage;
