import { useEffect, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { SignInButton, SignedIn, SignedOut, useUser } from '@clerk/clerk-react';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { LANGUAGES, type Language } from '@/lib/i18n';
import { track } from '@/lib/analytics';
import type { SiteSection } from '@/components/layout/SiteLayout';

interface HeaderProps {
  /** Marca o item da página atual. */
  active?: SiteSection;
  /** Só logo, idioma e entrar (a /try existe para um clique). */
  minimal?: boolean;
}

export function SiteLanguageSelect() {
  const { language, setLanguage, t } = useLanguage();
  return (
    <label className="site-lang">
      <span className="sr-only">{t.landing.nav.language}</span>
      <select
        value={language}
        onChange={(event) => {
          const next = event.target.value as Language;
          setLanguage(next);
          track('language_changed', { language: next, from: language, surface: 'site' });
        }}
      >
        {LANGUAGES.map((lang) => (
          <option key={lang.code} value={lang.code}>
            {lang.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * Cabeçalho do site público, montado pelo SiteLayout em toda página pública.
 * Âncoras em "/#alvo": funcionam também fora da home.
 */
const Header = ({ active = null, minimal = false }: HeaderProps) => {
  const { isLoaded, user } = useUser();
  const signedIn = isLoaded && Boolean(user);
  const { t } = useLanguage();
  const n = t.landing.nav;
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname, hash } = useLocation();
  // Troca de página ou de âncora fecha o menu do celular.
  useEffect(() => setMenuOpen(false), [pathname, hash]);

  const links: { key: SiteSection; href: string; label: string; route?: boolean }[] = [
    { key: 'tour', href: '/#tour', label: n.product },
    { key: 'how', href: '/#how', label: n.how },
    { key: 'accuracy', href: '/accuracy', label: n.accuracy, route: true },
    { key: 'pricing', href: '/pricing', label: n.pricing, route: true },
    { key: 'blog', href: '/blog/', label: n.blog },
    { key: 'affiliates', href: '/affiliates', label: n.affiliates, route: true },
  ];

  return (
    <>
      <header className="site-header">
        <Link to="/" className="site-logo" aria-label="Tickrify">
          <img src="/mark.png" alt="" width={30} height={36} />
          <span>Tickrify</span>
        </Link>

        {minimal ? null : (
          <nav className="site-nav" aria-label="Main">
            {links.map((link) =>
              link.route ? (
                <Link key={link.href} to={link.href} aria-current={active === link.key ? 'page' : undefined}>
                  {link.label}
                </Link>
              ) : (
                <a key={link.href} href={link.href} aria-current={active === link.key ? 'page' : undefined}>
                  {link.label}
                </a>
              ),
            )}
          </nav>
        )}

        <div className="site-header-actions">
          <span className="site-header-lang">
            <SiteLanguageSelect />
          </span>
          {isLoaded ? (
            <>
              <SignedOut>
                <span className="site-header-login">
                  <SignInButton mode="modal">
                    <button type="button" className="site-link-btn">
                      {n.login}
                    </button>
                  </SignInButton>
                </span>
                <Link to="/try" className="site-btn site-btn-primary site-btn-sm">
                  {n.startFree}
                </Link>
              </SignedOut>
              <SignedIn>
                <Link to="/dashboard" className="site-btn site-btn-primary site-btn-sm">
                  {n.dashboard}
                </Link>
              </SignedIn>
            </>
          ) : (
            // Clerk ainda carregando (ou bloqueado): mesmo cabecalho de quem
            // nao entrou, com "Start free" sempre visivel como no modelo.
            <>
              <span className="site-header-login">
                <Link to="/sign-in" className="site-link-btn">
                  {n.login}
                </Link>
              </span>
              <Link to="/try" className="site-btn site-btn-primary site-btn-sm">
                {n.startFree}
              </Link>
            </>
          )}

          {minimal ? null : (
            <button
              type="button"
              aria-label={n.menu}
              aria-expanded={menuOpen}
              aria-controls="site-menu"
              className="site-burger"
              onClick={() => setMenuOpen((open) => !open)}
            >
              {menuOpen ? <X className="h-[18px] w-[18px]" /> : <Menu className="h-[18px] w-[18px]" />}
            </button>
          )}
        </div>
      </header>

      {/* Menu do celular: lista logo abaixo do cabeçalho, como no modelo. */}
      {menuOpen && !minimal ? (
        <nav id="site-menu" className="site-menu" aria-label={n.menu}>
          {links.map((link) =>
            link.route ? (
              <Link key={link.href} to={link.href} onClick={() => setMenuOpen(false)}>
                {link.label}
              </Link>
            ) : (
              <a key={link.href} href={link.href} onClick={() => setMenuOpen(false)}>
                {link.label}
              </a>
            ),
          )}
          {signedIn ? null : (
            <Link to="/sign-in" className="site-menu-login" onClick={() => setMenuOpen(false)}>
              {n.login}
            </Link>
          )}
          <div className="site-menu-lang">
            <SiteLanguageSelect />
          </div>
        </nav>
      ) : null}
    </>
  );
};

export default Header;
