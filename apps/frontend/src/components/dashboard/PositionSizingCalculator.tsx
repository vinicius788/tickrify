import { LOCALES } from '@/lib/i18n';
import { useMemo, useState } from 'react';
import { Calculator, ChevronDown } from 'lucide-react';
import { useLanguage } from '@/lib/i18n/LanguageContext';

interface PositionSizingCalculatorProps {
  entry: number | null;
  stopLoss: number | null;
  /** Abre ja expandida (usado no My Trades, onde o clique ja foi o pedido). */
  defaultOpen?: boolean;
  /** Cartao aberto do Analysis.dc.html (coluna direita do resultado). */
  variant?: 'inline' | 'card';
}

const RISK_SHORTCUTS = ['0.5', '1', '2'];

/**
 * Calculadora de position sizing — cálculo 100% no cliente, sem IA.
 * A partir do tamanho da conta e do risco por trade (%), calcula o tamanho
 * da posição usando a distância até o stop (|entry - stopLoss|).
 */
export function PositionSizingCalculator({ entry, stopLoss, defaultOpen = false, variant = 'inline' }: PositionSizingCalculatorProps) {
  const { t, language } = useLanguage();
  const labels = t.analysis.positionSizing;

  const [open, setOpen] = useState<boolean>(defaultOpen);
  const [accountSize, setAccountSize] = useState<string>('');
  const [riskPercent, setRiskPercent] = useState<string>('1');

  const hasLevels = entry !== null && stopLoss !== null && Math.abs(entry - stopLoss) > 0;

  const result = useMemo(() => {
    const account = Number(accountSize);
    const risk = Number(riskPercent);
    if (!hasLevels || !Number.isFinite(account) || account <= 0 || !Number.isFinite(risk) || risk <= 0) {
      return null;
    }
    const riskAmount = account * (risk / 100);
    const stopDistance = Math.abs((entry as number) - (stopLoss as number));
    const positionSize = riskAmount / stopDistance;
    if (!Number.isFinite(positionSize) || positionSize <= 0) {
      return null;
    }
    return { riskAmount, positionSize };
  }, [accountSize, riskPercent, hasLevels, entry, stopLoss]);

  const fmt = (n: number, max = 4) =>
    n.toLocaleString(LOCALES[language], { maximumFractionDigits: max });

  // text-base (16px): abaixo disso o iPhone da zoom no campo ao focar e a
  // pagina balanca enquanto a pessoa digita.
  const inputClass =
    'w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 tabular-nums text-base text-[var(--text-primary)] outline-none focus:border-[var(--signal-buy)]';

  if (variant === 'card') {
    const field = 'w-full min-w-0 rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5 tabular-nums text-base font-semibold text-[var(--text-primary)] outline-none focus:border-[var(--border-heavy)]';
    return (
      <section data-testid="position-size" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">{labels.title}</h3>
        <div className="mt-2.5 grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
            {labels.accountSize}
            <input type="number" inputMode="decimal" min={0} value={accountSize} onChange={(e) => setAccountSize(e.target.value)} placeholder="10000" className={field} />
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
            {labels.riskPercent}
            <input type="number" inputMode="decimal" min={0} step={0.1} value={riskPercent} onChange={(e) => setRiskPercent(e.target.value)} placeholder="1" className={field} />
          </label>
        </div>
        <div className="mt-1.5 flex justify-end gap-1" role="group" aria-label={labels.riskPercent}>
          {RISK_SHORTCUTS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={riskPercent === value}
              onClick={() => setRiskPercent(value)}
              className={`rounded-[10px] px-2.5 py-1.5 text-xs font-semibold tabular-nums transition-colors ${riskPercent === value ? 'bg-[var(--inverse-bg)] text-[var(--inverse-fg)]' : 'border border-[var(--border-default)] text-[var(--text-primary)] hover:bg-[var(--fill-2)]'}`}
            >
              {`${fmt(Number(value), 1)}%`}
            </button>
          ))}
        </div>
        {!hasLevels ? (
          <p key="nostop" className="mt-2.5 text-xs text-[var(--text-secondary)]">{labels.noStop}</p>
        ) : result ? (
          <div key="result" className="mt-2.5 flex flex-wrap justify-between gap-2 rounded-[12px] bg-[var(--inverse-bg)] px-3 py-3 text-xs text-[var(--inverse-fg)]">
            <span><span className="opacity-70">{labels.riskAmount}</span> <b className="tabular-nums">${fmt(result.riskAmount, 2)}</b></span>
            <span><span className="opacity-70">{labels.positionSize}</span> <b className="tabular-nums">{fmt(result.positionSize)}</b></span>
          </div>
        ) : (
          <p key="hint" className="mt-2.5 text-xs text-[var(--text-secondary)]">{labels.hint}</p>
        )}
      </section>
    );
  }

  return (
    <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-overlay)] px-2 py-2 text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-1.5 font-semibold text-[var(--text-primary)]"
        aria-expanded={open}
      >
        <span className="flex items-center gap-1.5">
          <Calculator className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          {labels.title}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 text-[var(--text-secondary)] transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {!open ? null : (
      <>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <label className="block">
          <span className="text-[var(--text-secondary)]">{labels.accountSize}</span>
          <input
            type="number"
            inputMode="decimal"
            min={0}
            value={accountSize}
            onChange={(e) => setAccountSize(e.target.value)}
            placeholder="10000"
            className={inputClass}
          />
        </label>
        <label className="block">
          <span className="text-[var(--text-secondary)]">{labels.riskPercent}</span>
          <input
            type="number"
            inputMode="decimal"
            min={0}
            step={0.1}
            value={riskPercent}
            onChange={(e) => setRiskPercent(e.target.value)}
            placeholder="1"
            className={inputClass}
          />
        </label>
      </div>

      {!hasLevels ? (
        <p className="mt-2 text-[var(--text-secondary)]">{labels.noStop}</p>
      ) : result ? (
        <div className="mt-2 space-y-1 border-t border-[var(--border-subtle)] pt-2">
          <div className="flex items-center justify-between">
            <span className="text-[var(--text-secondary)]">{labels.riskAmount}</span>
            <span className="tabular-nums font-semibold text-[var(--signal-sell)]">
              ${fmt(result.riskAmount, 2)}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[var(--text-secondary)]">{labels.positionSize}</span>
            <span className="tabular-nums font-semibold text-[var(--signal-buy)]">
              {fmt(result.positionSize)}
            </span>
          </div>
        </div>
      ) : (
        <p className="mt-2 text-[var(--text-secondary)]">{labels.hint}</p>
      )}
      </>
      )}
    </div>
  );
}

export default PositionSizingCalculator;
