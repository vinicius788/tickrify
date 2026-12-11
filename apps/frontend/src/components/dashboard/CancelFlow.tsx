import { useEffect, useRef, useState } from "react";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { formatMoney } from "@/lib/i18n";
import {
  CANCEL_REASONS,
  cancelFlowStep,
  cancelSubscription,
  pauseSubscription,
  switchToWeekly,
  type CancelFlowInfo,
  type CancelReason,
  type SubscriptionSummary,
} from "@/lib/stripe";

type Props = {
  subscription: SubscriptionSummary;
  getToken: () => Promise<string | null>;
  formatDate: (seconds: number | null) => string;
  /** Terminou (cancelou, pausou ou trocou): nova assinatura e o recado para a tela. */
  onDone: (next: SubscriptionSummary, message: string) => void;
  onClose: () => void;
};

type Busy = 'cancel' | 'pause' | 'weekly' | null;

/**
 * Fluxo de cancelamento (11/12/2026), aberto em Configuracoes: motivo (lista
 * fechada da Stripe e um campo livre opcional), depois pausar 1 mes ou passar
 * para o semanal no lugar de cancelar, e por fim cancelar no FIM do periodo
 * pago. O servidor registra os eventos (cancel_flow_started,
 * cancel_reason_submitted, cancel_saved, subscription_canceled) e grava o
 * motivo no banco e em `cancellation_details` na Stripe.
 */
const CancelFlow = ({ subscription, getToken, formatDate, onDone, onClose }: Props) => {
  const { t, language } = useLanguage();
  const s = t.settings;
  const c = s.cancelFlow;
  const [step, setStep] = useState<'reason' | 'offers'>('reason');
  const [reason, setReason] = useState<CancelReason | null>(null);
  const [comment, setComment] = useState('');
  const [info, setInfo] = useState<CancelFlowInfo | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  const pastDue = subscription.status === 'past_due' || subscription.status === 'unpaid';

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      try {
        const token = await getToken();
        if (token) setInfo(await cancelFlowStep(token, { step: 'started' }));
      } catch {
        /* sem ofertas: o cancelamento continua disponivel */
      }
    })();
  }, [getToken]);

  const submitReason = async () => {
    if (!reason) {
      setError(c.reasonRequired);
      return;
    }
    setError(null);
    setStep('offers');
    try {
      const token = await getToken();
      const text = comment.trim();
      if (token) setInfo(await cancelFlowStep(token, { step: 'reason', reason, ...(text ? { comment: text } : {}) }));
    } catch {
      /* registro do motivo falhou: o motivo vai de novo no cancelamento */
    }
  };

  const run = async (kind: Exclude<Busy, null>) => {
    if (busy || !reason) return;
    setBusy(kind);
    setError(null);
    try {
      const token = await getToken();
      if (!token) throw new Error('no token');
      if (kind === 'cancel') {
        const next = await cancelSubscription(token, reason, comment.trim() || undefined);
        onDone(next, s.statusCanceled.replace('{date}', formatDate(next.accessEndsAt)));
      } else if (kind === 'pause') {
        const next = await pauseSubscription(token, reason);
        onDone(next, s.paused.replace('{from}', formatDate(next.pause?.from ?? null)).replace('{until}', formatDate(next.pause?.until ?? null)));
      } else {
        const next = await switchToWeekly(token, 'cancel_flow', reason);
        onDone(next, pastDue ? s.switchedNow : s.switchedLater.replace('{date}', formatDate(subscription.currentPeriodEnd)));
      }
    } catch {
      setBusy(null);
      setError(s.actionFailed);
    }
  };

  const accessEnds = formatDate(info?.accessEndsAt ?? subscription.currentPeriodEnd);
  const offers = info?.offers ?? subscription.offers ?? { pause: false, switchWeekly: false };
  const weeklyPrice = info?.weeklyPrice ?? subscription.weeklyPrice ?? null;
  const weekly = offers.switchWeekly && weeklyPrice ? formatMoney(weeklyPrice.amount, weeklyPrice.currency, language) : null;

  const panel = 'rounded-xl border border-[var(--border-subtle)] bg-[var(--fill-2)] p-3.5';
  const primary = 'rounded-lg bg-[var(--inverse-bg)] px-4 py-2 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60';
  const secondary = 'rounded-lg border border-[var(--border-default)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-60';

  return (
    <div data-testid="cancel-flow" className="mt-4 flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-4">
      {step === 'reason' ? (
        <div key="reason" className="flex flex-col gap-3">
          <fieldset>
            <legend className="mb-2 text-sm font-semibold text-[var(--text-primary)]">{c.reasonTitle}</legend>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {CANCEL_REASONS.map((value) => (
                <label
                  key={value}
                  className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] hover:bg-[var(--fill-2)]"
                >
                  <input
                    type="radio"
                    name="cancel-reason"
                    value={value}
                    checked={reason === value}
                    onChange={() => { setReason(value); setError(null); }}
                  />
                  <span>{c.reasons[value]}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex flex-col gap-1.5 text-xs text-[var(--text-secondary)]">
            <span>{c.commentLabel}</span>
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value.slice(0, 1000))}
              rows={3}
              maxLength={1000}
              className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2 text-base text-[var(--text-primary)]"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void submitReason()} className={primary}>{c.continueCta}</button>
            <button type="button" onClick={onClose} className={secondary}>{c.keepPlan}</button>
          </div>
        </div>
      ) : (
        <div key="offers" className="flex flex-col gap-3">
          {offers.pause || weekly ? (
            <p key="offers-title" className="text-sm font-semibold text-[var(--text-primary)]">{c.offersTitle}</p>
          ) : null}
          {offers.pause ? (
            <div key="pause" className={panel}>
              <p className="text-sm font-semibold text-[var(--text-primary)]">{c.pauseTitle}</p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">{c.pauseBody.replace('{date}', accessEnds)}</p>
              <button type="button" onClick={() => void run('pause')} disabled={busy !== null} className={`mt-2.5 ${primary}`}>
                {busy === 'pause' ? '…' : c.pauseCta}
              </button>
            </div>
          ) : null}
          {weekly ? (
            <div key="weekly" className={panel}>
              <p className="text-sm font-semibold text-[var(--text-primary)]">{c.weeklyTitle.replace('{price}', weekly)}</p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                {pastDue ? c.weeklyBodyNow.replace('{price}', weekly) : c.weeklyBody.replace('{date}', accessEnds)}
              </p>
              <button type="button" onClick={() => void run('weekly')} disabled={busy !== null} className={`mt-2.5 ${primary}`}>
                {busy === 'weekly' ? '…' : c.weeklyCta}
              </button>
            </div>
          ) : null}
          <div className={panel}>
            <p className="text-sm font-semibold text-[var(--text-primary)]">{c.confirmTitle}</p>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
              {(pastDue ? c.confirmBodyPastDue : c.confirmBody).replace('{date}', accessEnds)}
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button type="button" onClick={() => void run('cancel')} disabled={busy !== null} className={secondary}>
                {busy === 'cancel' ? '…' : c.confirmCta}
              </button>
              <button type="button" onClick={onClose} disabled={busy !== null} className={primary}>{c.keepPlan}</button>
            </div>
          </div>
        </div>
      )}
      {error ? <p key="error" role="alert" className="text-sm" style={{ color: 'var(--signal-sell)' }}>{error}</p> : null}
    </div>
  );
};

export default CancelFlow;
