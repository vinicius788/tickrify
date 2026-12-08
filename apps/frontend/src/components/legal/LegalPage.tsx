import { ReactNode, useEffect, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import SiteLayout from '@/components/layout/SiteLayout';

export interface LegalSection {
  /** Vira o id da âncora e o item do índice lateral. */
  id: string;
  title: string;
  body: ReactNode;
}

interface LegalPageProps {
  eyebrow: string;
  title: string;
  intro: string;
  /** Data escrita à mão, ver o comentário abaixo. */
  updated: string;
  sections: LegalSection[];
  /** Fecho da página (foro, lei aplicável, contato). */
  footer?: ReactNode;
}

/**
 * Casca comum das páginas legais: /terms, /privacy, /cookies e /risk.
 *
 * Existe para que as quatro tenham a mesma estrutura: cabeçalho, data de
 * vigência, índice fixo à esquerda e o texto numa coluna de leitura. Antes
 * cada página legal desenhava a própria marcação e nenhuma delas tinha
 * cabeçalho, rodapé ou índice.
 *
 * A data de atualização é sempre uma CONSTANTE vinda da página, nunca
 * `new Date()`. Uma página que se declara atualizada hoje, todo dia, afirma
 * algo falso para quem lê: ao editar o texto, mude a data na mão.
 */
const LEGAL_DOCS = [
  { to: '/privacy', label: 'Privacy Policy' },
  { to: '/terms', label: 'Terms of Service' },
  { to: '/cookies', label: 'Cookie Policy' },
  { to: '/risk', label: 'Risk disclosure' },
] as const;

/*
 * Secoes em <details> (modelo novo): a busca do navegador abre a secao
 * fechada sozinha, e o link com #ancora abre a secao certa ao chegar.
 */
const LegalPage = ({ eyebrow, title, intro, updated, sections, footer }: LegalPageProps) => {
  const { hash } = useLocation();
  const [openId, setOpenId] = useState<string | null>(() => sections[0]?.id ?? null);

  useEffect(() => {
    const id = decodeURIComponent(hash.replace(/^#/, ''));
    if (!id || !sections.some((section) => section.id === id)) return;
    setOpenId(id);
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
  }, [hash, sections]);

  return (
    <SiteLayout>
      <section className="site-legal-wrap site-sec-m">
        <aside className="site-legal-aside">
          <div className="site-eyebrow">{eyebrow}</div>
          <nav className="site-legal-docs" aria-label="Legal">
            {LEGAL_DOCS.map((doc) => (
              <NavLink key={doc.to} to={doc.to} className={({ isActive }) => (isActive ? 'is-active' : undefined)}>
                {doc.label}
              </NavLink>
            ))}
          </nav>
          <div className="site-legal-help">
            Questions about these terms? <a href="mailto:support@tickrify.com">support@tickrify.com</a>
          </div>
        </aside>

        <article className="site-legal-article">
          <h1 className="site-legal-title">{title}</h1>
          <div className="site-legal-updated">Last updated {updated}</div>
          <p className="site-legal-intro">{intro}</p>
          <div className="site-legal-sections">
            {sections.map((section) => (
              <details
                key={section.id}
                id={section.id}
                className="site-legal-sec"
                open={openId === section.id}
                onToggle={(e) => {
                  const isOpen = (e.currentTarget as HTMLDetailsElement).open;
                  setOpenId((prev) => (isOpen ? section.id : prev === section.id ? null : prev));
                }}
              >
                <summary>
                  <h2>{section.title}</h2>
                  <span aria-hidden="true" />
                </summary>
                <div className="site-legal-body">{section.body}</div>
              </details>
            ))}
          </div>
          {footer ? <div className="site-legal-footer">{footer}</div> : null}
        </article>
      </section>
    </SiteLayout>
  );
};

export default LegalPage;
