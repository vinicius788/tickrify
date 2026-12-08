import { useLanguage } from '@/lib/i18n/LanguageContext';
/**
 * Logo animada de carregamento (so o icone, sem o nome).
 *
 * Arquivo proprio porque sao dois lugares que carregam: o fallback das rotas
 * lazy (App.tsx) e a espera do Clerk (ProtectedRoute). A marca e a mesma
 * `public/mark.png` da casca do index.html, com o mesmo pulso (`ph-pulse`,
 * definido la): a logo fica na MESMA posicao nas tres fases, sem pular.
 */
const APP_PATH = /^\/(dashboard|demo|admin)(\/|$)/;

export function BrandLoader() {
  const { t } = useLanguage();
  // Site publico: fundo branco e marca escura. Area logada: fundo do tema e,
  // no escuro, a marca branca (a escura some no preto).
  const inApp = typeof window !== 'undefined' && APP_PATH.test(window.location.pathname);
  const light = typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light';
  const src = inApp && !light ? '/mark-white.png' : '/mark.png';
  return (
    <div className={`fixed inset-0 flex items-center justify-center ${inApp ? 'bg-[var(--bg)]' : 'bg-white'}`} role="status" aria-live="polite">
      <img src={src} alt="" width={64} height={77} className="h-[77px] w-[64px] object-contain ph-pulse-img" />
      <span className="sr-only">{t.interfaceExtras.loading}</span>
    </div>
  );
}

export default BrandLoader;
