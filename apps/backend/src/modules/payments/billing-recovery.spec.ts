import { Logger, ValidationPipe } from '@nestjs/common';
import { AiService } from '../ai/ai.service';
import { captureServer } from '../../common/analytics/posthog';
import { StripeService } from './stripe.service';
import { CancelFlowStepDto, CancelSubscriptionDto, RetentionOfferDto } from './dto/cancel-flow.dto';

jest.mock('../../common/analytics/posthog', () => ({ captureServer: jest.fn() }));
jest.mock('../../common/analytics/meta-capi', () => ({ sendMetaEvent: jest.fn() }));

/**
 * Renovacao recusada e fluxo de cancelamento (11/12/2026), ponta a ponta no
 * StripeService e no AiService de verdade (acesso pago), com banco e Stripe
 * falsos. A regra: o codigo NUNCA cancela na hora; falha de pagamento deixa a
 * assinatura `past_due` com acesso por 7 dias; cancelar e no fim do periodo.
 */
describe('renovacao recusada e fluxo de cancelamento', () => {
  const DAY = 86_400_000;
  const MONTHLY = 'price_test_monthly';
  const WEEKLY = 'price_test_weekly';
  // Renovacao de 20/11 recusada; hoje e 22/11.
  const START = new Date('2026-11-20T12:00:00Z');
  const END = new Date('2026-12-20T12:00:00Z');
  const NOW = new Date('2026-11-22T12:00:00Z');
  const sec = (d: Date) => d.getTime() / 1000;

  let row: any;
  let columns: Record<string, unknown>;
  let prisma: any;
  let stripe: any;
  let billing: StripeService;
  let ai: AiService;
  let balance: number;
  let ledger: Map<string, any>;
  let previousEnv: NodeJS.ProcessEnv;
  let liveState: Record<string, any>;

  /** Assinatura como a Stripe devolve AGORA (o webhook sempre rele). */
  function live(overrides: Record<string, unknown> = {}) {
    return {
      id: 'sub_flow', customer: 'cus_flow', status: 'active', currency: 'usd',
      current_period_start: sec(START), current_period_end: sec(END),
      cancel_at_period_end: false, cancel_at: null, schedule: null, pause_collection: null, discount: null,
      default_payment_method: 'pm_old', latest_invoice: 'in_open',
      metadata: { userId: 'user_flow' },
      items: { data: [{ id: 'si_1', quantity: 1, price: { id: MONTHLY } }] },
      ...liveState,
      ...overrides,
    };
  }

  const deliver = (type: string, object: Record<string, unknown>, id: string) => {
    stripe.webhooks.constructEvent.mockReturnValue({ id, type, created: sec(NOW), data: { object } });
    return billing.handleWebhookEvent('sig', Buffer.from('{}'));
  };

  const failedRenewal = { id: 'in_open', customer: 'cus_flow', amount_due: 2900, currency: 'usd', attempt_count: 1,
    billing_reason: 'subscription_cycle', next_payment_attempt: sec(NOW) + 3 * 86_400,
    parent: { subscription_details: { subscription: 'sub_flow', metadata: { userId: 'user_flow' } } } };

  const events = () => (captureServer as jest.Mock).mock.calls.map((call) => call[1]);
  const event = (name: string) => (captureServer as jest.Mock).mock.calls.find((call) => call[1] === name)?.[2];

  beforeEach(() => {
    previousEnv = { ...process.env };
    process.env.STRIPE_SECRET_KEY = 'sk_test_billing_recovery';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
    process.env.STRIPE_TEST_PRODUCT_ID = 'prod_test';
    process.env.STRIPE_TEST_PRICE_MONTHLY = MONTHLY;
    process.env.STRIPE_TEST_PRICE_WEEKLY = WEEKLY;
    delete process.env.STRIPE_PORTAL_V2_CONFIG_ID;
    delete process.env.EMAIL_PAYMENT_FAILED;
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    for (const method of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, method).mockImplementation(() => undefined);
    (captureServer as jest.Mock).mockClear();
    liveState = {};
    balance = 17;
    ledger = new Map();
    columns = {};
    row = { id: 'row_flow', userId: 'user_flow', stripeId: 'sub_flow', status: 'active', priceId: MONTHLY,
      currentPeriodStart: new Date(START.getTime() - 30 * DAY), currentPeriodEnd: START };
    prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'claimed' }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      $executeRawUnsafe: jest.fn(async (sql: string, ...params: unknown[]) => {
        if (sql.includes('"pausedFrom" = $9')) columns = { pausedFrom: params[8], pausedUntil: params[9], cancelFeedback: params[6], cancelComment: params[7] };
        return 1;
      }),
      $queryRawUnsafe: jest.fn(async () => [{ pausedFrom: columns.pausedFrom ?? null, pausedUntil: columns.pausedUntil ?? null }]),
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
      subscription: {
        findFirst: jest.fn(async ({ where }: any) => (
          row && (!where.status || where.status.in.includes(row.status)) &&
          (!where.stripeId?.startsWith || row.stripeId.startsWith(where.stripeId.startsWith)) ? { ...row } : null)),
        findUnique: jest.fn(async () => ({ userId: 'user_flow' })),
        upsert: jest.fn(async ({ update }: any) => { row = { ...row, ...update }; return row; }),
        updateMany: jest.fn(async ({ data }: any) => { row = { ...row, ...data }; return { count: 1 }; }),
      },
      user: {
        findUnique: jest.fn(async () => ({ id: 'user_flow', clerkUserId: 'clerk_flow', stripeCustomerId: 'cus_flow', email: 'ana@example.com', name: 'Ana' })),
        findFirst: jest.fn(async () => ({ id: 'user_flow' })),
      },
      userTicks: {
        findUnique: jest.fn(async () => ({ balance })),
        upsert: jest.fn(async ({ update }: any) => { balance = update.balance; }),
      },
      tickTransaction: {
        findUnique: jest.fn(async ({ where }: any) => ledger.get(where.stripePaymentIntentId) ?? null),
        create: jest.fn(async ({ data }: any) => { ledger.set(data.stripePaymentIntentId, data); }),
      },
      adminAudit: { create: jest.fn().mockResolvedValue({}), count: jest.fn().mockResolvedValue(1), findFirst: jest.fn().mockResolvedValue(null) },
    };
    stripe = {
      webhooks: { constructEvent: jest.fn() },
      subscriptions: {
        retrieve: jest.fn(async () => live()),
        list: jest.fn(async () => ({ data: [live()] })),
        update: jest.fn(async (_id: string, params: any) => {
          liveState = { ...liveState, ...params, metadata: { ...live().metadata, ...(params.metadata ?? {}) } };
          if (params.cancellation_details) liveState.cancellation_details = params.cancellation_details;
          if (params.items) liveState.items = { data: [{ id: 'si_1', quantity: 1, price: { id: params.items[0].price } }] };
          return live();
        }),
        // Existem so para provar que NUNCA sao chamados.
        cancel: jest.fn(),
        del: jest.fn(),
      },
      subscriptionSchedules: {
        create: jest.fn(async () => ({ id: 'sub_sched_1', phases: [{ start_date: sec(START) }] })),
        update: jest.fn(async () => ({})),
        release: jest.fn(async () => ({})),
      },
      invoices: {
        retrieve: jest.fn(async () => ({ id: 'in_open', status: 'open', payment_intent: { payment_method: 'pm_new', latest_charge: null, last_payment_error: null } })),
        voidInvoice: jest.fn(async () => ({})),
        pay: jest.fn(async () => ({})),
      },
      prices: { retrieve: jest.fn(async (id: string) => ({ id, unit_amount: id === WEEKLY ? 799 : 2900, currency: 'usd', currency_options: {} })) },
      customers: { retrieve: jest.fn(async () => ({ id: 'cus_flow', metadata: {} })) },
    };
    billing = new StripeService(prisma, { recordInvoiceCommission: jest.fn(), cancelForCharge: jest.fn() } as any);
    (billing as any).stripe = stripe;
    ai = new AiService(prisma, {} as any, {} as any, billing, {} as any, {} as any, {} as any, {} as any);
  });

  afterEach(() => {
    process.env = previousEnv;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const neverCanceledNow = () => {
    expect(stripe.subscriptions.cancel).not.toHaveBeenCalled();
    expect(stripe.subscriptions.del).not.toHaveBeenCalled();
    for (const [, params] of stripe.subscriptions.update.mock.calls) {
      expect(params).not.toHaveProperty('cancel_at', 'now');
      expect(params).not.toHaveProperty('cancel_at_period_end', false);
    }
  };

  describe('falha de pagamento', () => {
    beforeEach(() => {
      liveState = { status: 'past_due' };
    });

    it('nao cancela: fica past_due, registra payment_failed e mantem o acesso sem saldo novo', async () => {
      await expect(deliver('invoice.payment_failed', failedRenewal, 'evt_fail')).resolves.toEqual({ received: true });

      neverCanceledNow();
      expect(stripe.subscriptions.update).not.toHaveBeenCalled();
      expect(row.status).toBe('past_due');
      expect(events()).toContain('payment_failed');

      await expect(ai.hasPaidAccess('user_flow')).resolves.toBe(true);
      expect(balance).toBe(17);
      expect(prisma.tickTransaction.create).not.toHaveBeenCalled();
    });

    it('a visao da assinatura mostra ate quando vai o acesso e oferece o semanal', async () => {
      const view = await billing.getUserSubscription('clerk_flow');
      expect(view).toMatchObject({
        status: 'past_due',
        graceEndsAt: sec(START) + 7 * 86_400,
        canCancel: true,
        offers: { pause: false, switchWeekly: true },
      });
    });

    it('carencia de 7 dias: depois dela o acesso some, e a assinatura continua viva na Stripe', async () => {
      await deliver('invoice.payment_failed', failedRenewal, 'evt_fail');
      jest.setSystemTime(new Date(START.getTime() + 7 * DAY + 1000));

      await expect(ai.hasPaidAccess('user_flow')).resolves.toBe(false);
      expect(row.status).toBe('past_due');
      neverCanceledNow();
    });

    it('e-mail (chave ligada): ate quando vai o acesso e o semanal na moeda da assinatura', async () => {
      process.env.EMAIL_PAYMENT_FAILED = 'true';
      const mail = { sendPaymentFailed: jest.fn().mockResolvedValue(true) };
      (billing as any).mail = mail;

      await deliver('invoice.payment_failed', failedRenewal, 'evt_fail');

      expect(mail.sendPaymentFailed).toHaveBeenCalledWith('ana@example.com', 'Ana', {
        amount: 29,
        currency: 'usd',
        accessUntil: new Date(START.getTime() + 7 * DAY),
        weeklyOffer: { amount: 7.99, currency: 'usd' },
      });
    });

    it('cartao trocado no portal: a assinatura passa a usar o cartao novo e a fatura aberta e cobrada', async () => {
      stripe.webhooks.constructEvent.mockReturnValue({
        id: 'evt_card', type: 'customer.updated', created: sec(NOW),
        data: { object: { id: 'cus_flow', invoice_settings: { default_payment_method: 'pm_new' } }, previous_attributes: { invoice_settings: { default_payment_method: 'pm_old' } } },
      });
      await billing.handleWebhookEvent('sig', Buffer.from('{}'));

      expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_flow', { default_payment_method: 'pm_new' });
      expect(stripe.invoices.pay).toHaveBeenCalledWith('in_open', { payment_method: 'pm_new' });
      neverCanceledNow();
    });
  });

  describe('pagamento recuperado', () => {
    it('devolve o acesso, abre o saldo do periodo e registra payment_recovered', async () => {
      liveState = { status: 'past_due' };
      await deliver('invoice.payment_failed', failedRenewal, 'evt_fail');
      jest.setSystemTime(new Date(START.getTime() + 8 * DAY));
      await expect(ai.hasPaidAccess('user_flow')).resolves.toBe(false);

      // Smart Retries (ou o cartao novo) pagou a mesma fatura.
      liveState = { status: 'active' };
      await deliver('invoice.payment_succeeded', { ...failedRenewal, attempt_count: 2, amount_paid: 2900, status: 'paid' }, 'evt_paid');

      expect(row.status).toBe('active');
      expect(event('payment_recovered')).toMatchObject({ invoiceId: 'in_open', detectedBy: 'attempt_count' });
      expect(balance).toBe(200);
      await expect(ai.hasPaidAccess('user_flow')).resolves.toBe(true);
      // Pagou com outro cartao: as proximas renovacoes usam ele.
      expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_flow', { default_payment_method: 'pm_new' });
    });
  });

  describe('fluxo de cancelamento', () => {
    beforeEach(() => {
      row = { ...row, currentPeriodStart: START, currentPeriodEnd: END };
    });

    it('abrir e mandar o motivo so registra (sem texto livre no PostHog) e diz o que oferecer', async () => {
      await expect(billing.cancelFlowStep('clerk_flow', 'started')).resolves.toMatchObject({
        offers: { pause: true, switchWeekly: true },
        weeklyPrice: { amount: 7.99, currency: 'usd' },
      });
      await billing.cancelFlowStep('clerk_flow', 'reason', 'too_expensive', 'my private note');

      expect(events()).toEqual(['cancel_flow_started', 'cancel_reason_submitted']);
      expect(event('cancel_reason_submitted')).toMatchObject({ reason: 'too_expensive', comment_given: true });
      expect(JSON.stringify((captureServer as jest.Mock).mock.calls)).not.toContain('my private note');
      expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    });

    it('confirmar cancela SO no fim do periodo, com motivo e comentario na Stripe e no banco', async () => {
      const view = await billing.cancelSubscription('clerk_flow', 'unused', '  Not trading this month  ');

      expect(stripe.subscriptions.update).toHaveBeenCalledTimes(1);
      expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_flow', {
        cancel_at_period_end: true,
        cancellation_details: { feedback: 'unused', comment: 'Not trading this month' },
      });
      neverCanceledNow();
      expect(columns).toMatchObject({ cancelFeedback: 'unused', cancelComment: 'Not trading this month' });
      expect(view).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, accessEndsAt: sec(END), canCancel: false });
      expect(event('subscription_canceled')).toMatchObject({ reason: 'unused', comment_given: true, source: 'cancel_flow' });

      // Acesso continua ate o fim do periodo pago.
      await expect(ai.hasPaidAccess('user_flow')).resolves.toBe(true);
    });

    it('pausar: periodo pago segue com acesso; no mes pausado nao ha cobranca nem acesso', async () => {
      await billing.pauseSubscription('clerk_flow', 'too_expensive');

      const params = stripe.subscriptions.update.mock.calls[0][1];
      expect(params.pause_collection.behavior).toBe('void');
      expect(params.metadata).toEqual({ tickrify_paused_from: String(sec(END)), tickrify_paused_until: String(sec(new Date('2027-01-20T12:00:00Z'))) });
      expect(params.pause_collection.resumes_at).toBe(sec(new Date('2027-01-19T12:00:00Z')));
      expect(event('cancel_saved')).toMatchObject({ offer: 'pause', reason: 'too_expensive' });
      neverCanceledNow();

      await expect(ai.hasPaidAccess('user_flow')).resolves.toBe(true);
      const credited = prisma.tickTransaction.create.mock.calls.length;
      // Dentro da pausa: a Stripe segue `active` (periodo novo, fatura anulada), sem acesso nem saldo.
      jest.setSystemTime(new Date('2026-12-25T12:00:00Z'));
      row = { ...row, currentPeriodStart: END, currentPeriodEnd: new Date('2027-01-20T12:00:00Z') };
      await expect(ai.hasPaidAccess('user_flow')).resolves.toBe(false);
      expect(prisma.tickTransaction.create).toHaveBeenCalledTimes(credited);
      // Fim da pausa: a 1a fatura depois dela (em 20/01) abre o acesso de novo.
      jest.setSystemTime(new Date('2027-01-21T12:00:00Z'));
      row = { ...row, currentPeriodStart: new Date('2027-01-20T12:00:00Z'), currentPeriodEnd: new Date('2027-02-20T12:00:00Z') };
      await expect(ai.hasPaidAccess('user_flow')).resolves.toBe(true);
    });

    it('semanal no lugar de cancelar: comeca no fim do periodo pago (schedule), sem cancelar', async () => {
      await billing.switchToWeekly('clerk_flow', 'cancel_flow', 'too_expensive');

      expect(stripe.subscriptionSchedules.create).toHaveBeenCalledWith({ from_subscription: 'sub_flow' });
      const phases = stripe.subscriptionSchedules.update.mock.calls[0][1].phases;
      expect(phases[0]).toMatchObject({ items: [{ price: MONTHLY, quantity: 1 }], end_date: sec(END) });
      expect(phases[1]).toMatchObject({ items: [{ price: WEEKLY, quantity: 1 }], iterations: 1 });
      expect(events()).toEqual(expect.arrayContaining(['plan_switched_weekly', 'cancel_saved']));
      neverCanceledNow();
    });
  });

  describe('semanal a partir do pagamento recusado', () => {
    it('troca na hora, anula a fatura aberta do mensal e mantem o acesso', async () => {
      liveState = { status: 'past_due' };
      stripe.subscriptions.update.mockImplementationOnce(async (_id: string, params: any) => {
        liveState = { ...liveState, latest_invoice: 'in_weekly', current_period_start: sec(NOW), current_period_end: sec(NOW) + 7 * 86_400,
          items: { data: [{ id: 'si_1', quantity: 1, price: { id: params.items[0].price } }] } };
        return live();
      });

      await billing.switchToWeekly('clerk_flow', 'payment_failed');

      expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_flow', {
        items: [{ id: 'si_1', price: WEEKLY, quantity: 1 }],
        proration_behavior: 'none',
        billing_cycle_anchor: 'now',
        payment_behavior: 'allow_incomplete',
      });
      expect(stripe.invoices.voidInvoice).toHaveBeenCalledWith('in_open');
      expect(events()).toEqual(['plan_switched_weekly']);
      await expect(ai.hasPaidAccess('user_flow')).resolves.toBe(true);
      neverCanceledNow();
    });

    it('com desconto (Founding Member, afiliado) nao oferece o semanal', async () => {
      liveState = { status: 'past_due', discount: { id: 'di_1' } };
      await expect(billing.switchToWeekly('clerk_flow', 'payment_failed')).rejects.toMatchObject({ status: 409 });
      expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    });
  });

  describe('DTOs contra o ValidationPipe real', () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true });

    it('aceita o que a tela manda', async () => {
      await expect(pipe.transform({ step: 'started' }, { type: 'body', metatype: CancelFlowStepDto })).resolves.toBeDefined();
      await expect(pipe.transform({ step: 'reason', reason: 'other', comment: 'x' }, { type: 'body', metatype: CancelFlowStepDto })).resolves.toBeDefined();
      await expect(pipe.transform({ reason: 'too_expensive' }, { type: 'body', metatype: CancelSubscriptionDto })).resolves.toBeDefined();
      await expect(pipe.transform({ source: 'payment_failed' }, { type: 'body', metatype: RetentionOfferDto })).resolves.toBeDefined();
    });

    it('recusa motivo fora da lista, sem motivo, texto longo e campo desconhecido', async () => {
      await expect(pipe.transform({ reason: 'hate_it' }, { type: 'body', metatype: CancelSubscriptionDto })).rejects.toBeDefined();
      await expect(pipe.transform({}, { type: 'body', metatype: CancelSubscriptionDto })).rejects.toBeDefined();
      await expect(pipe.transform({ reason: 'other', comment: 'x'.repeat(1001) }, { type: 'body', metatype: CancelSubscriptionDto })).rejects.toBeDefined();
      await expect(pipe.transform({ reason: 'other', immediately: true }, { type: 'body', metatype: CancelSubscriptionDto })).rejects.toBeDefined();
      await expect(pipe.transform({ source: 'admin' }, { type: 'body', metatype: RetentionOfferDto })).rejects.toBeDefined();
    });
  });
});
