import { StripeService } from './stripe.service';
import { captureServer } from '../../common/analytics/posthog';
import { flagBool } from '../../common/flags/feature-flags';
import { CHECKOUT_EXPIRED_AUDIT_ACTION } from '../mail/checkout-expired-email';

jest.mock('../../common/analytics/posthog', () => ({ captureServer: jest.fn() }));
jest.mock('../../common/analytics/meta-capi', () => ({ sendMetaEvent: jest.fn().mockResolvedValue(true) }));
jest.mock('../../common/flags/feature-flags', () => ({ flagBool: jest.fn() }));

const STARTER_MONTHLY = 'price_1TRvEJB1hl0IoocUvbCyxkt5';
const RECOVERY_URL = 'https://buy.stripe.com/r/live_abc';
/** Sessao criada em T0 e expirada sozinha 24h depois. */
const T0 = 1790000000;
const EXPIRES_AT = T0 + 24 * 3600;

describe('StripeService webhook: recuperacao de checkout', () => {
  let service: StripeService;
  let prisma: any;
  let stripe: any;
  let mail: { sendLifecycle: jest.Mock };
  const fileEnv = { ...process.env };

  const deliver = (type: string, object: Record<string, unknown>, created = EXPIRES_AT + 30, id = 'evt_1') => {
    stripe.webhooks.constructEvent.mockReturnValue({ id, type, created, data: { object } });
    return service.handleWebhookEvent('sig', Buffer.from('{}'));
  };

  const expiredSession = (overrides: Record<string, unknown> = {}) => ({
    id: 'cs_exp',
    status: 'expired',
    expires_at: EXPIRES_AT,
    client_reference_id: 'usr_1',
    amount_total: 799,
    currency: 'usd',
    metadata: { userId: 'usr_1', clerkUserId: 'clerk_1', billingCycle: 'weekly', checkoutSource: 'locked_value' },
    after_expiration: { recovery: { enabled: true, url: RECOVERY_URL, expires_at: EXPIRES_AT + 30 * 86400 } },
    ...overrides,
  });

  const lifecycleAuditCreates = () =>
    prisma.adminAudit.create.mock.calls.filter(([arg]: any[]) => arg?.data?.action === CHECKOUT_EXPIRED_AUDIT_ACTION);

  beforeEach(() => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_x';
    process.env.STRIPE_TEST_PRODUCT_ID = 'prod_unit';
    process.env.STRIPE_TEST_PRICE_MONTHLY = STARTER_MONTHLY;
    process.env.EMAIL_UNSUBSCRIBE_SECRET = 'unsub_secret_test';
    (captureServer as jest.Mock).mockClear();
    (flagBool as jest.Mock).mockReset().mockReturnValue(true);

    prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'evt_1' }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      $transaction: jest.fn(async (arg: any) => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg))),
      subscription: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      user: {
        findUnique: jest.fn(async ({ where }: any) =>
          where.id === 'usr_1' ? { id: 'usr_1', clerkUserId: 'clerk_1', email: 'ana@example.com', name: 'Ana Souza' } : null,
        ),
        findFirst: jest.fn(async ({ where }: any) => (where.stripeCustomerId === 'cus_1' ? { id: 'usr_1' } : null)),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      userTicks: { findUnique: jest.fn().mockResolvedValue({ balance: 0 }), upsert: jest.fn().mockResolvedValue({}) },
      tickTransaction: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
      },
      adminAudit: {
        create: jest.fn().mockResolvedValue({ id: 'aud_1' }),
        delete: jest.fn().mockResolvedValue({}),
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    mail = { sendLifecycle: jest.fn().mockResolvedValue(true) };
    service = new StripeService(prisma, { recordInvoiceCommission: jest.fn(), cancelForCharge: jest.fn() } as any, mail as any);
    stripe = {
      webhooks: { constructEvent: jest.fn() },
      subscriptions: {
        retrieve: jest.fn().mockResolvedValue({
          id: 'sub_1', customer: 'cus_1', status: 'active', metadata: {}, items: { data: [{ price: { id: STARTER_MONTHLY } }] },
        }),
        list: jest.fn().mockResolvedValue({ data: [] }),
      },
      customers: { retrieve: jest.fn().mockResolvedValue({ id: 'cus_1', metadata: {} }) },
    };
    (service as any).stripe = stripe;
  });

  afterEach(() => {
    process.env = { ...fileEnv };
  });

  describe('checkout.session.expired', () => {
    it('manda o link de recuperacao para o e-mail do userId dos metadados e registra no PostHog', async () => {
      await expect(deliver('checkout.session.expired', expiredSession())).resolves.toEqual({ received: true });

      expect(mail.sendLifecycle).toHaveBeenCalledTimes(1);
      const [to, email] = mail.sendLifecycle.mock.calls[0];
      expect(to).toBe('ana@example.com');
      expect(email.kind).toBe('checkout_expired');
      expect(email.html).toContain(RECOVERY_URL);
      expect(email.text).toContain(RECOVERY_URL);
      expect(email.html).toContain('Hi Ana,');
      expect(email.unsubscribeUrl).toContain('/api/email/unsubscribe?u=usr_1');
      // Texto publico: sem travessao.
      expect(email.html).not.toMatch(/[—–]/);
      expect(email.subject).not.toMatch(/[—–]/);

      expect(lifecycleAuditCreates()).toHaveLength(1);
      expect(lifecycleAuditCreates()[0][0].data).toMatchObject({
        targetUserId: 'usr_1',
        details: { sessionId: 'cs_exp', billingCycle: 'weekly' },
      });

      expect(captureServer).toHaveBeenCalledWith(
        'clerk_1',
        'checkout_recovery_email_sent',
        { userId: 'usr_1', billingCycle: 'weekly', sessionId: 'cs_exp' },
        { dedupeKey: 'checkout_recovery_email_sent:cs_exp', timestamp: new Date((EXPIRES_AT + 30) * 1000) },
      );
      // O registro do abandono que ja existia continua saindo.
      expect(captureServer).toHaveBeenCalledWith('clerk_1', 'checkout_session_expired', expect.anything(), expect.anything());
    });

    it('cai para o client_reference_id quando a metadata nao tem userId', async () => {
      await deliver('checkout.session.expired', expiredSession({ metadata: { billingCycle: 'monthly' } }));
      expect(mail.sendLifecycle).toHaveBeenCalledWith('ana@example.com', expect.anything());
    });

    it('nao manda para quem ja tem assinatura ativa', async () => {
      prisma.subscription.findFirst.mockResolvedValue({ id: 'sub_row' });
      await deliver('checkout.session.expired', expiredSession());

      expect(prisma.subscription.findFirst).toHaveBeenCalledWith({
        where: { userId: 'usr_1', status: { in: ['active', 'trialing'] } },
        select: { id: true },
      });
      expect(mail.sendLifecycle).not.toHaveBeenCalled();
      expect(captureServer).not.toHaveBeenCalledWith('clerk_1', 'checkout_recovery_email_sent', expect.anything(), expect.anything());
    });

    it('no maximo 1 por pessoa a cada 7 dias', async () => {
      prisma.adminAudit.findFirst.mockImplementation(async ({ where }: any) =>
        where.action === CHECKOUT_EXPIRED_AUDIT_ACTION ? { id: 'aud_old' } : null,
      );
      await deliver('checkout.session.expired', expiredSession());

      const weekQuery = prisma.adminAudit.findFirst.mock.calls.find(([q]: any[]) => q.where.action === CHECKOUT_EXPIRED_AUDIT_ACTION)[0];
      const since = weekQuery.where.createdAt.gt as Date;
      expect(Date.now() - since.getTime()).toBeGreaterThanOrEqual(7 * 86400 * 1000 - 5000);
      expect(Date.now() - since.getTime()).toBeLessThanOrEqual(7 * 86400 * 1000 + 5000);
      expect(mail.sendLifecycle).not.toHaveBeenCalled();
    });

    it('respeita o descadastro', async () => {
      prisma.adminAudit.findFirst.mockImplementation(async ({ where }: any) =>
        where.action === 'email_unsubscribed' ? { id: 'aud_unsub' } : null,
      );
      await deliver('checkout.session.expired', expiredSession());
      expect(mail.sendLifecycle).not.toHaveBeenCalled();
    });

    it('sessao que o servidor expirou para abrir outra (antes do expires_at) nao e abandono', async () => {
      await deliver('checkout.session.expired', expiredSession(), T0 + 3600);
      expect(mail.sendLifecycle).not.toHaveBeenCalled();
    });

    it('sem link de recuperacao (sessao antiga, sem after_expiration) nao manda nada', async () => {
      await deliver('checkout.session.expired', expiredSession({ after_expiration: null }));
      expect(mail.sendLifecycle).not.toHaveBeenCalled();
    });

    it('chave EMAIL_CHECKOUT_RECOVERY desligada: so loga, nada sai e nada e marcado', async () => {
      (flagBool as jest.Mock).mockReturnValue(false);
      await deliver('checkout.session.expired', expiredSession());
      expect(flagBool).toHaveBeenCalledWith('EMAIL_CHECKOUT_RECOVERY');
      expect(mail.sendLifecycle).not.toHaveBeenCalled();
      expect(lifecycleAuditCreates()).toHaveLength(0);
    });

    it('envio recusado pelo provedor tira a marca e nao conta no PostHog', async () => {
      mail.sendLifecycle.mockResolvedValue(false);
      await deliver('checkout.session.expired', expiredSession());
      expect(prisma.adminAudit.delete).toHaveBeenCalledWith({ where: { id: 'aud_1' } });
      expect(captureServer).not.toHaveBeenCalledWith('clerk_1', 'checkout_recovery_email_sent', expect.anything(), expect.anything());
    });

    it('falha no e-mail nunca derruba o webhook', async () => {
      mail.sendLifecycle.mockRejectedValue(new Error('resend down'));
      await expect(deliver('checkout.session.expired', expiredSession())).resolves.toEqual({ received: true });
    });
  });

  describe('checkout.session.completed com recovered_from', () => {
    const paidSession = (overrides: Record<string, unknown> = {}) => ({
      id: 'cs_new',
      mode: 'subscription',
      status: 'complete',
      payment_status: 'paid',
      subscription: 'sub_1',
      customer: 'cus_1',
      client_reference_id: 'usr_1',
      amount_total: 2900,
      currency: 'usd',
      metadata: { userId: 'usr_1', clerkUserId: 'clerk_1', billingCycle: 'monthly' },
      recovered_from: 'cs_exp',
      ...overrides,
    });

    it('dispara checkout_recovered com userId, billingCycle e a sessao de origem', async () => {
      await deliver('checkout.session.completed', paidSession(), 1790500000);
      expect(captureServer).toHaveBeenCalledWith(
        'clerk_1',
        'checkout_recovered',
        expect.objectContaining({ userId: 'usr_1', billingCycle: 'monthly', sessionId: 'cs_new', recoveredFrom: 'cs_exp', value: 29, currency: 'USD' }),
        { dedupeKey: 'checkout_recovered:cs_new', timestamp: new Date(1790500000 * 1000) },
      );
      expect(captureServer).toHaveBeenCalledWith('clerk_1', 'checkout_completed', expect.anything(), expect.anything());
    });

    it('checkout normal (sem recovered_from) nao dispara checkout_recovered', async () => {
      await deliver('checkout.session.completed', paidSession({ recovered_from: null }));
      expect(captureServer).not.toHaveBeenCalledWith('clerk_1', 'checkout_recovered', expect.anything(), expect.anything());
    });

    it('checkout recuperado ainda nao pago nao conta', async () => {
      await deliver('checkout.session.completed', paidSession({ payment_status: 'unpaid' }));
      expect(captureServer).not.toHaveBeenCalledWith('clerk_1', 'checkout_recovered', expect.anything(), expect.anything());
    });
  });
});
