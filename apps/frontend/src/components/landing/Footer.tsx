import { Instagram } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { DiscordIcon } from '@/components/ui/DiscordIcon';
import { COMMUNITY_URL, trackCommunityClick } from '@/lib/analytics';

const XBrandIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor" className="h-[14px] w-[14px]">
    <path d="M18.901 1.153h3.68l-8.04 9.19 9.456 12.504h-7.403l-5.793-7.57-6.63 7.57H.49l8.6-9.83L0 1.154h7.595l5.243 6.932 6.063-6.933Zm-1.29 19.512h2.04L6.486 3.258H4.298l13.313 17.407Z" />
  </svg>
);

/**
 * Rodapé do site público. A coluna Legal é obrigatória (a Stripe exige termos
 * e política de cancelamento públicos). /for/, /tools/ e /blog/ são estáticos
 * de public/, servidos fora do router: por isso <a> e não <Link>.
 */
const Footer = () => {
  const { t } = useLanguage();
  const f = t.landing.footer;

  return (
    <footer className="site-footer">
      <div className="site-footer-top">
        <div className="site-footer-brand">
          <div>
            <img src="/mark.png" alt="" width={26} height={31} />
            <strong>Tickrify</strong>
          </div>
          <p>{f.tagline}</p>
          <div className="site-social">
            <a href="https://x.com/tickrify" target="_blank" rel="noreferrer" aria-label="X">
              <XBrandIcon />
            </a>
            <a href="https://instagram.com/tickrify" target="_blank" rel="noreferrer" aria-label="Instagram">
              <Instagram className="h-4 w-4" />
            </a>
            <a href={COMMUNITY_URL} target="_blank" rel="noopener noreferrer" aria-label={f.community} onClick={() => trackCommunityClick('footer_public')}>
              <DiscordIcon />
            </a>
          </div>
        </div>

        <div className="site-footer-cols">
          <div>
            <h2>{f.product}</h2>
            <a href="/#tour">{f.tour}</a>
            <Link to="/pricing">{f.pricing}</Link>
            <Link to="/accuracy">{f.accuracy}</Link>
            <a href="/tools/">{f.calculators}</a>
            <Link to="/try">{f.tryFree}</Link>
          </div>
          <div>
            <h2>{f.markets}</h2>
            <a href="/for/gold/">{f.gold}</a>
            <a href="/for/forex/">{f.forex}</a>
            <a href="/for/bitcoin/">{f.crypto}</a>
            <a href="/for/indices/">{f.indices}</a>
            <a href="/for/tradingview/">{f.tradingview}</a>
            <a href="/for/metatrader/">{f.metatrader}</a>
          </div>
          <div>
            <h2>{f.company}</h2>
            <Link to="/about">{f.about}</Link>
            <a href="/blog/">{f.blog}</a>
            <Link to="/affiliates">{f.affiliates}</Link>
            <a href="mailto:support@tickrify.com">{f.support}</a>
            <a href={COMMUNITY_URL} target="_blank" rel="noopener noreferrer" onClick={() => trackCommunityClick('footer_public')}>
              {f.community}
            </a>
          </div>
          <div>
            <h2>{f.legal}</h2>
            <Link to="/terms">{f.terms}</Link>
            <Link to="/privacy">{f.privacy}</Link>
            <Link to="/cookies">{f.cookies}</Link>
            <Link to="/risk">{f.risk}</Link>
            {/* Cancelamento e reembolso são a cláusula dos Termos, não uma página à parte. */}
            <Link to="/terms#refunds">{f.refund}</Link>
          </div>
        </div>
      </div>
      <div className="site-footer-legal">
        <p>{f.disclaimer}</p>
        <p>
          © {new Date().getFullYear()} Tickrify. {f.rights}
        </p>
      </div>
    </footer>
  );
};

export default Footer;
