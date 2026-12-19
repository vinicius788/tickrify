import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { displayAsset, type OpenTrade, type TradeCloseReason } from '@/lib/api';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { track } from '@/lib/analytics';

/**
 * Faixas do resultado (19/12/2026, regras em lib/result-notices.ts). Nenhuma
 * segura a analise: ignorar nao faz nada, fechar esconde.
 */
const ghost = 'inline-flex h-8 items-center rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-60';

function DismissButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="-mr-1 -mt-0.5 rounded-md p-1 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
    >
      <X className="h-4 w-4" />
    </button>
  );
}

/** Operacao aberta do mesmo ativo ha menos de 8 h. `onCheck` falta sem o print desta analise. */
export function OpenTradeBanner({ trade, onCheck, onClosed, onDismiss }: {
  trade: OpenTrade;
  onCheck?: () => Promise<void>;
  onClosed: (reason: TradeCloseReason) => Promise<void>;
  onDismiss: () => void;
}) {
  const { t } = useLanguage();
  const tt = t.trade;
  const [step, setStep] = useState<'ask' | 'reason'>('ask');
  const [reason, setReason] = useState<TradeCloseReason>('manual');
  const [busy, setBusy] = useState(false);
  useEffect(() => { track('open_trade_banner_shown', { canCheck: Boolean(onCheck) }); }, [trade.analysisId]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  };
  return (
    <div role="status" data-testid="open-trade-banner" className="flex items-start gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3">
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm text-[var(--text-primary)]">{tt.openTradeBanner.replace('{asset}', displayAsset(trade.symbol))}</p>
        {step === 'ask' ? (
          <div key="ask" className="flex flex-wrap gap-2">
            {onCheck ? (
              <button type="button" className={ghost} disabled={busy} onClick={() => void run(onCheck)}>
                <span key={busy ? 'busy' : 'idle'}>{busy ? tt.checking : tt.openTradeBannerCheck}</span>
              </button>
            ) : null}
            <button type="button" className={ghost} disabled={busy} onClick={() => setStep('reason')}>{tt.closedIt}</button>
          </div>
        ) : (
          <div key="reason" className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
              <span>{tt.closeReason}</span>
              <select
                value={reason}
                onChange={(e) => setReason(e.target.value as TradeCloseReason)}
                className="h-9 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--fill-2)] px-2 text-base text-[var(--text-primary)]"
              >
                <option value="target_hit">{tt.reasonTarget}</option>
                <option value="stop_hit">{tt.reasonStop}</option>
                <option value="breakeven">{tt.reasonBreakeven}</option>
                <option value="manual">{tt.reasonManual}</option>
                <option value="invalidated">{tt.reasonInvalidated}</option>
              </select>
            </label>
            <button type="button" className={ghost} disabled={busy} onClick={() => void run(() => onClosed(reason))}>{tt.save}</button>
          </div>
        )}
      </div>
      <DismissButton label={tt.bannerDismiss} onClick={onDismiss} />
    </div>
  );
}

/** Analise do mesmo ativo nas 2 h antes deste resultado: comparar liga as duas no setup. */
export function RecentAnalysisBanner({ symbol, minutesBefore, onCompare, onDismiss }: {
  symbol: string | null | undefined;
  minutesBefore: number;
  onCompare: () => Promise<void>;
  onDismiss: () => void;
}) {
  const { t } = useLanguage();
  const tt = t.trade;
  const [busy, setBusy] = useState(false);
  useEffect(() => { track('recent_analysis_banner_shown', { minutesBefore }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const h = Math.floor(minutesBefore / 60);
  const ago = h > 0
    ? tt.recentAgoHours.replace('{h}', String(h)).replace('{m}', String(minutesBefore % 60))
    : tt.recentAgoMinutes.replace('{n}', String(minutesBefore));
  const compare = async () => {
    setBusy(true);
    try { await onCompare(); } finally { setBusy(false); }
  };
  return (
    <div role="status" data-testid="recent-analysis-banner" className="flex items-start gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3">
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm text-[var(--text-primary)]">{tt.recentBanner.replace('{asset}', displayAsset(symbol)).replace('{time}', ago)}</p>
        <button type="button" className={ghost} disabled={busy} onClick={() => void compare()}>
          <span key={busy ? 'busy' : 'idle'}>{busy ? tt.recentComparing : tt.recentCompare}</span>
        </button>
      </div>
      <DismissButton label={tt.bannerDismiss} onClick={onDismiss} />
    </div>
  );
}
