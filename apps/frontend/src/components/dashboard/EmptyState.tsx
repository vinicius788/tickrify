import { AlertTriangle } from 'lucide-react';


/**
 * Estado vazio que ENSINA em vez de se desculpar.
 *
 * Regra (27/07/2026): tela vazia não informa ausência — ela conta o que a tela
 * vai virar e oferece UMA ação. "Nenhum favorito ainda" não ajuda ninguém;
 * "seus setups salvos moram aqui" explica o valor antes de existir dado.
 *
 * Único componente para os três lugares (Diário, My Trades, Dashboard) —
 * se cada tela inventar o seu, elas divergem na primeira mudança de copy.
 */
interface EmptyStateProps {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  ctaLabel: string;
  onCta: () => void;
}

const EmptyState = ({ icon: Icon, title, description, ctaLabel, onCta }: EmptyStateProps) => (
  <div className="flex flex-col items-center gap-4 px-6 py-14 text-center">
    <div className="inline-flex h-12 w-12 items-center justify-center rounded-[14px] bg-[var(--inverse-bg)] text-[var(--inverse-fg)]">
      <Icon className="h-5 w-5" />
    </div>

    <div className="max-w-md space-y-2">
      <p className="text-lg font-bold tracking-[-0.03em] text-[var(--text-primary)]">{title}</p>
      <p className="text-sm leading-relaxed text-[var(--text-secondary)]">{description}</p>
    </div>

    <button
      type="button"
      onClick={onCta}
      className="mt-1 rounded-xl bg-[var(--inverse-bg)] px-4 py-2.5 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90"
    >
      {ctaLabel}
    </button>
  </div>
);

export default EmptyState;

/**
 * Carregando (AppStates, 10/12/2026): linhas cinzas no formato da lista, nunca
 * numero de exemplo. O texto fica para leitor de tela.
 */
export function LoadingState({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-2.5 px-4 py-5">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden="true" className="flex animate-pulse items-center gap-3">
          <span className="h-9 w-9 shrink-0 rounded-[10px] bg-[var(--fill-2)]" />
          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="h-3 rounded-full bg-[var(--fill-2)]" style={{ width: `${46 - i * 6}%` }} />
            <span className="h-2.5 rounded-full bg-[var(--fill-1)]" style={{ width: `${30 + i * 5}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** Erro ao carregar (AppStates): diz que nao carregou e oferece tentar de novo. Nunca finge lista vazia. */
export function ErrorState({ title, description, retryLabel, onRetry }: { title: string; description: string; retryLabel: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      <span className="inline-flex h-12 w-12 items-center justify-center rounded-[14px] bg-[var(--fill-2)] text-[var(--text-primary)]">
        <AlertTriangle className="h-5 w-5" aria-hidden="true" />
      </span>
      <div className="max-w-md space-y-1.5">
        <p className="text-base font-bold tracking-[-0.03em] text-[var(--text-primary)]">{title}</p>
        <p className="text-sm leading-relaxed text-[var(--text-secondary)]">{description}</p>
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="mt-1 rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] px-4 py-2.5 text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]"
      >
        {retryLabel}
      </button>
    </div>
  );
}
