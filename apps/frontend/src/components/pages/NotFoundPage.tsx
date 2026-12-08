import { Link } from 'react-router-dom';
import SiteLayout from '@/components/layout/SiteLayout';
import { useLanguage } from '@/lib/i18n/LanguageContext';

/**
 * Página 404.
 *
 * Até 24/08/2026 o App não tinha rota curinga: qualquer link quebrado, link
 * antigo indexado ou erro de digitação renderizava uma TELA BRANCA, sem nem
 * cabeçalho para o visitante voltar. Agora cai aqui.
 */
const NotFoundPage = () => {
  const { t } = useLanguage();

  return (
    <SiteLayout>
      <section className="site-sec site-sec-m" style={{ paddingTop: 30, paddingBottom: 110 }}>
        <div className="site-404">
          <img className="site-float" src="/logo.png" alt="" aria-hidden="true" />
          <p className="site-404-code">404</p>
          <h1 className="site-h2 site-h2-48">This page took a stop loss.</h1>
          <p className="site-404-text">The link is broken or the page has moved. Nothing was lost from your account.</p>
          <div className="site-actions" style={{ marginTop: 24 }}>
            <Link to="/" className="site-btn site-btn-primary">Back to home</Link>
            <Link to="/try" className="site-btn site-btn-glass">{t.landing.footer.tryFree}</Link>
          </div>
        </div>
      </section>
    </SiteLayout>
  );
};

export default NotFoundPage;
