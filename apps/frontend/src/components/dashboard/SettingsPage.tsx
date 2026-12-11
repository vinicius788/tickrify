import { LANGUAGES, formatMoney, type Language } from '@/lib/i18n';
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "@clerk/clerk-react";
import { Link, useSearchParams } from "react-router-dom";
import { ExternalLink, Moon, RotateCcw, Sun } from "lucide-react";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { getSubscription, openBillingPortal, reactivateSubscription, switchToWeekly, type SubscriptionSummary } from "@/lib/stripe";
import { saveThemeToServer, useTheme, type Theme } from "@/lib/theme";
import { track } from "@/lib/analytics";
import NotificationsCard from "./NotificationsCard";
import ReferralCard from "./ReferralCard";
import CancelFlow from "./CancelFlow";

const DATE_LOCALES: Record<string, string> = {
  pt: 'pt-BR', en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ja: 'ja-JP',
};

type Load = 'loading' | 'ready' | 'failed';
const SUBSCRIPTION_TIMEOUT_MS = 20_000;

/**
 * Configuracoes (/dashboard/settings, 13/10/2026): conta e plano (status,
 * valor, proxima cobranca, portal da Stripe para cartao/faturas/cancelar e
 * reativar um cancelamento agendado) e aparencia (tema claro ou escuro).
 *
 * Cancelar e no fluxo proprio (`CancelFlow`: motivo, pausa ou semanal, fim do
 * periodo pago); o portal da Stripe ficou para cartao e faturas. Links do
 * e-mail de pagamento recusado: `?billing=update-card` abre o portal direto e
 * `?billing=switch-weekly` mostra a troca para o semanal com um clique.
 * O servidor recusa o portal para quem nao tem assinatura; a tela nem mostra.
 */
const SettingsPage = ({ eyebrow }: { eyebrow: ReactNode }) => {
  const { t, language, setLanguage } = useLanguage();
  const s = t.settings;
  const { getToken: clerkGetToken } = useAuth();
  // Le a assinatura so ao abrir a tela, mesmo que a funcao do Clerk mude de identidade.
  const getTokenRef = useRef(clerkGetToken);
  getTokenRef.current = clerkGetToken;
  const getToken = useCallback(() => getTokenRef.current(), []);
  const [theme, setTheme] = useTheme();
  const [load, setLoad] = useState<Load>('loading');
  const [subscription, setSubscription] = useState<SubscriptionSummary | null>(null);
  const [manualAccess, setManualAccess] = useState(false);
  const [busy, setBusy] = useState<'portal' | 'reactivate' | 'weekly' | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const billingIntent = searchParams.get('billing');
  const [weeklyPrompt, setWeeklyPrompt] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const formatDate = (seconds: number | null) =>
    seconds
      ? new Date(seconds * 1000).toLocaleDateString(DATE_LOCALES[language] ?? 'en-US', {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        })
      : '';

  // Teto da tela: a chamada da Stripe espera ate 45 s e tenta 2 vezes (checkout
  // em cold start); aqui, passou de 20 s, mostra o erro com "Tentar de novo".
  // Resposta que chega depois de outra leitura (ou do teto) e descartada.
  const seq = useRef(0);
  const refresh = useCallback(async (silent = false) => {
    const mine = ++seq.current;
    if (!silent) setLoad('loading');
    try {
      const result = await Promise.race([
        (async () => {
          const token = await getToken();
          if (!token) throw new Error('no token');
          return getSubscription(token);
        })(),
        new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('timeout')), SUBSCRIPTION_TIMEOUT_MS)),
      ]);
      if (mine !== seq.current) return;
      const manual = result !== null && 'manualAccess' in result;
      setManualAccess(manual);
      setSubscription(manual ? null : result);
      window.dispatchEvent(new Event('tickrify:analysis-created'));
      setLoad('ready');
    } catch {
      // Releitura ao voltar para a aba que falha mantem o que ja esta na tela.
      if (mine === seq.current && !silent) setLoad('failed');
    }
  }, [getToken]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onFocus = () => { void refresh(true); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  const openPortal = async (intent?: 'upgrade' | 'update_card') => {
    if (busy) return;
    setBusy('portal');
    setMessage(null);
    try {
      const token = await getToken();
      if (!token) throw new Error('no token');
      if (intent) await openBillingPortal(token, intent);
      else await openBillingPortal(token);
    } catch {
      setBusy(null);
      setMessage({ kind: 'error', text: s.actionFailed });
    }
  };

  // Links do e-mail de pagamento recusado. Lidos uma vez, depois de carregar a
  // assinatura, e tirados da URL (voltar do portal nao reabre o portal).
  const handledIntent = useRef(false);
  useEffect(() => {
    if (handledIntent.current || load !== 'ready' || !billingIntent) return;
    handledIntent.current = true;
    setSearchParams((params) => { params.delete('billing'); return params; }, { replace: true });
    if (!subscription) return;
    track('billing_email_link_opened', { intent: billingIntent, status: subscription.status });
    if (billingIntent === 'update-card' && subscription.manageable) void openPortal('update_card');
    if (billingIntent === 'switch-weekly' && subscription.offers?.switchWeekly && subscription.weeklyPrice) setWeeklyPrompt(true);
    // openPortal muda a cada render; o efeito roda uma vez so (handledIntent).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, billingIntent, subscription, setSearchParams]);

  const confirmWeekly = async () => {
    if (busy || !subscription) return;
    setBusy('weekly');
    setMessage(null);
    try {
      const token = await getToken();
      if (!token) throw new Error('no token');
      const next = await switchToWeekly(token, 'payment_failed');
      setSubscription(next);
      setWeeklyPrompt(false);
      setMessage({
        kind: 'ok',
        text: subscription.status === 'past_due' || subscription.status === 'unpaid'
          ? s.switchedNow
          : s.switchedLater.replace('{date}', formatDate(subscription.currentPeriodEnd)),
      });
    } catch {
      setMessage({ kind: 'error', text: s.actionFailed });
    } finally {
      setBusy(null);
    }
  };

  const reactivate = async () => {
    if (busy) return;
    setBusy('reactivate');
    setMessage(null);
    try {
      const token = await getToken();
      if (!token) throw new Error('no token');
      setSubscription(await reactivateSubscription(token));
      setMessage({ kind: 'ok', text: s.reactivated });
    } catch {
      setMessage({ kind: 'error', text: s.actionFailed });
    } finally {
      setBusy(null);
    }
  };

  const chooseLanguage = (next: Language) => {
    if (next === language) return;
    setLanguage(next);
    track('language_changed', { language: next, from: language, surface: 'settings' });
  };

  const chooseTheme = async (next: Theme) => {
    if (next === theme) return;
    setTheme(next);
    const token = await getToken().catch(() => null);
    if (token) void saveThemeToServer(token, next);
  };

  const cycleLabel =
    subscription?.billingCycle === 'weekly'
      ? s.cycleWeekly
      : subscription?.billingCycle === 'yearly'
        ? s.cycleYearly
        : s.cycleMonthly;
  const per =
    subscription?.billingCycle === 'weekly' ? s.perWeek : subscription?.billingCycle === 'yearly' ? s.perYear : s.perMonth;
  const price = subscription?.amount != null ? `${formatMoney(subscription.amount, subscription.currency, language)} / ${per}` : null;

  const status = subscription?.status ?? '';
  const ended = status === 'canceled' || status === 'incomplete_expired';
  const pastDue = status === 'past_due' || status === 'unpaid';
  const statusText = !subscription
    ? ''
    : ended
      ? s.statusEnded.replace('{date}', formatDate(subscription.accessEndsAt ?? subscription.currentPeriodEnd))
      : pastDue
        ? subscription.graceEndsAt
          ? s.statusPastDueUntil.replace('{date}', formatDate(subscription.graceEndsAt))
          : s.statusPastDue
        : subscription.cancelAtPeriodEnd
          ? s.statusCanceled.replace('{date}', formatDate(subscription.accessEndsAt))
          : subscription.pause
            ? s.statusPaused.replace('{from}', formatDate(subscription.pause.from)).replace('{until}', formatDate(subscription.pause.until))
            : s.statusActive.replace('{date}', formatDate(subscription.currentPeriodEnd));
  const statusTone = ended || pastDue || subscription?.cancelAtPeriodEnd || subscription?.pause ? 'var(--signal-hold)' : 'var(--signal-buy)';
  const weeklyLabel = subscription?.weeklyPrice ? formatMoney(subscription.weeklyPrice.amount, subscription.weeklyPrice.currency, language) : '';

  const card = 'rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-[18px]';
  const tile = 'rounded-xl bg-[var(--fill-2)] px-3 py-2.5';

  return (
    <div className="flex max-w-[880px] flex-col gap-2.5">
      <div className="mb-1.5">
        {eyebrow}
        <h1 className="mt-0.5 text-[26px] font-bold tracking-[-0.045em] text-[var(--text-primary)] md:text-[30px]">{s.title}</h1>
        <p className="mt-1.5 text-[13px] text-[var(--text-secondary)]">{s.sub}</p>
      </div>

      <section className={card} aria-labelledby="settings-account">
        <h2 id="settings-account" className="text-[15px] font-bold tracking-[-0.01em] text-[var(--text-primary)] mb-4">
          {s.accountTitle}
        </h2>

        {load === 'loading' ? (
          <p key="loading" className="text-sm text-[var(--text-secondary)]">{s.loading}</p>
        ) : load === 'failed' ? (
          <div key="failed" className="flex flex-col items-start gap-3">
            <p className="text-sm text-[var(--text-secondary)]">{s.loadFailed}</p>
            <button
              type="button"
              onClick={() => void refresh()}
              className="rounded-lg border border-[var(--border-default)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]"
            >
              {s.retry}
            </button>
          </div>
        ) : manualAccess ? (
          <p key="manual" data-testid="manual-access" className="flex items-center gap-2 text-base font-medium text-[var(--text-primary)]">
            <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: 'var(--signal-buy)' }} />
            <span>{s.manualAccess}</span>
          </p>
        ) : !subscription ? (
          <div key="none" className="flex flex-col items-start gap-3">
            <p className="text-sm text-[var(--text-secondary)]">{s.noSubscription}</p>
            <Link
              to="/dashboard/plans"
              className="rounded-lg bg-[var(--inverse-bg)] px-4 py-2 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90"
            >
              {s.seePlans}
            </Link>
          </div>
        ) : (
          <div key="subscription">
            <p className="mb-3 flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
              <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: statusTone }} />
              <span>{statusText}</span>
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className={tile}>
                <div className="text-[11px] text-[var(--text-secondary)]">{s.planLabel}</div>
                <div className="mt-0.5 text-sm font-semibold text-[var(--text-primary)]">{`Tickrify · ${cycleLabel}`}</div>
              </div>
              {price ? (
                <div key="price" className={tile}>
                  <div className="text-[11px] text-[var(--text-secondary)]">{s.priceLabel}</div>
                  <div className="mt-0.5 tabular-nums text-sm font-semibold text-[var(--text-primary)]">{price}</div>
                </div>
              ) : null}
              {ended ? null : (
                <div key="next" className={tile}>
                  <div className="text-[11px] text-[var(--text-secondary)]">{s.nextChargeLabel}</div>
                  <div className="mt-0.5 text-sm font-semibold text-[var(--text-primary)]">
                    {subscription.nextChargeAt ? formatDate(subscription.nextChargeAt) : s.nextChargeNone}
                  </div>
                </div>
              )}
            </div>

            {subscription.pendingPayment ? <p role="status">{s.pendingPayment}</p> : null}
            {subscription.scheduledChange ? <div role="status">
              <p>{s.scheduledChange.replace('{cycle}', subscription.scheduledChange.billingCycle === 'weekly' ? s.cycleWeekly : s.cycleMonthly).replace('{date}', formatDate(subscription.scheduledChange.effectiveAt))}</p>
            </div> : null}
            {ended ? (
              <div key="ended" className="mt-4 flex flex-col items-start gap-3 border-t border-[var(--border-subtle)] pt-4">
                <p className="text-sm text-[var(--text-secondary)]">{s.readMode}</p>
                <Link
                  to="/dashboard/plans"
                  className="rounded-lg bg-[var(--inverse-bg)] px-4 py-2 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90"
                >
                  {s.seePlans}
                </Link>
              </div>
            ) : (
              <div key="actions" className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="flex shrink-0 flex-wrap gap-2">
                  {subscription.canReactivate ? (
                    <button
                      key="reactivate"
                      type="button"
                      onClick={() => void reactivate()}
                      disabled={busy !== null}
                      className="inline-flex items-center gap-2 rounded-lg bg-[var(--inverse-bg)] px-4 py-2 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60"
                    >
                      <RotateCcw className="h-4 w-4" />
                      <span>{s.reactivate}</span>
                    </button>
                  ) : null}
                  {subscription.canChangePlans ? (
                    <button type="button" onClick={() => void openPortal('upgrade')} disabled={busy !== null}
                      className="rounded-lg bg-[var(--inverse-bg)] px-4 py-2 text-sm font-semibold text-[var(--inverse-fg)] disabled:opacity-60">
                      {s.upgradeMonthly}
                    </button>
                  ) : null}
                  {subscription.manageable ? (
                    <button
                      key={pastDue ? 'portal-card' : 'portal'}
                      type="button"
                      onClick={() => void openPortal(pastDue ? 'update_card' : undefined)}
                      disabled={busy !== null}
                      className="inline-flex items-center gap-2 rounded-[10px] bg-[var(--inverse-bg)] px-3.5 py-2 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60"
                    >
                      <span>{pastDue ? s.updateCard : s.manage}</span>
                      <ExternalLink className="h-3.5 w-3.5 opacity-70" />
                    </button>
                  ) : null}
                  {subscription.canCancel && !cancelOpen ? (
                    <button
                      key="cancel"
                      type="button"
                      onClick={() => { setCancelOpen(true); setMessage(null); }}
                      disabled={busy !== null}
                      className="rounded-[10px] border border-[var(--border-default)] px-3.5 py-2 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-60"
                    >
                      {s.cancel}
                    </button>
                  ) : null}
                </div>
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{subscription.canChangePlans ? s.planChangeHint : s.manageHint}</p>
              </div>
            )}
            {weeklyPrompt && weeklyLabel && !ended ? (
              <div key="weekly-prompt" data-testid="weekly-prompt" className="mt-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--fill-2)] p-3.5">
                <p className="text-sm font-semibold text-[var(--text-primary)]">{s.switchWeeklyNowTitle}</p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                  {pastDue
                    ? s.switchWeeklyNowBody.split('{price}').join(weeklyLabel)
                    : s.cancelFlow.weeklyBody.replace('{date}', formatDate(subscription.currentPeriodEnd))}
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void confirmWeekly()}
                    disabled={busy !== null}
                    className="rounded-lg bg-[var(--inverse-bg)] px-4 py-2 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60"
                  >
                    {busy === 'weekly' ? '…' : s.switchWeeklyConfirm}
                  </button>
                  <button
                    type="button"
                    onClick={() => setWeeklyPrompt(false)}
                    disabled={busy !== null}
                    className="rounded-lg border border-[var(--border-default)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]"
                  >
                    {s.switchWeeklyNotNow}
                  </button>
                </div>
              </div>
            ) : null}
            {cancelOpen && !ended ? (
              <CancelFlow
                key="cancel-flow"
                subscription={subscription}
                getToken={getToken}
                formatDate={formatDate}
                onClose={() => setCancelOpen(false)}
                onDone={(next, text) => {
                  setSubscription(next);
                  setCancelOpen(false);
                  setMessage({ kind: 'ok', text });
                  void refresh(true);
                }}
              />
            ) : null}
          </div>
        )}

        {message ? (
          <p
            key={`message-${message.kind}`}
            role="status"
            className="mt-3 text-sm"
            style={{ color: message.kind === 'ok' ? 'var(--signal-buy)' : 'var(--signal-sell)' }}
          >
            {message.text}
          </p>
        ) : null}
      </section>

      <NotificationsCard getToken={getToken} className={card} />

      <ReferralCard getToken={getToken} className={card} />

      <section className={`${card} grid gap-5 md:grid-cols-2`} aria-label={`${s.appearanceTitle} · ${t.language.select}`}>
        <div>
          <h2 id="settings-appearance" className="text-[15px] font-bold tracking-[-0.01em] text-[var(--text-primary)]">{s.appearanceTitle}</h2>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{s.appearanceSub}</p>
          <div role="radiogroup" aria-labelledby="settings-appearance" className="mt-3 inline-flex rounded-[12px] bg-[var(--fill-2)] p-1">
            {(['light', 'dark'] as const).map((option) => {
              const active = theme === option;
              return (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => void chooseTheme(option)}
                  className={`flex items-center gap-1.5 rounded-[9px] px-3.5 py-1.5 text-sm font-semibold transition-colors ${
                    active ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {option === 'dark' ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
                  <span>{option === 'dark' ? s.themeDark : s.themeLight}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div>
          <h2 id="settings-language" className="text-[15px] font-bold tracking-[-0.01em] text-[var(--text-primary)]">{t.language.select}</h2>
          <div role="radiogroup" aria-labelledby="settings-language" className="mt-3 flex flex-wrap gap-1.5">
            {LANGUAGES.map((lang) => {
              const active = language === lang.code;
              return (
                <button
                  key={lang.code}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  lang={lang.code}
                  onClick={() => chooseLanguage(lang.code)}
                  className={`rounded-full border px-3.5 py-1.5 text-sm font-semibold transition-colors ${
                    active
                      ? 'border-transparent bg-[var(--inverse-bg)] text-[var(--inverse-fg)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:bg-[var(--fill-2)]'
                  }`}
                >
                  {lang.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <p className="text-xs text-[var(--text-secondary)]">{s.help}</p>
    </div>
  );
};

export default SettingsPage;
