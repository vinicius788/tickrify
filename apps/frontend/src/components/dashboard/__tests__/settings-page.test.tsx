import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SettingsPage from '@/components/dashboard/SettingsPage';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import type { SubscriptionSummary } from '@/lib/stripe';
import { formatUsd } from '@/lib/i18n';

describe('formatUsd', () => {
  it('um formato so: $ na frente, sem centavos em valor inteiro', () => {
    expect(formatUsd(29, 'en')).toBe('$29');
    expect(formatUsd(18.85, 'pt')).toBe('$18,85');
    expect(formatUsd(29 * 0.65, 'en')).toBe('$18.85');
    expect(formatUsd(290, 'de')).toBe('$290');
  });
});

const getToken = vi.fn().mockResolvedValue('tok');
vi.mock('@clerk/clerk-react', () => ({
  useAuth: () => ({ getToken }),
}));
// Notificacao no celular tem teste proprio (push-invite.test.tsx): aqui fica desligada.
vi.mock('@/lib/push', () => ({
  usePush: () => ({
    support: 'unsupported', available: false, known: true, subscribed: false, denied: false, sync: async () => undefined,
    enable: { mutate: () => undefined, isPending: false }, disable: { mutate: () => undefined, isPending: false }, test: { mutate: () => undefined, isPending: false },
  }),
}));
vi.mock('@/lib/api', () => ({ buildApiUrl: (p: string) => `https://api.test${p}` }));
const track = vi.fn();
vi.mock('@/lib/analytics', () => ({ track: (...a: unknown[]) => track(...a) }));

const getSubscription = vi.fn();
const openBillingPortal = vi.fn();
const reactivateSubscription = vi.fn();
const cancelFlowStep = vi.fn();
const cancelSubscription = vi.fn();
const pauseSubscription = vi.fn();
const switchToWeekly = vi.fn();
vi.mock('@/lib/stripe', () => ({
  CANCEL_REASONS: ['too_expensive', 'unused', 'missing_features', 'low_quality', 'switched_service', 'too_complex', 'customer_service', 'other'],
  getSubscription: (...a: unknown[]) => getSubscription(...a),
  openBillingPortal: (...a: unknown[]) => openBillingPortal(...a),
  reactivateSubscription: (...a: unknown[]) => reactivateSubscription(...a),
  cancelFlowStep: (...a: unknown[]) => cancelFlowStep(...a),
  cancelSubscription: (...a: unknown[]) => cancelSubscription(...a),
  pauseSubscription: (...a: unknown[]) => pauseSubscription(...a),
  switchToWeekly: (...a: unknown[]) => switchToWeekly(...a),
}));

// 20/10/2026 12:00 UTC: data no meio do dia, igual em qualquer fuso do CI.
const PERIOD_END = Date.UTC(2026, 9, 20, 12) / 1000;

function sub(over: Partial<SubscriptionSummary> = {}): SubscriptionSummary {
  return {
    id: 'sub_1',
    status: 'active',
    plan: 'starter',
    billingCycle: 'weekly',
    currentPeriodEnd: PERIOD_END,
    cancelAtPeriodEnd: false,
    accessEndsAt: null,
    nextChargeAt: PERIOD_END,
    amount: 7.99,
    currency: 'usd',
    manageable: true,
    canReactivate: false,
    ...over,
  };
}

function renderPage(entry = '/dashboard/settings') {
  window.localStorage.setItem('tickrify-language', 'en');
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <LanguageProvider>
        <SettingsPage eyebrow={null} />
      </LanguageProvider>
    </MemoryRouter>,
  );
}

describe('Configuracoes: assinatura e tema', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    getSubscription.mockReset();
    openBillingPortal.mockReset();
    reactivateSubscription.mockReset();
    cancelFlowStep.mockReset();
    cancelSubscription.mockReset();
    pauseSubscription.mockReset();
    switchToWeekly.mockReset();
  });

  const monthly = (over: Partial<SubscriptionSummary> = {}) =>
    sub({
      billingCycle: 'monthly', amount: 29, canCancel: true,
      offers: { pause: true, switchWeekly: true }, weeklyPrice: { amount: 7.99, currency: 'usd' }, ...over,
    });

  it('fluxo de cancelamento: motivo obrigatorio, ofertas, e cancela no fim do periodo', async () => {
    const user = userEvent.setup();
    getSubscription.mockResolvedValue(monthly());
    cancelFlowStep.mockResolvedValue({ offers: { pause: true, switchWeekly: true }, weeklyPrice: { amount: 7.99, currency: 'usd' }, accessEndsAt: PERIOD_END });
    cancelSubscription.mockResolvedValue(monthly({ cancelAtPeriodEnd: true, accessEndsAt: PERIOD_END, canCancel: false }));
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Cancel subscription' }));
    expect(cancelFlowStep).toHaveBeenCalledWith('tok', { step: 'started' });
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByText('Choose a reason to continue.')).toBeTruthy();

    await user.click(screen.getByRole('radio', { name: 'I am not using it enough' }));
    await user.type(screen.getByRole('textbox'), 'Busy month');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(cancelFlowStep).toHaveBeenCalledWith('tok', { step: 'reason', reason: 'unused', comment: 'Busy month' });
    expect(await screen.findByText('Pause billing for 1 month')).toBeTruthy();
    expect(screen.getByText('Switch to weekly ($7.99 a week)')).toBeTruthy();
    expect(screen.getByText('You keep full access until October 20, 2026. There are no charges after that.')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    expect(cancelSubscription).toHaveBeenCalledWith('tok', 'unused', 'Busy month');
    expect(await screen.findByText('Canceled, access until October 20, 2026', { selector: '[role=status]' })).toBeTruthy();
    expect(screen.queryByTestId('cancel-flow')).toBeNull();
  });

  it('fluxo de cancelamento: pausar no lugar de cancelar', async () => {
    const user = userEvent.setup();
    getSubscription.mockResolvedValue(monthly());
    cancelFlowStep.mockResolvedValue({ offers: { pause: true, switchWeekly: false }, weeklyPrice: null, accessEndsAt: PERIOD_END });
    pauseSubscription.mockResolvedValue(monthly({ pause: { from: PERIOD_END, until: PERIOD_END + 31 * 86400 } }));
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Cancel subscription' }));
    await user.click(screen.getByRole('radio', { name: 'It costs too much' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(await screen.findByRole('button', { name: 'Pause for 1 month' }));

    expect(pauseSubscription).toHaveBeenCalledWith('tok', 'too_expensive');
    expect(cancelSubscription).not.toHaveBeenCalled();
    expect(await screen.findByText('Done. Your plan is paused from October 20, 2026 to November 20, 2026.')).toBeTruthy();
  });

  it('link do e-mail ?billing=switch-weekly: pagamento recusado passa para o semanal com um clique', async () => {
    const user = userEvent.setup();
    getSubscription.mockResolvedValue(monthly({ status: 'past_due', graceEndsAt: PERIOD_END }));
    switchToWeekly.mockResolvedValue(sub({ status: 'past_due' }));
    renderPage('/dashboard/settings?billing=switch-weekly');

    expect(await screen.findByTestId('weekly-prompt')).toBeTruthy();
    expect(screen.getByText(/Payment failed\. You keep access until October 20, 2026/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Switch to weekly' }));
    expect(switchToWeekly).toHaveBeenCalledWith('tok', 'payment_failed');
    expect(await screen.findByText('Done. You are on the weekly plan now.')).toBeTruthy();
  });

  it('link do e-mail ?billing=update-card: abre o portal direto para trocar o cartao', async () => {
    getSubscription.mockResolvedValue(monthly({ status: 'past_due', graceEndsAt: PERIOD_END }));
    renderPage('/dashboard/settings?billing=update-card');
    await vi.waitFor(() => expect(openBillingPortal).toHaveBeenCalledWith('tok', 'update_card'));
  });

  it('assinatura ativa: renova em, valor, proxima cobranca e o botao do portal', async () => {
    const user = userEvent.setup();
    getSubscription.mockResolvedValue(sub());
    renderPage();

    expect(await screen.findByText('Active, renews on October 20, 2026')).toBeTruthy();
    expect(screen.getByText('$7.99 / week')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Reactivate/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: /Manage subscription/ }));
    expect(openBillingPortal).toHaveBeenCalledWith('tok');
  });

  it('cancelada no portal: acesso ate a data, sem proxima cobranca, e reativar funciona', async () => {
    const user = userEvent.setup();
    getSubscription.mockResolvedValue(
      sub({ cancelAtPeriodEnd: true, accessEndsAt: PERIOD_END, nextChargeAt: null, canReactivate: true }),
    );
    reactivateSubscription.mockResolvedValue(sub());
    renderPage();

    expect(await screen.findByText('Canceled, access until October 20, 2026')).toBeTruthy();
    expect(screen.getByText('No more charges')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Reactivate subscription/ }));
    expect(reactivateSubscription).toHaveBeenCalledWith('tok');
    expect(await screen.findByText('Active, renews on October 20, 2026')).toBeTruthy();
    expect(screen.getByText('Your subscription is active again.')).toBeTruthy();
  });

  it('assinatura que nao responde: em 20 s sai do carregando e oferece tentar de novo; voltar para a aba nao pisca o carregando', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      getSubscription.mockReturnValue(new Promise(() => undefined));
      renderPage();
      expect(screen.getByText('Loading your subscription')).toBeTruthy();
      await vi.advanceTimersByTimeAsync(20_000);
      const failed = await screen.findByText('Could not load your subscription. Try again in a moment.');
      expect(screen.queryByText('Loading your subscription')).toBeNull();

      getSubscription.mockResolvedValue(sub());
      (failed.nextElementSibling as HTMLButtonElement).click();
      expect(await screen.findByText(/Active, renews on/)).toBeTruthy();
      getSubscription.mockReturnValue(new Promise(() => undefined));
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(screen.getByText(/Active, renews on/)).toBeTruthy();
      expect(screen.queryByText('Loading your subscription')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('assinante real no mensal: status, $29 e proxima cobranca', async () => {
    getSubscription.mockResolvedValue(sub({ billingCycle: 'monthly', amount: 29 }));
    renderPage();
    expect(await screen.findByText('Active, renews on October 20, 2026')).toBeTruthy();
    expect(screen.getByText('$29 / month')).toBeTruthy();
    expect(screen.getByText('Next charge').nextElementSibling?.textContent).toBe('October 20, 2026');
  });

  it('mesmo formato de moeda em portugues: $7,99, nunca US$', async () => {
    getSubscription.mockResolvedValue(sub());
    window.localStorage.setItem('tickrify-language', 'pt');
    render(<MemoryRouter><LanguageProvider><SettingsPage eyebrow={null} /></LanguageProvider></MemoryRouter>);
    expect(await screen.findByText('$7,99 / semana')).toBeTruthy();
    expect(document.body.textContent).not.toContain('US$');
  });

  it('acesso manual: "Manual access", sem status, valor nem portal de assinatura antiga', async () => {
    getSubscription.mockResolvedValue({ manualAccess: true });
    renderPage();
    expect(await screen.findByText('Manual access')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Ended on|R\$|Next charge|You do not have/);
    expect(screen.queryByRole('button', { name: /Manage subscription/ })).toBeNull();
  });

  it('sem assinatura: nao mostra o botao do portal, so os planos', async () => {
    getSubscription.mockResolvedValue(null);
    renderPage();

    expect(await screen.findByText('You do not have a subscription.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Manage subscription/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'See plans' })).toBeTruthy();
  });

  it('tema: escuro por padrao; escolher claro grava no aparelho e na conta', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ theme: 'light' }) });
    vi.stubGlobal('fetch', fetchMock);
    getSubscription.mockResolvedValue(null);
    renderPage();

    expect(screen.getByRole('radio', { name: 'Dark' }).getAttribute('aria-checked')).toBe('true');
    await user.click(screen.getByRole('radio', { name: 'Light' }));

    expect(window.localStorage.getItem('tickrify_theme')).toBe('light');
    expect(screen.getByRole('radio', { name: 'Light' }).getAttribute('aria-checked')).toBe('true');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.test/api/auth/preferences',
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ theme: 'light' }) }),
    );
  });
});

it('shows a pending payment without replacing the paid current plan', async () => {
  getSubscription.mockResolvedValue(sub({ pendingPayment: true }));
  renderPage();
  expect(await screen.findByText(/Plan change awaiting payment confirmation/)).toBeTruthy();
  expect(screen.getByText('$7.99 / week')).toBeTruthy();
  cleanup();
});
it('shows a future change read-only while downgrades remain disabled', async () => {
  getSubscription.mockResolvedValue(sub({ billingCycle: 'monthly', scheduledChange: { billingCycle: 'weekly', effectiveAt: PERIOD_END } }));
  renderPage();
  expect(await screen.findByText(/Change to Weekly on/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Undo scheduled change' })).toBeNull();
  cleanup();
});

it('shows upgrade entry only for an eligible user, preserving the manage button', async () => {
  getSubscription.mockResolvedValue(sub({ canChangePlans: true }));
  renderPage();
  await userEvent.click(await screen.findByRole('button', { name: 'Upgrade to monthly' }));
  expect(openBillingPortal).toHaveBeenCalledWith('tok', 'upgrade');
  expect(screen.getByRole('button', { name: /Manage subscription/ })).toBeTruthy();
  cleanup();
});

it('idioma em botoes: escolher Portugues troca a tela e manda language_changed com surface settings', async () => {
  getSubscription.mockResolvedValue(null);
  renderPage();
  expect(screen.getByRole('radio', { name: 'English' }).getAttribute('aria-checked')).toBe('true');
  await userEvent.click(screen.getByRole('radio', { name: 'Português' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Configurações' })).toBeTruthy();
  expect(track).toHaveBeenCalledWith('language_changed', { language: 'pt', from: 'en', surface: 'settings' });
  cleanup();
});
