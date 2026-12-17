import { useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { freePlanNoticeText, useAnalysisLimit, type UserPlan } from "@/hooks/useAnalysisLimit";
import { useTicks } from "@/hooks/useTicks";
import { Coins, Crown, Gift, TriangleAlert, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Link } from "react-router-dom";
import { openBillingPortal } from "@/lib/stripe";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { track } from "@/lib/analytics";
import { PlanUnavailableNotice } from './PlanUnavailableNotice';
import TrialDetails from './TrialDetails';

export const PLAN_LABELS: Record<UserPlan, string> = {
  free: 'Free',
  starter: 'Starter',
  pro: 'Pro',
  elite: 'Elite',
  weekly: 'Weekly',
};

export const PLAN_TICKS: Record<UserPlan, number> = {
  free: 0,
  starter: 200,
  pro: 150,
  elite: 400,
  weekly: 25,
};

const AnalysisCounter = () => {
  const { isUnlimited, plan, total, used, remaining, totalUsed, totalLimit, trial, freePlan, trialBlocked, formerSubscriber, billingManageable, isLoading, isUnavailable, retry } = useAnalysisLimit();
  const { balance } = useTicks();
  const { t } = useLanguage();
  const { getToken } = useAuth();
  const c = t.counter;

  // Portal do cliente Stripe (gerenciar/cancelar assinatura). Tambem em
  // Configuracoes e no menu da conta (13/10/2026).
  // IMPORTANTE: todos os hooks (incl. este useState) precisam ser chamados ANTES
  // de qualquer return condicional, senão React error #310 (hooks condicionais).
  const [portalLoading, setPortalLoading] = useState(false);

  // Enquanto o backend não confirmou o plano (conta paga demora no cold start),
  // mostrar um estado neutro de carregamento — NUNCA "0/3 grátis", que confundia
  // o assinante e o fazia achar que perdeu o plano.
  if (isUnavailable) return <PlanUnavailableNotice onRetry={retry} />;
  if (isLoading || !plan) {
    return (
      <Card className="surface-terminal-elevated border border-[var(--border-subtle)]">
        <CardContent className="p-4">
          <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-[var(--text-secondary)] border-t-transparent" />
            {c.loadingPlan ?? 'Loading your plan…'}
          </div>
        </CardContent>
      </Card>
    );
  }

  const openCustomerPortal = async () => {
    if (portalLoading) return;
    setPortalLoading(true);
    try {
      const token = await getToken({ skipCache: true });
      if (!token) throw new Error('no token');
      await openBillingPortal(token);
    } catch {
      setPortalLoading(false);
    }
  };

  // Trial de 3 dias: dia de uso e o que resta HOJE (o servidor decide tudo).
  if (!isUnlimited && trialBlocked) {
    return <Card className="surface-terminal-elevated border border-[var(--border-subtle)]"><CardContent className="p-4 text-xs text-[var(--text-secondary)]">{trialBlocked.message}</CardContent></Card>;
  }
  // Plano Free (gratis esgotado): a analise da semana, antes do trial encerrado e do ex-assinante.
  if (!isUnlimited && freePlan) {
    return (
      <Card className="surface-terminal-elevated border border-[var(--border-subtle)]">
        <CardContent className="space-y-3 p-4">
          <div className="flex items-center gap-2">
            <Gift className="h-4 w-4 text-[var(--accent-green)]" />
            <span className="text-xs font-medium text-[var(--text-secondary)]">{t.freePlan.name}</span>
          </div>
          <p data-testid="counter-free-plan" className="text-xs leading-relaxed text-[var(--text-secondary)]">
            <span key={freePlan.available ? 'open' : freePlan.nextAnalysisAt ?? 'running'}>{freePlanNoticeText(t.freePlan, freePlan)}</span>
          </p>
          <Link to="/dashboard/plans" onClick={() => track('upgrade_cta_clicked', { source: 'counter_free_plan', destination: 'plans' })}>
            <Button size="sm" variant="outline" className="w-full">
              <Crown className="mr-2 h-4 w-4" />
              {c.viewPlans}
            </Button>
          </Link>
        </CardContent>
      </Card>
    );
  }
  if (!isUnlimited && trial) {
    const ended = trial.status === 'ended';
    const limit = Math.max(trial.limitToday, 1);
    const usedToday = Math.min(trial.usedToday, limit);
    return (
      <Card className="surface-terminal-elevated border border-[var(--border-subtle)]">
        <CardContent className="p-4">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Gift className="h-4 w-4 text-[var(--accent-green)]" />
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  {c.trialTitle}
                </span>
              </div>
              {ended ? null : (
                <span className="tabular-nums text-sm font-bold text-[var(--text-primary)]">
                  {c.trialDay.replace('{day}', String(trial.dayIndex)).replace('{days}', String(trial.daysTotal))}
                </span>
              )}
            </div>
            {ended ? null : <Progress value={(usedToday / limit) * 100} className="h-1.5 bg-[var(--bg-overlay)]" />}
            {!ended && <p className="text-xs text-[var(--text-secondary)]">{c.trialLeftToday.replace('{left}', String(trial.remainingToday)).replace('{limit}', String(trial.limitToday))}</p>}
            <TrialDetails trial={trial} />
            {ended || trial.paywall === 'daily_limit' ? (
              <>
                <p className="text-xs text-[var(--tone-warn-3)] flex items-center gap-1.5">
                  <TriangleAlert className="h-3.5 w-3.5 flex-shrink-0" />
                  <span>{ended ? c.trialEnded : c.trialComeBack}</span>
                </p>
                <Link
                  to="/dashboard/plans"
                  onClick={() =>
                    track('upgrade_cta_clicked', {
                      source: ended ? 'counter_trial_ended' : 'counter_trial_daily_limit',
                      destination: 'plans',
                    })
                  }
                >
                  <Button size="sm" className="w-full">
                    <Crown className="mr-2 h-4 w-4" />
                    {c.subscribe}
                  </Button>
                </Link>
              </>
            ) : (
              <>
                <Link
                  to="/dashboard/plans"
                  onClick={() => track('upgrade_cta_clicked', { source: 'counter_trial', destination: 'plans' })}
                >
                  <Button size="sm" variant="outline" className="w-full">
                    {c.viewPlans}
                  </Button>
                </Link>
              </>
            )}
          </div>
        </CardContent>
      </Card>
    );
  }

  // Assinatura encerrada: modo leitura (historico aberto, nova analise so assinando).
  if (!isUnlimited && formerSubscriber) {
    return (
      <Card className="surface-terminal-elevated border border-[var(--border-subtle)]">
        <CardContent className="space-y-3 p-4">
          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{c.subscriptionEnded}</p>
          <Link to="/dashboard/plans" onClick={() => track('upgrade_cta_clicked', { source: 'counter_former_subscriber', destination: 'plans' })}>
            <Button size="sm" className="w-full">
              <Crown className="mr-2 h-4 w-4" />
              {c.subscribe}
            </Button>
          </Link>
        </CardContent>
      </Card>
    );
  }

  // Usuário sem assinatura: contador das análises grátis COM SINAL (BUY/SELL).
  // WAIT não consome sinal; só conta no teto de análises no total.
  if (!isUnlimited) {
    const signalsLimit = total > 0 ? total : 3;
    const freeRemaining = Math.max(0, remaining);
    const freeUsed = Math.min(used, signalsLimit);
    const freePercent = (freeUsed / signalsLimit) * 100;
    const exhausted = freeRemaining === 0;
    const totalLeft = totalUsed !== null && totalLimit !== null ? Math.max(0, totalLimit - totalUsed) : null;

    return (
      <Card className="surface-terminal-elevated border border-[var(--border-subtle)]">
        <CardContent className="p-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Gift className="h-4 w-4 text-[var(--accent-green)]" />
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  {c.freeTitle}
                </span>
              </div>
              <span className="tabular-nums text-sm font-bold text-[var(--text-primary)]">
                {freeUsed}/{signalsLimit}
              </span>
            </div>

            <Progress value={freePercent} className="h-1.5 bg-[var(--bg-overlay)]" />

            {exhausted ? (
              <>
                <p className="text-xs text-[var(--tone-warn-3)] flex items-center gap-1.5">
                  <TriangleAlert className="h-3.5 w-3.5 flex-shrink-0" />
                  {c.exhausted}
                </p>
                <Link
                  to="/dashboard/plans"
                  onClick={() => track('upgrade_cta_clicked', { source: 'counter_exhausted', destination: 'plans' })}
                >
                  <Button size="sm" className="w-full">
                    <Crown className="mr-2 h-4 w-4" />
                    {c.subscribe}
                  </Button>
                </Link>
              </>
            ) : (
              <>
                <p className="text-xs text-[var(--text-secondary)]">
                  {c.tradeCallsLeft.replace('{left}', String(freeRemaining)).replace('{limit}', String(signalsLimit))}
                </p>
                {totalLeft !== null && totalLimit !== null && (
                  <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {c.totalCapNote.replace('{limit}', String(totalLimit)).replace('{left}', String(totalLeft))}
                  </p>
                )}
                <Link
                  to="/dashboard/plans"
                  onClick={() =>
                    track('upgrade_cta_clicked', { source: 'counter_view_plans', destination: 'plans', freeRemaining })
                  }
                >
                  <Button size="sm" variant="outline" className="w-full">
                    <Crown className="mr-2 h-4 w-4" />
                    {c.viewPlans}
                  </Button>
                </Link>
              </>
            )}
          </div>
        </CardContent>
      </Card>
    );
  }

  // Assinante: mostrar saldo de ticks
  const planLabel = PLAN_LABELS[plan] ?? 'Pro';
  const planTicks = PLAN_TICKS[plan] ?? 0;
  const ticksPercent = planTicks > 0 ? Math.max(0, Math.min(100, (balance / planTicks) * 100)) : 0;
  const ticksLow = balance <= Math.ceil(planTicks * 0.1);

  return (
    <Card className="surface-terminal-elevated border border-[var(--border-subtle)]">
      <CardContent className="p-4">
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Crown className="h-4 w-4 text-primary" />
              <span className="text-xs font-medium text-[var(--text-secondary)]">
                {c.planPrefix} {planLabel}
              </span>
            </div>
            <div className="flex items-center gap-1 text-sm font-bold text-[var(--text-primary)]">
              <Coins className="h-3.5 w-3.5 text-[var(--accent-green)]" />
              <span>{balance}</span>
              {planTicks > 0 && (
                <span className="text-xs font-normal text-[var(--text-secondary)]">/{planTicks}</span>
              )}
            </div>
          </div>

          {planTicks > 0 && (
            <Progress value={ticksPercent} className="h-1.5 bg-[var(--bg-overlay)]" />
          )}

          {ticksLow && balance === 0 ? (
            <p className="text-xs text-[var(--tone-warn-3)] flex items-center gap-1.5">
              <TriangleAlert className="h-3.5 w-3.5" />
              {c.ticksOut}
            </p>
          ) : ticksLow ? (
            <p className="text-xs text-[var(--tone-warn-3)] flex items-center gap-1.5">
              <TriangleAlert className="h-3.5 w-3.5" />
              {c.ticksLow}
            </p>
          ) : (
            <p className="text-xs text-[var(--text-secondary)]">
              {plan === 'weekly' ? c.renewsWeeklyPrefix : c.renewsPrefix} {Math.floor(balance)} {c.renewsSuffix}
            </p>
          )}

          {billingManageable ? (
          <button
            type="button"
            onClick={() => void openCustomerPortal()}
            disabled={portalLoading}
            className="flex items-center gap-1 text-xs text-[var(--text-secondary)] underline-offset-2 transition-colors hover:text-[var(--text-primary)] hover:underline disabled:opacity-60"
          >
            <ExternalLink className="h-3 w-3" />
            {portalLoading ? '…' : c.manageSubscription}
          </button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
};

export default AnalysisCounter;
