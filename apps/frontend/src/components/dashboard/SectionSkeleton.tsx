/**
 * Lugar reservado de uma secao do inicio que chega depois (espelho, recap):
 * altura aproximada da secao pronta, sem texto. Se a resposta disser que nao
 * ha nada, some; como fica abaixo do Hoje, nada acima se move.
 */
export function SectionSkeleton({ testId }: { testId: string }) {
  return (
    <div
      aria-hidden="true"
      data-testid={testId}
      className="min-h-[220px] animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5"
    >
      <div className="h-3 w-32 rounded bg-[var(--fill-2)]" />
      <div className="mt-2 h-3 w-56 rounded bg-[var(--fill-2)]" />
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className="h-24 rounded-xl bg-[var(--fill-2)]" />
        <div className="h-24 rounded-xl bg-[var(--fill-2)]" />
      </div>
    </div>
  );
}
