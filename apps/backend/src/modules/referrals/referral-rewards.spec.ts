import {
  evaluateReferral,
  monthlyEquivalent,
  rewardAmount,
  runReferralSweep,
  type PaidInvoice,
  type ReferralStripe,
  type ReferrerPlan,
} from './referral-rewards';
import { ReferralsService } from './referrals.service';
import { AffiliatesService } from '../affiliates/affiliates.service';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-20T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
const inv = (id: string, usdCents: number, paidDaysAgo: number, extra: Partial<PaidInvoice> = {}): PaidInvoice => ({
  id,
  usdCents,
  paidAt: daysAgo(paidDaysAgo),
  refunded: false,
  disputed: false,
  ...extra,
});
const MONTHLY = 2900;

describe('evaluateReferral: as tres condicoes', () => {
  it('so o pagamento nao libera', () => {
    const r = evaluateReferral({ invoices: [inv('i1', 2900, 1)], monthlyListUsdCents: MONTHLY, analysisDays: 0, now: NOW });
    expect(r.kind).toBe('wait');
    expect(r.kind !== 'cancel' && r.missing).toEqual(['hold', 'analyses']);
  });

  it('so as analises nao liberam', () => {
    const r = evaluateReferral({ invoices: [], monthlyListUsdCents: MONTHLY, analysisDays: 9, now: NOW });
    expect(r.kind !== 'cancel' && r.missing).toEqual(['payment']);
  });

  it('pagamento com 14 dias, mas 4 dias de analise, nao libera', () => {
    const r = evaluateReferral({ invoices: [inv('i1', 2900, 15)], monthlyListUsdCents: MONTHLY, analysisDays: 4, now: NOW });
    expect(r.kind !== 'cancel' && r.missing).toEqual(['analyses']);
  });

  it('13 dias depois do pagamento ainda nao libera', () => {
    const r = evaluateReferral({ invoices: [inv('i1', 2900, 13)], monthlyListUsdCents: MONTHLY, analysisDays: 5, now: NOW });
    expect(r.kind !== 'cancel' && r.missing).toEqual(['hold']);
  });

  it('as tres juntas liberam', () => {
    const r = evaluateReferral({ invoices: [inv('i1', 2900, 14)], monthlyListUsdCents: MONTHLY, analysisDays: 5, now: NOW });
    expect(r.kind).toBe('earn');
    expect(r.kind !== 'cancel' && r.qualifiedInvoiceId).toBe('i1');
  });

  it('promocao de 50% nos 2 primeiros meses so completa na segunda fatura', () => {
    const one = evaluateReferral({ invoices: [inv('i1', 1450, 40)], monthlyListUsdCents: MONTHLY, analysisDays: 10, now: NOW });
    expect(one.kind !== 'cancel' && one.missing).toEqual(['payment']);
    const two = evaluateReferral({
      invoices: [inv('i1', 1450, 40), inv('i2', 1450, 10)],
      monthlyListUsdCents: MONTHLY,
      analysisDays: 10,
      now: NOW,
    });
    // Os 14 dias contam da SEGUNDA fatura (a que completou a soma).
    expect(two.kind !== 'cancel' && two.qualifiedInvoiceId).toBe('i2');
    expect(two.kind !== 'cancel' && two.missing).toEqual(['hold']);
  });

  it('semanal so libera quando a soma chega a 1 mes cheio', () => {
    const weeks = (n: number) => Array.from({ length: n }, (_, i) => inv(`w${i}`, 799, 60 - i * 7));
    const three = evaluateReferral({ invoices: weeks(3), monthlyListUsdCents: MONTHLY, analysisDays: 10, now: NOW });
    expect(three.kind !== 'cancel' && three.missing).toEqual(['payment']);
    const four = evaluateReferral({ invoices: weeks(4), monthlyListUsdCents: MONTHLY, analysisDays: 10, now: NOW });
    expect(four.kind).toBe('earn');
    expect(four.kind !== 'cancel' && four.qualifiedInvoiceId).toBe('w3');
  });

  it('fatura de US$ 0 e fatura sem conversao nao contam', () => {
    const r = evaluateReferral({
      invoices: [inv('i0', 0, 50), inv('ix', 0, 40, { usdCents: null }), inv('i1', 1450, 30)],
      monthlyListUsdCents: MONTHLY,
      analysisDays: 10,
      now: NOW,
    });
    expect(r.kind !== 'cancel' && r.missing).toEqual(['payment']);
  });

  it('reembolso ou disputa dentro dos 14 dias cancela', () => {
    expect(
      evaluateReferral({ invoices: [inv('i1', 2900, 5, { refunded: true })], monthlyListUsdCents: MONTHLY, analysisDays: 9, now: NOW }),
    ).toEqual({ kind: 'cancel', reason: 'refund' });
    expect(
      evaluateReferral({ invoices: [inv('i1', 2900, 5, { disputed: true })], monthlyListUsdCents: MONTHLY, analysisDays: 9, now: NOW }),
    ).toEqual({ kind: 'cancel', reason: 'dispute' });
  });
});

describe('valor do credito', () => {
  const monthly: ReferrerPlan = { currency: 'usd', unitAmount: 2900, interval: 'month', intervalCount: 1, discount: null };

  it('mensal = a fatura; anual = anual/12; semanal = x4 limitado ao mensal de lista', () => {
    expect(rewardAmount(monthly, 2900)).toBe(2900);
    expect(rewardAmount({ ...monthly, unitAmount: 29000, interval: 'year' }, 2900)).toBe(2416);
    expect(monthlyEquivalent({ ...monthly, unitAmount: 799, interval: 'week' })).toBe(3196);
    expect(rewardAmount({ ...monthly, unitAmount: 799, interval: 'week' }, 2900)).toBe(2900);
  });

  it('preco travado (FOUNDER15) ganha o preco dele, nunca mais', () => {
    expect(rewardAmount({ ...monthly, discount: { amountOff: 1400, currency: 'usd' } }, 2900)).toBe(1500);
    expect(rewardAmount({ ...monthly, discount: { percentOff: 50 } }, 2900)).toBe(1450);
  });
});

// ── Varredura com banco e Stripe falsos ────────────────────────────────────

type Row = {
  id: string;
  referrerId: string;
  referredId: string;
  code: string;
  status: string;
  earnedAt: Date | null;
  updatedAt: Date;
  paidUsdCents?: number;
  cancelledReason?: string | null;
  rewardAmount?: number | null;
  rewardCurrency?: string | null;
  stripeBalanceTxnId?: string | null;
};

function fakeWorld() {
  const state = {
    rows: [] as Row[],
    activeAffiliates: new Set<string>(),
    affiliateReferrals: new Set<string>(),
    deniedTrials: new Set<string>(),
    ipHash: new Map<string, string>(),
    samePerson: new Set<string>(),
    repeat: new Set<string>(),
    analysisDays: new Map<string, number>(),
    subs: new Map<string, string>(),
  };
  const find = (id: unknown) => state.rows.find((r) => r.id === id);
  const db = {
    async $queryRawUnsafe(sql: string, ...v: unknown[]): Promise<any> {
      if (sql.includes('information_schema.columns')) return [{ column: true, trial: true, feedback: true }];
      if (sql.includes('AS "affiliateReferral"')) {
        const [a, b] = v as string[];
        return [
          {
            affiliate: state.activeAffiliates.has(a),
            affiliateReferral: state.affiliateReferrals.has(b),
            denied: state.deniedTrials.has(b),
            sameNetwork: Boolean(state.ipHash.get(a) && state.ipHash.get(a) === state.ipHash.get(b)),
          },
        ];
      }
      if (sql.includes('AS "same"')) return [{ same: state.samePerson.has(`${v[0]}|${v[1]}`) }];
      if (sql.includes('AS "repeat"')) return [{ repeat: state.repeat.has(v[0] as string) }];
      if (sql.includes('COUNT(DISTINCT')) return [{ n: state.analysisDays.get(v[0] as string) ?? 0 }];
      if (sql.includes('SELECT "clerkUserId"')) return [{ clerkUserId: `clerk_${v[0]}` }];
      if (sql.includes('date_part')) {
        return [
          {
            n: state.rows.filter(
              (r) => r.referrerId === v[0] && ['EARNED', 'GRANTING', 'GRANTED'].includes(r.status) && r.earnedAt?.getUTCFullYear() === v[1],
            ).length,
          },
        ];
      }
      if (sql.includes(`WHERE r."status" = 'PENDING'`)) {
        return state.rows.filter((r) => r.status === 'PENDING').map((r) => ({ ...r, stripeCustomerId: `cus_${r.referredId}` }));
      }
      if (sql.includes(`WHERE "status" = 'EARNED' OR`)) {
        return state.rows.filter((r) => r.status === 'EARNED' || (r.status === 'GRANTING' && r.updatedAt < (v[0] as Date))).map((r) => ({ ...r }));
      }
      if (sql.includes('FROM "tickrify"."Subscription"')) {
        const sub = state.subs.get(v[0] as string);
        return sub ? [{ stripeId: sub }] : [];
      }
      throw new Error(`SQL inesperado: ${sql.slice(0, 80)}`);
    },
    async $executeRawUnsafe(sql: string, ...v: unknown[]): Promise<number> {
      const row = find(v[0]);
      if (!row) return 0;
      const set = (from: string[], patch: Partial<Row>) => {
        if (!from.includes(row.status)) return 0;
        Object.assign(row, patch, { updatedAt: new Date() });
        return 1;
      };
      if (sql.includes(`"status" = 'CANCELLED'`)) return set(['PENDING', 'EARNED'], { status: 'CANCELLED', cancelledReason: v[1] as string });
      if (sql.includes('"paidUsdCents" = $2')) return set(['PENDING'], { paidUsdCents: v[1] as number });
      if (sql.includes(`"status" = $2, "earnedAt" = $3`)) return set(['PENDING'], { status: v[1] as string, earnedAt: v[2] as Date });
      if (sql.includes(`SET "status" = 'GRANTING'`)) return set(['EARNED'], { status: 'GRANTING' });
      if (sql.includes(`SET "status" = 'GRANTED'`)) {
        return set(['GRANTING'], { status: 'GRANTED', rewardAmount: v[1] as number, rewardCurrency: v[2] as string, stripeBalanceTxnId: v[3] as string });
      }
      if (sql.includes(`SET "status" = 'EARNED'`)) return set(['GRANTING'], { status: 'EARNED' });
      throw new Error(`SQL inesperado: ${sql.slice(0, 80)}`);
    },
  };

  const invoices = new Map<string, PaidInvoice[]>();
  const plans = new Map<string, ReferrerPlan & { customerId: string; customerCurrency: string }>();
  const credits: Array<{ customerId: string; amount: number; currency: string; referralId: string; id: string }> = [];
  const stripe: ReferralStripe & { createCredit: jest.Mock } = {
    paidInvoices: async (customerId) => invoices.get(customerId) ?? [],
    monthlyListPrice: async (currency) => ({ usd: 2900, eur: 2700 } as Record<string, number>)[currency] ?? null,
    referrerPlan: async (subscriptionId) => plans.get(subscriptionId) ?? null,
    findCredit: async (customerId, referralId) => credits.find((c) => c.customerId === customerId && c.referralId === referralId)?.id ?? null,
    createCredit: jest.fn(async (customerId: string, input: { amount: number; currency: string; referralId: string }) => {
      const id = `cbtxn_${credits.length + 1}`;
      credits.push({ customerId, ...input, id });
      return id;
    }),
  };
  const capture = jest.fn();
  const addReferral = (id: string, referrerId = 'alice', referredId = `bob_${id}`) => {
    state.rows.push({ id, referrerId, referredId, code: 'ALICE234', status: 'PENDING', earnedAt: null, updatedAt: daysAgo(30) });
    return referredId;
  };
  const qualify = (referredId: string) => {
    invoices.set(`cus_${referredId}`, [inv(`in_${referredId}`, 2900, 20)]);
    state.analysisDays.set(referredId, 5);
  };
  const subscribe = (userId: string, plan: Partial<ReferrerPlan & { customerCurrency: string }> = {}) => {
    state.subs.set(userId, `sub_${userId}`);
    plans.set(`sub_${userId}`, {
      currency: 'usd',
      unitAmount: 2900,
      interval: 'month',
      intervalCount: 1,
      discount: null,
      customerId: `cus_${userId}`,
      customerCurrency: 'usd',
      ...plan,
    });
  };
  const sweep = () => runReferralSweep({ db, stripe, now: NOW, capture });
  return { state, db, stripe, credits, capture, invoices, addReferral, qualify, subscribe, sweep };
}

describe('runReferralSweep', () => {
  it('as tres condicoes juntas creditam UMA vez so (idempotente entre voltas)', async () => {
    const w = fakeWorld();
    w.qualify(w.addReferral('r1'));
    w.subscribe('alice');
    expect((await w.sweep()).granted).toBe(1);
    await w.sweep();
    await w.sweep();
    expect(w.stripe.createCredit).toHaveBeenCalledTimes(1);
    expect(w.credits).toEqual([expect.objectContaining({ customerId: 'cus_alice', amount: 2900, currency: 'usd', referralId: 'r1' })]);
    expect(w.state.rows[0]).toMatchObject({ status: 'GRANTED', rewardAmount: 2900, stripeBalanceTxnId: 'cbtxn_1' });
    expect(w.capture).toHaveBeenCalledWith('clerk_alice', 'referral_reward_granted', expect.any(Object), { dedupeKey: 'referral_reward_granted:r1' });
  });

  it('sem uma das condicoes, nada e creditado', async () => {
    const w = fakeWorld();
    const bob = w.addReferral('r1');
    w.subscribe('alice');
    w.invoices.set(`cus_${bob}`, [inv('i1', 2900, 20)]);
    w.state.analysisDays.set(bob, 4);
    await w.sweep();
    expect(w.state.rows[0].status).toBe('PENDING');
    expect(w.stripe.createCredit).not.toHaveBeenCalled();
  });

  it('credito ja feito na Stripe (instancia caiu antes de gravar) nao repete', async () => {
    const w = fakeWorld();
    w.qualify(w.addReferral('r1'));
    w.subscribe('alice');
    w.credits.push({ customerId: 'cus_alice', amount: 2900, currency: 'usd', referralId: 'r1', id: 'cbtxn_old' });
    w.state.rows[0].status = 'GRANTING';
    w.state.rows[0].earnedAt = daysAgo(1);
    w.state.rows[0].updatedAt = daysAgo(1);
    await w.sweep();
    expect(w.stripe.createCredit).not.toHaveBeenCalled();
    expect(w.state.rows[0]).toMatchObject({ status: 'GRANTED', stripeBalanceTxnId: 'cbtxn_old' });
  });

  it('credito na moeda do cliente, no menor entre o mes dele e a lista nessa moeda', async () => {
    const w = fakeWorld();
    w.qualify(w.addReferral('r1'));
    w.subscribe('alice', { currency: 'eur', customerCurrency: 'eur', unitAmount: 27000, interval: 'year' });
    await w.sweep();
    expect(w.credits[0]).toMatchObject({ currency: 'eur', amount: 2250 });
  });

  it('preco travado: o credito e o preco dele', async () => {
    const w = fakeWorld();
    w.qualify(w.addReferral('r1'));
    w.subscribe('alice', { discount: { amountOff: 1400, currency: 'usd' } });
    await w.sweep();
    expect(w.credits[0]).toMatchObject({ amount: 1500 });
  });

  it('indicador sem assinatura: fica guardado e entra quando ele assinar', async () => {
    const w = fakeWorld();
    w.qualify(w.addReferral('r1'));
    await w.sweep();
    expect(w.state.rows[0].status).toBe('EARNED');
    expect(w.capture).toHaveBeenCalledWith('clerk_alice', 'referral_reward_pending', expect.any(Object), { dedupeKey: 'referral_reward_pending:r1' });
    w.subscribe('alice');
    await w.sweep();
    expect(w.state.rows[0].status).toBe('GRANTED');
  });

  it('reembolso antes do credito cancela', async () => {
    const w = fakeWorld();
    const bob = w.addReferral('r1');
    w.subscribe('alice');
    w.invoices.set(`cus_${bob}`, [inv('i1', 2900, 5, { refunded: true })]);
    w.state.analysisDays.set(bob, 9);
    await w.sweep();
    expect(w.state.rows[0]).toMatchObject({ status: 'CANCELLED', cancelledReason: 'refund' });
  });

  it.each([
    ['conta repetida', (w: ReturnType<typeof fakeWorld>, bob: string) => w.state.repeat.add(bob), 'repeat_account'],
    ['trial negado por rede repetida', (w: ReturnType<typeof fakeWorld>, bob: string) => w.state.deniedTrials.add(bob), 'repeat_account'],
    ['mesma rede', (w: ReturnType<typeof fakeWorld>, bob: string) => (w.state.ipHash.set('alice', 'h1'), w.state.ipHash.set(bob, 'h1')), 'same_network'],
    ['mesma pessoa', (w: ReturnType<typeof fakeWorld>, bob: string) => w.state.samePerson.add(`alice|${bob}`), 'same_person'],
    ['indicador e afiliado aprovado', (w: ReturnType<typeof fakeWorld>) => w.state.activeAffiliates.add('alice'), 'affiliate'],
    ['indicado veio de afiliado', (w: ReturnType<typeof fakeWorld>, bob: string) => w.state.affiliateReferrals.add(bob), 'affiliate_referral'],
  ])('%s nao conta', async (_label, setup, reason) => {
    const w = fakeWorld();
    const bob = w.addReferral('r1');
    w.qualify(bob);
    w.subscribe('alice');
    setup(w, bob);
    await w.sweep();
    expect(w.state.rows[0]).toMatchObject({ status: 'CANCELLED', cancelledReason: reason });
    expect(w.stripe.createCredit).not.toHaveBeenCalled();
  });

  it('teto de 12 por ano por indicador', async () => {
    const w = fakeWorld();
    w.subscribe('alice');
    for (let i = 0; i < 13; i++) w.qualify(w.addReferral(`r${String(i).padStart(2, '0')}`));
    const result = await w.sweep();
    expect(result.capped).toBe(1);
    expect(w.state.rows.filter((r) => r.status === 'GRANTED')).toHaveLength(12);
    expect(w.stripe.createCredit).toHaveBeenCalledTimes(12);
  });
});

describe('ReferralsService.claim', () => {
  function service(opts: { existing?: string; paid?: boolean; block?: Partial<Record<'affiliate' | 'denied', boolean>> } = {}) {
    const inserts: unknown[][] = [];
    const prisma = {
      $queryRawUnsafe: jest.fn(async (sql: string) => {
        if (sql.includes('FROM "tickrify"."ReferralCode" c')) return [{ userId: 'alice' }];
        if (sql.includes('FROM "tickrify"."UserReferral" WHERE "referredId"')) return opts.existing ? [{ referrerId: opts.existing }] : [];
        if (sql.includes('information_schema.columns')) return [{ column: true, trial: true, feedback: true }];
        if (sql.includes('AS "affiliateReferral"')) return [{ affiliate: false, affiliateReferral: false, denied: Boolean(opts.block?.denied), sameNetwork: false }];
        return [{ same: false, repeat: false }];
      }),
      $executeRawUnsafe: jest.fn(async (...args: unknown[]) => (inserts.push(args), 1)),
      subscription: { findFirst: jest.fn(async () => (opts.paid ? { id: 's' } : null)) },
      user: { findUnique: jest.fn(async () => ({ clerkUserId: 'clerk_bob' })) },
    };
    return { svc: new ReferralsService(prisma as any), inserts };
  }

  it('vincula conta nova sem desconto nenhum', async () => {
    const { svc, inserts } = service();
    await expect(svc.claim('bob', 'ALICE234')).resolves.toEqual({ attributed: true });
    expect(inserts).toHaveLength(1);
  });

  it('a si mesmo nao vale', async () => {
    const { svc } = service();
    await expect(svc.claim('alice', 'ALICE234')).resolves.toEqual({ attributed: false, reason: 'self' });
  });

  it('quem ja pagou e conta repetida ficam fora; primeiro vinculo vence', async () => {
    await expect(service({ paid: true }).svc.claim('bob', 'ALICE234')).resolves.toMatchObject({ attributed: false, reason: 'existing_customer' });
    await expect(service({ block: { denied: true } }).svc.claim('bob', 'ALICE234')).resolves.toMatchObject({ reason: 'repeat_account' });
    await expect(service({ existing: 'carol' }).svc.claim('bob', 'ALICE234')).resolves.toMatchObject({ reason: 'already_referred' });
  });
});

describe('link de usuario pelo caminho do afiliado', () => {
  const referrals = { referrerFor: jest.fn(async (code: string) => (code === 'ALICE234' ? 'alice' : null)), claim: jest.fn(async () => ({ attributed: true })), isUserCode: jest.fn(async () => true) };
  const prisma = {
    affiliate: { findUnique: jest.fn(async () => null), findFirst: jest.fn(async () => null) },
    affiliateReferral: { findUnique: jest.fn(async () => null) },
  };
  const svc = new AffiliatesService(prisma as any, {} as any, referrals as any);

  it('track aceita o codigo de usuario sem gravar clique', async () => {
    const out = await svc.recordClick('alice234');
    expect(out).toEqual({ valid: true, clickId: expect.stringMatching(/^u[a-f0-9]{24}$/) });
    await expect(svc.recordClick('NOPE1234')).resolves.toEqual({ valid: false });
  });

  it('claim de link vai para a indicacao; cupom com codigo de usuario nao vale', async () => {
    await expect(svc.claim('bob', { code: 'ALICE234', kind: 'link' })).resolves.toEqual({ attributed: true });
    expect(referrals.claim).toHaveBeenCalledWith('bob', 'ALICE234');
    await expect(svc.claim('bob', { code: 'ALICE234', kind: 'coupon' })).resolves.toEqual({ attributed: false, reason: 'invalid_code' });
  });

  it('codigo de usuario nunca vira desconto no checkout nem codigo de afiliado', async () => {
    process.env.STRIPE_AFFILIATE_COUPON_ID = 'coupon_x';
    await expect(svc.checkoutDiscountFor('bob')).resolves.toBeNull();
    delete process.env.STRIPE_AFFILIATE_COUPON_ID;
    await expect(svc.checkCode('ALICE234')).resolves.toEqual({ available: false, reason: 'taken' });
  });
});
