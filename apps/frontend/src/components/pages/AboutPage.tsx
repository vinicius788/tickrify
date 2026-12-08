import { Link } from 'react-router-dom';
import SiteLayout from '@/components/layout/SiteLayout';
import { seoFor, useJsonLd, useSeo } from '@/hooks/useSeo';

const AboutPage = () => {
  useSeo(seoFor('/about'));
  useJsonLd('about', {
    '@context': 'https://schema.org',
    '@type': 'AboutPage',
    '@id': 'https://tickrify.com/about#webpage',
    name: 'About Tickrify',
    url: 'https://tickrify.com/about',
    about: {
      '@type': 'Organization',
      '@id': 'https://tickrify.com/#organization',
      name: 'Tickrify',
      founder: { '@type': 'Person', name: 'Vinicius Marques de Oliveira' },
      address: { '@type': 'PostalAddress', addressLocality: 'Belo Horizonte', addressCountry: 'BR' },
    },
  });

  return (
    <SiteLayout>
      <section className="site-about-hero site-sec-m">
        <div className="site-dots site-about-dots" aria-hidden="true" />
        <div className="site-about-hero-in">
          <div className="site-about-hero-text">
            <div className="site-reveal site-eyebrow">About</div>
            <h1 className="site-reveal site-h1" style={{ marginTop: 12 }}>About Tickrify</h1>
            <p className="site-lead">
              Tickrify is an independent, bootstrapped platform for AI chart analysis, built by Vinícius Marques de
              Oliveira in Belo Horizonte, Brazil.
            </p>
          </div>
          <div className="site-about-hero-mark">
            <img className="site-float" src="/logo.png" alt="" aria-hidden="true" />
          </div>
        </div>
      </section>

      <section className="site-sec site-sec-m" style={{ paddingTop: 0, paddingBottom: 100 }}>
        <div className="site-grid-3">
          <div className="site-card is-dark">
            <h3>No trade is an answer</h3>
            <p>The product is built to say wait. A read that keeps you out of a bad trade is doing its job.</p>
          </div>
          <div className="site-card">
            <h3>Measured in public</h3>
            <p>
              Eligible plans are graded on real candles and published on the <Link to="/accuracy">accuracy page</Link>,
              with sample size and method.
            </p>
          </div>
          <div className="site-card">
            <h3>You make the call</h3>
            <p>Tickrify outlines the scenario, the risk and the reasoning. The decision always stays with the trader.</p>
          </div>
        </div>
      </section>

      <section className="site-narrow site-prose site-sec-m" style={{ paddingBottom: 110 }}>
        <h2>What Tickrify does</h2>
        <p>
          Tickrify uses AI to analyze trading charts and identify market structures. Each analysis can outline a
          potential entry, stop-loss and targets, or describe the scenarios a trader may want to wait for when
          conditions do not support a setup.
        </p>
        <p>
          The product is designed to make technical reasoning easier to review. Traders remain responsible for
          evaluating the analysis and making their own decisions.
        </p>

        <h2>Company</h2>
        <p>
          Tickrify is an independent, bootstrapped startup and has not been formally incorporated. The founder is based
          in Belo Horizonte, Brazil.
        </p>
        <p>
          Tickrify’s future goal is to develop specialized agents using Claude to improve analytical precision,
          technical reasoning and the engineering behind each analysis. This is a development objective, not a current
          product feature.
        </p>
        <div className="site-actions" style={{ justifyContent: 'flex-start' }}>
          <a href="mailto:support@tickrify.com" className="site-btn site-btn-primary">
            support@tickrify.com
          </a>
          <Link to="/" className="site-btn site-btn-glass">
            See the product
          </Link>
        </div>
      </section>
    </SiteLayout>
  );
};

export default AboutPage;
