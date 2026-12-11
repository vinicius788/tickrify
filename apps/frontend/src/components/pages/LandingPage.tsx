import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import SiteLayout from '@/components/layout/SiteLayout';
import ProductTour from '@/components/landing/ProductTour';
import SiteFaq from '@/components/landing/SiteFaq';
import { PricingCards } from '@/components/pricing/PricingCards';
import { useFounderOffer } from '@/hooks/useFoundingOffer';
import { seoFor, useSeo } from '@/hooks/useSeo';
import { interpolate, LOCALES } from '@/lib/i18n';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { useTestimonials } from '@/lib/ratings';
import { track } from '@/lib/analytics';
import { warmupPaymentsApi } from '@/lib/api';

/** Código público da oferta de Natal (CLAUDE.md 6.2). */
const FOUNDER_CODE = 'CHRISTMAS';

const ArrowIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#0a0a0f" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

const CheckIcon = ({ color }: { color: string }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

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
        <h1 className="site-reveal site-h1-xl" style={{ animationDelay: '.15s' }}>
          <span className="site-words">
            <span className="site-words-roll">
              {h.words.map((word, index) => (
                <span key={word} style={index === 1 ? { color: 'var(--s-blue)' } : undefined}>
                  {word}
                </span>
              ))}
            </span>
          </span>
          <br />
          {h.titleEnd}
        </h1>
        <p className="sr-only">{h.seoLine}</p>
        <p className="site-reveal" style={{ animationDelay: '.3s' }}>
          {h.subPre}
          <strong>{h.subStrong}</strong>
          {h.subPost}
        </p>
        <div className="site-reveal site-actions site-hero-actions" style={{ animationDelay: '.45s' }}>
          <Link to="/try" className="site-btn site-btn-primary site-btn-arrow">
            {h.startFree}
            <span>
              <ArrowIcon />
            </span>
          </Link>
          <a href="#tour" className="site-btn site-btn-glass">
            {h.secondary}
          </a>
        </div>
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
            <span className="text-[13px]" style={{ color: 'var(--s-mute)' }}>XAUUSD · 15m</span>
            <span className="site-tag">{h.example}</span>
          </div>
          <div className="mt-3.5">
            <span className="site-verdict-pill">
              <i className="site-dot" style={{ background: 'var(--s-green)' }} />
              {h.exampleVerdict}
            </span>
          </div>
          <div className="site-levels">
            <div><small>{t.setups.entry}</small><b>2641.20</b></div>
            <div><small>{t.setups.stop}</small><b>2635.40</b></div>
            <div><small>{t.analysis.tp1}</small><b>2649.30</b></div>
          </div>
          <p className="mt-3.5 text-[13px]" style={{ color: 'var(--s-body)' }}>{h.exampleNote}</p>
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

function Verdicts() {
  const { t } = useLanguage();
  const v = t.landing.verdicts;
  // Nome dos vereditos como o resultado do app escreve.
  const names = t.analysis.states;
  const cards = [
    { cls: 'is-dark', dot: 'var(--s-green)', color: 'var(--s-green)', name: names.ENTER_NOW, title: v.enterTitle, body: v.enterBody },
    { cls: '', dot: 'var(--s-amber)', color: '#a35c00', name: names.WATCH, title: v.watchTitle, body: v.watchBody },
    { cls: '', dot: 'var(--s-red)', color: '#c42b30', name: names.NO_TRADE, title: v.noTitle, body: v.noBody },
  ];
  return (
    <section className="site-sec site-sec-m">
      <div className="site-eyebrow">{v.eyebrow}</div>
      <h2 className="site-h2" style={{ marginTop: 12, maxWidth: 760 }}>{v.title}</h2>
      <div className="site-grid-3" style={{ marginTop: 52 }}>
        {cards.map((card) => (
          <div key={card.title} className={`site-verdict-card ${card.cls}`}>
            <span style={{ color: card.color }}>
              <i className="site-dot" style={{ background: card.dot }} />
              {card.name}
            </span>
            <h3>{card.title}</h3>
            <p>{card.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * Depoimentos reais, publicados pelo admin com autorização do assinante. Sem
 * pelo menos dois publicados a seção não existe (CLAUDE.md 4.4).
 */
function Reviews() {
  const r = useLanguage().t.landing.reviews;
  const items = useTestimonials();
  if (items.length === 0) return null;
  return (
    <section id="reviews" className="site-sec site-sec-m" style={{ paddingTop: 60 }}>
      <div style={{ maxWidth: 640 }}>
        <div className="site-eyebrow">{r.eyebrow}</div>
        <h2 className="site-h2" style={{ marginTop: 12 }}>{r.title}</h2>
        <p className="site-lead" style={{ marginTop: 14 }}>{r.sub}</p>
      </div>
      <div className="site-reviews">
        {items.slice(0, 4).map((item, index) => (
          <figure key={index} className="site-glass site-review">
            <header>
              <span className="site-avatar">{(item.displayName ?? 'T').trim().charAt(0).toUpperCase() || 'T'}</span>
              <span className="min-w-0">
                <b className="block text-sm font-semibold">{item.displayName ?? r.user}</b>
                <span className="block text-xs" style={{ color: 'var(--s-mute)' }}>
                  {item.country ? `${r.user} · ${item.country}` : r.user}
                </span>
              </span>
            </header>
            <blockquote>&ldquo;{item.comment}&rdquo;</blockquote>
          </figure>
        ))}
      </div>
      <p className="site-note">{r.note}</p>
    </section>
  );
}

function Versus() {
  const v = useLanguage().t.landing.versus;
  return (
    <section className="site-sec site-sec-m" style={{ paddingTop: 90, paddingBottom: 90 }}>
      <div className="site-vs site-box-m">
        <h2 className="site-h2 site-h2-48">
          <span className="site-faint">{v.titleMuted}</span> {v.title}
        </h2>
        <p className="site-lead" style={{ marginTop: 14 }}>{v.sub}</p>
        <div className="site-vs-row">
          <div className="site-vs-card">
            <b className="block text-lg font-semibold">{v.themTitle}</b>
            <span className="mt-1.5 block text-sm" style={{ color: 'var(--s-mute)' }}>{v.themSub}</span>
            <div className="site-list">
              {v.them.map((line) => (
                <div key={line}>{line}</div>
              ))}
            </div>
          </div>
          <div className="site-vs-badge">vs</div>
          <div className="site-vs-card is-us">
            <div className="flex items-center gap-2.5">
              <img src="/mark.png" alt="" width={22} height={26} style={{ objectFit: 'contain' }} />
              <b className="text-lg font-semibold">Tickrify</b>
            </div>
            <span className="mt-1.5 block text-sm" style={{ color: 'var(--s-mute)' }}>{v.usSub}</span>
            <div className="site-list site-list-check">
              {v.us.map((line) => (
                <div key={line}>
                  <CheckIcon color="#0066ff" />
                  {line}
                </div>
              ))}
            </div>
          </div>
        </div>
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

function Receipts() {
  const r = useLanguage().t.landing.receipts;
  return (
    <section id="accuracy" className="site-sec site-sec-m" style={{ paddingTop: 0, paddingBottom: 110 }}>
      <div className="site-night site-receipts site-box-m">
        <div className="site-receipts-glow" aria-hidden="true" />
        <div className="relative" style={{ maxWidth: 560 }}>
          <div className="site-eyebrow" style={{ color: 'var(--s-green)' }}>{r.eyebrow}</div>
          <h2 className="site-h2 site-h2-50" style={{ marginTop: 12 }}>{r.title}</h2>
          <p className="site-lead" style={{ marginTop: 18, color: 'var(--s-night-mute)' }}>{r.sub}</p>
        </div>
        <Link to="/accuracy" className="site-btn site-btn-light relative">
          {r.cta}
        </Link>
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
  const { t } = useLanguage();
  const c = t.landing.close;
  return (
    <section id="affiliates" className="site-close site-sec-m">
      <div className="site-dots site-close-dots" aria-hidden="true" />
      <img className="site-float site-close-mark" src="/logo.png" alt="" aria-hidden="true" style={{ ['--r' as string]: '8deg' }} />
      <h2>{c.title}</h2>
      <div className="site-actions site-hero-actions relative" style={{ marginTop: 34 }}>
        <Link to="/try" className="site-btn site-btn-primary">
          {t.landing.hero.startFree}
        </Link>
        <Link to="/affiliates" className="site-btn site-btn-glass">
          {c.affiliate}
        </Link>
      </div>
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
      <Platforms />
      <Band />
      <Verdicts />
      <Reviews />
      <Versus />
      <ProductTour />
      <How />
      <Receipts />
      <Pricing />
      <Faq />
      <Close />
    </SiteLayout>
  );
};

export default LandingPage;
