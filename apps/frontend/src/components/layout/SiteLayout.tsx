import { ReactNode, useEffect } from 'react';
import Header from '@/components/landing/Header';
import Footer from '@/components/landing/Footer';

export type SiteSection = 'tour' | 'how' | 'accuracy' | 'pricing' | 'blog' | 'affiliates' | null;

interface SiteLayoutProps {
  children: ReactNode;
  /** Item do menu marcado como página atual. */
  active?: SiteSection;
  /** Cabeçalho reduzido (só logo, idioma e entrar), usado na /try. */
  minimal?: boolean;
  /** Faixa acima do cabeçalho (oferta da landing). */
  banner?: ReactNode;
}

/**
 * Casca do site público. A classe tk-site carrega a paleta do site (index.css)
 * e é escopada: o painel continua em trading-tokens.css.
 */
const SiteLayout = ({ children, active = null, minimal = false, banner = null }: SiteLayoutProps) => {
  // Âncora vinda de outra página (/#tour): o navegador procura o alvo antes do
  // React montar a seção, então o salto é refeito uma vez depois da montagem.
  useEffect(() => {
    const { hash } = window.location;
    if (!hash || hash.length < 2) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  return (
    <div className="tk-site flex min-h-screen flex-col overflow-x-clip">
      {banner}
      <Header active={active} minimal={minimal} />
      <main className="flex-grow">{children}</main>
      <Footer />
    </div>
  );
};

export default SiteLayout;
