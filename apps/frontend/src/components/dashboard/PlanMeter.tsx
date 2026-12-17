import { useEffect, useRef, useState } from 'react';
import { useAnalysisLimit } from '@/hooks/useAnalysisLimit';
import { useTicks } from '@/hooks/useTicks';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import AnalysisCounter, { PLAN_LABELS, PLAN_TICKS } from '@/components/dashboard/AnalysisCounter';

/**
 * Saldo do painel no visual novo (07/12/2026): cartao pequeno na barra
 * lateral e pilula no topo do celular. Clicar abre o cartao completo do plano
 * (AnalysisCounter: renovacao, "Manage subscription", assinar).
 *
 * O numero e o que o servidor ja manda: assinante = saldo/ticks do plano;
 * trial = restantes hoje/limite de hoje; gratis = restantes/total; plano Free =
 * a analise da semana (0 ou 1 de 1).
 */
type Meter = { label: string; value: number | null; max: number | null };

function useMeter(): Meter | null {
  const { t } = useLanguage();
  const c = t.counter;
  const { isUnlimited, plan, total, remaining, trial, freePlan, isLoading, isUnavailable } = useAnalysisLimit();
  const { balance } = useTicks();
  if (isLoading || isUnavailable || !plan) return null;
  if (isUnlimited) {
    const max = PLAN_TICKS[plan] ?? 0;
    return { label: `${c.planPrefix} ${PLAN_LABELS[plan] ?? 'Pro'}`, value: Math.max(0, Math.floor(balance)), max: max > 0 ? max : null };
  }
  if (freePlan) return { label: t.freePlan.name, value: freePlan.available ? 1 : 0, max: 1 };
  if (trial && trial.status !== 'ended') {
    return { label: c.trialTitle, value: Math.max(0, trial.remainingToday), max: Math.max(1, trial.limitToday) };
  }
  if (trial) return { label: c.trialTitle, value: null, max: null };
  const limit = total > 0 ? total : 3;
  return { label: c.freeTitle, value: Number.isFinite(remaining) ? Math.max(0, remaining) : null, max: limit };
}

function usePopover() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return { open, setOpen, rootRef };
}

export function PlanMeter({ variant }: { variant: 'side' | 'pill' }) {
  const { t } = useLanguage();
  const meter = useMeter();
  const { open, setOpen, rootRef } = usePopover();
  if (!meter) return null;
  const pct = meter.value !== null && meter.max ? Math.max(0, Math.min(100, (meter.value / meter.max) * 100)) : 0;

  if (variant === 'pill') {
    return (
      <div ref={rootRef} className="relative shrink-0">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="dialog"
          className="whitespace-nowrap rounded-full border border-[var(--border-default)] bg-[var(--bg-card)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-primary)]"
        >
          {meter.value !== null ? (
            <span key="n">{t.nav.leftShort.replace('{n}', String(meter.value))}</span>
          ) : (
            <span key="label">{meter.label}</span>
          )}
        </button>
        {open ? (
          <div role="dialog" aria-label={meter.label} className="absolute right-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-24px)]">
            <AnalysisCounter />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="relative mx-1 mt-3.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="tk-hov block w-full rounded-xl border border-[var(--border-subtle)] p-3 text-left"
      >
        <span className="flex justify-between gap-1.5 text-[11px] text-[var(--text-faint)]">
          <span key="label" className="truncate">{meter.label}</span>
        </span>
        {meter.value !== null ? (
          <span key="n" className="mt-1 block text-[19px] font-bold leading-tight tracking-[-0.04em] text-[var(--text-primary)] tabular-nums">
            {String(meter.value)}
            {meter.max ? <span className="text-xs font-medium text-[var(--text-ghost)]">{` / ${meter.max}`}</span> : null}
          </span>
        ) : null}
        {meter.max ? (
          <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-[var(--fill-3)]">
            <span className="block h-full bg-[var(--text-primary)]" style={{ width: `${pct}%` }} />
          </span>
        ) : null}
      </button>
      {open ? (
        <div role="dialog" aria-label={meter.label} className="absolute bottom-0 left-full z-50 ml-3 w-72">
          <AnalysisCounter />
        </div>
      ) : null}
    </div>
  );
}
