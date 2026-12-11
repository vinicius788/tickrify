import { useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { TriangleAlert } from "lucide-react";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { LOCALES, formatMoney } from "@/lib/i18n";
import { getSubscription, openBillingPortal, type SubscriptionSummary } from "@/lib/stripe";
import { track } from "@/lib/analytics";

/**
 * Aviso de pagamento recusado (20/10/2026). Quem tem a renovacao recusada fica
 * `past_due` (ou `unpaid`). Desde 11/12/2026 o acesso fica por 7 dias de
 * carencia: o aviso diz ate quando, o botao abre o portal da Stripe para
 * trocar o cartao (e pagar a fatura em aberto) e, no mensal/anual, um link leva
 * a Configuracoes para passar para o semanal. Aparece no topo de qualquer area.
 *
 * Le `GET /stripe/subscription` (o mesmo de Configuracoes) uma vez por abertura
 * do painel. Quem nunca assinou recebe `null` (so consulta ao banco). Falha na
 * leitura nao mostra nada: o aviso e um reforco, nunca uma tela de erro.
 */
const PaymentFailedBanner = () => {
  const { t, language } = useLanguage();
  const s = t.settings;
  const { getToken: clerkGetToken } = useAuth();
  const getTokenRef = useRef(clerkGetToken);
  getTokenRef.current = clerkGetToken;

  const [subscription, setSubscription] = useState<SubscriptionSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const viewedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const token = await getTokenRef.current();
        if (!token) return;
        const subscription = await getSubscription(token);
        if (cancelled || !subscription || 'manualAccess' in subscription) return;
        const status = subscription.status;
        if ((status === 'past_due' || status === 'unpaid') && subscription.manageable) {
          setSubscription(subscription);
          if (!viewedRef.current) {
            viewedRef.current = true;
            track('billing_alert_viewed', { status });
          }
        }
      } catch {
        /* sem leitura, sem aviso */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!subscription) return null;
  const graceEndsAt = subscription.graceEndsAt ?? null;
  const message = graceEndsAt
    ? s.statusPastDueUntil.replace(
        '{date}',
        new Date(graceEndsAt * 1000).toLocaleDateString(LOCALES[language], { day: 'numeric', month: 'long' }),
      )
    : s.statusPastDue;
  const weekly = subscription.offers?.switchWeekly && subscription.weeklyPrice ? subscription.weeklyPrice : null;

  const openPortal = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    track('billing_alert_clicked');
    try {
      const token = await getTokenRef.current({ skipCache: true });
      if (!token) throw new Error('no token');
      await openBillingPortal(token, 'update_card');
    } catch {
      setBusy(false);
      setFailed(true);
    }
  };

  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-2xl border border-[var(--signal-sell-border)] bg-[var(--signal-sell-bg)] px-[18px] py-3.5 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-2.5">
        <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--signal-sell)' }} aria-hidden="true" />
        <div>
          <p className="text-sm font-bold text-[var(--signal-sell)]">{message}</p>
          {weekly ? (
            <a
              href="/dashboard/settings?billing=switch-weekly"
              onClick={() => track('billing_alert_weekly_clicked')}
              className="mt-1 inline-block text-xs font-semibold text-[var(--text-primary)] underline underline-offset-2"
            >
              {s.switchWeeklyCta.replace('{price}', formatMoney(weekly.amount, weekly.currency, language))}
            </a>
          ) : null}
          {failed ? <p className="mt-1 text-xs text-[var(--text-secondary)]">{s.actionFailed}</p> : null}
        </div>
      </div>
      <button
        type="button"
        onClick={() => void openPortal()}
        disabled={busy}
        className="shrink-0 rounded-xl bg-[var(--inverse-bg)] px-4 py-2.5 text-[13px] font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60"
      >
        {busy ? '…' : s.updateCard}
      </button>
    </div>
  );
};

export default PaymentFailedBanner;
