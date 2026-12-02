import {
  FOUNDER_AUDIT_ACTION,
  FOUNDER_XMAS_ACTION,
  FOUNDER_MAIL_FROM,
  FOUNDER_MAX_PER_SEND,
  FOUNDER_OFFER_ENDS,
  founderReminderAction,
  renderFounderEmail,
  renderFounderReminderEmail,
  FOUNDER_DAY_ACTION,
  FOUNDER_QUEUE_ACTION,
  pendingFounderQueue,
  queueFounderInvites,
  runFounderAutopilot,
  sendFounderCampaign,
  sendFounderReminders,
  type FounderDeps,
} from './founder-campaign';
import { UNSUBSCRIBE_AUDIT_ACTION } from './lifecycle-email';

const NOW = new Date('2026-12-03T12:00:00Z');
type U = {
  id: string;
  email: string;
  name?: string | null;
  role?: string;
  subscriptions?: Array<{ status: string; stripeId: string }>;
};

type Invite = { targetUserId: string; createdAt: Date };

function makeDeps(opts: {
  users: U[];
  audits?: Array<{ action: string; targetUserId: string }>;
  invites?: Invite[];
  seats?: { used: number; total: number | null; valid: boolean } | null;
  sendOk?: (to: string) => boolean;
  now?: Date;
}) {
  const order: string[] = [];
  const created: any[] = [];
  const sent: Array<{ to: string; subject: string; html: string }> = [];
  const deps: FounderDeps = {
    prisma: {
      user: {
        findMany: jest.fn().mockResolvedValue(
          opts.users.map((u) => ({ name: null, role: 'user', subscriptions: [], ...u })),
        ),
      },
      adminAudit: {
        findMany: jest.fn(async ({ where }: any) =>
          where?.action === FOUNDER_XMAS_ACTION ? (opts.invites ?? []) : (opts.audits ?? []),
        ),
        create: jest.fn(async ({ data }: any) => {
          order.push('audit');
          created.push(data);
          return { id: `aud_${created.length}` };
        }),
        delete: jest.fn().mockResolvedValue({}),
      },
    } as any,
    mail: {
      sendLifecycle: jest.fn(async (to: string, email: any) => {
        order.push('mail');
        sent.push({ to, subject: email.subject, html: email.html });
        return opts.sendOk ? opts.sendOk(to) : true;
      }),
    },
    stripe: {
      ensureCode: jest.fn(async () => {
        order.push('code');
        return { id: 'promo_x', code: 'CHRISTMAS', created: false };
      }),
      seats: jest.fn().mockResolvedValue(opts.seats === undefined ? { used: 2, total: null, valid: true } : opts.seats),
    },
    appUrl: 'https://tickrify.com',
    apiBaseUrl: 'https://api.tickrify.com',
    now: () => opts.now ?? NOW,
    sleep: async () => undefined,
    log: jest.fn(),
  };
  return { deps, order, created, sent };
}

describe('campanha Founding Member', () => {
  const saved = process.env.EMAIL_UNSUBSCRIBE_SECRET;
  beforeEach(() => {
    process.env.EMAIL_UNSUBSCRIBE_SECRET = 'test-secret';
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.EMAIL_UNSUBSCRIBE_SECRET;
    else process.env.EMAIL_UNSUBSCRIBE_SECRET = saved;
  });

  it('e-mail: preco, prazo de Natal, link com o codigo CHRISTMAS e UTM, remetente da marca; sem travessao nem emoji', () => {
    const mail = renderFounderEmail({
      appUrl: 'https://tickrify.com/',
      firstName: 'Alex',
      unsubscribeUrl: 'https://api.tickrify.com/u',
      expiresAt: FOUNDER_OFFER_ENDS,
    });
    expect(mail.subject).toBe('Your Christmas price for Tickrify');
    // Carta simples: sem logo e sem botao (foi para Promocoes no teste); texto puro com o mesmo link.
    expect(mail.html).not.toContain('<img');
    expect(mail.html).not.toContain('bgcolor="#2eb872"');
    expect(mail.text).toContain('Claim my Christmas price: https://tickrify.com/pricing?offer=CHRISTMAS&utm_source=email');
    expect(mail.text).toContain('Unsubscribe: https://api.tickrify.com/u');
    expect(mail.text).not.toMatch(/<[a-z]/);
    expect(mail.from).toBe(FOUNDER_MAIL_FROM);
    expect(mail.html).toContain(
      'https://tickrify.com/pricing?offer=CHRISTMAS&amp;utm_source=email&amp;utm_medium=email&amp;utm_campaign=founder_xmas&amp;utm_content=invite',
    );
    expect(mail.html).toContain('December 31');
    expect(mail.html).not.toContain('spots');
    expect(mail.html).toContain('https://api.tickrify.com/u');
    expect(mail.html).toContain('Hi Alex,');
    expect(`${mail.subject} ${mail.html}`).not.toMatch(/—|–/);
    expect(mail.html).not.toMatch(/[\u{1F300}-\u{1FAFF}☀-➿]/u);
    expect(mail.kind).toBe('campaign_founder');
  });

  it('simulacao (sem confirm): conta quem receberia e nao toca na Stripe, no provedor nem no banco', async () => {
    const { deps } = makeDeps({
      users: [
        { id: 'u1', email: 'a@x.com' },
        { id: 'u2', email: 'b@x.com', role: 'admin' },
        { id: 'u3', email: 'c@x.com', subscriptions: [{ status: 'active', stripeId: 'sub_1' }] },
        { id: 'u4', email: 'd@x.com', subscriptions: [{ status: 'active', stripeId: 'manual_owner_1' }] },
        { id: 'u5', email: 'e@x.com' },
        { id: 'u6', email: 'f@x.com' },
      ],
      audits: [
        { action: UNSUBSCRIBE_AUDIT_ACTION, targetUserId: 'u5' },
        { action: FOUNDER_XMAS_ACTION, targetUserId: 'u6' },
      ],
    });
    const out = await sendFounderCampaign(deps, ['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com', 'e@x.com', 'f@x.com', 'ghost@x.com'], true);
    expect(out).toMatchObject({
      dryRun: true,
      requested: 7,
      eligible: 1,
      sent: 0,
      skipped: { notFound: 1, admin: 1, subscriber: 2, unsubscribed: 1, alreadySent: 1 },
    });
    expect(deps.stripe.ensureCode).not.toHaveBeenCalled();
    expect(deps.mail.sendLifecycle).not.toHaveBeenCalled();
    expect(deps.prisma.adminAudit.create).not.toHaveBeenCalled();
  });

  it('envio real: garante o codigo uma vez, grava a marca ANTES de enviar e manda o link', async () => {
    const { deps, order, created, sent } = makeDeps({
      users: [{ id: 'u1', email: 'A@x.com', name: 'Alex Lima' }, { id: 'u2', email: 'b@x.com' }],
    });
    const out = await sendFounderCampaign(deps, [' A@X.com ', 'b@x.com'], false);
    expect(out).toMatchObject({ dryRun: false, eligible: 2, sent: 2, failed: 0 });
    expect(order).toEqual(['code', 'audit', 'mail', 'audit', 'mail']);
    expect(created[0]).toMatchObject({
      action: FOUNDER_XMAS_ACTION,
      targetUserId: 'u1',
      details: { code: 'CHRISTMAS', expiresAt: FOUNDER_OFFER_ENDS.toISOString() },
    });
    expect(sent[0].html).toContain('?offer=CHRISTMAS');
    expect(sent[0].html).toContain('Hi Alex,');
  });

  it('leva de Natal: quem recebeu em outubro (codigo vencido) recebe de novo; quem ja recebeu no Natal nao', async () => {
    const { deps } = makeDeps({
      users: [{ id: 'u1', email: 'a@x.com' }, { id: 'u2', email: 'b@x.com' }],
      audits: [
        { action: FOUNDER_AUDIT_ACTION, targetUserId: 'u1' },
        { action: FOUNDER_XMAS_ACTION, targetUserId: 'u2' },
      ],
    });
    const out = await sendFounderCampaign(deps, ['a@x.com', 'b@x.com'], true);
    expect(out).toMatchObject({ eligible: 1, skipped: { alreadySent: 1 } });
  });

  it('oferta encerrada: nada sai, nem codigo na Stripe', async () => {
    const { deps } = makeDeps({ users: [{ id: 'u1', email: 'a@x.com' }], now: new Date('2027-01-01T00:00:00Z') });
    const out = await sendFounderCampaign(deps, ['a@x.com'], false);
    expect(out).toMatchObject({ sent: 0, eligible: 0 });
    expect(deps.stripe.ensureCode).not.toHaveBeenCalled();
  });

  it('e-mail recusado pelo provedor: tira a marca para tentar de novo', async () => {
    const { deps } = makeDeps({ users: [{ id: 'u1', email: 'a@x.com' }], sendOk: () => false });
    const out = await sendFounderCampaign(deps, ['a@x.com'], false);
    expect(out).toMatchObject({ sent: 0, failed: 1 });
    expect(deps.prisma.adminAudit.delete).toHaveBeenCalledWith({ where: { id: 'aud_1' } });
  });

  it('para depois de 5 falhas seguidas do provedor', async () => {
    const users = Array.from({ length: 8 }, (_, i) => ({ id: `u${i}`, email: `p${i}@x.com` }));
    const { deps } = makeDeps({ users, sendOk: () => false });
    const out = await sendFounderCampaign(deps, users.map((u) => u.email), false);
    expect(out.failed).toBe(5);
    expect(deps.mail.sendLifecycle).toHaveBeenCalledTimes(5);
  });

  it('Stripe fora do ar: nenhum e-mail sai sem codigo', async () => {
    const { deps } = makeDeps({ users: [{ id: 'u1', email: 'a@x.com' }] });
    (deps.stripe.ensureCode as jest.Mock).mockRejectedValue(new Error('stripe down'));
    const out = await sendFounderCampaign(deps, ['a@x.com'], false);
    expect(out).toMatchObject({ sent: 0, eligible: 0 });
    expect(deps.mail.sendLifecycle).not.toHaveBeenCalled();
    expect(deps.prisma.adminAudit.create).not.toHaveBeenCalled();
  });

  it('sem segredo de descadastro nada sai', async () => {
    delete process.env.EMAIL_UNSUBSCRIBE_SECRET;
    const savedClerk = process.env.CLERK_SECRET_KEY;
    delete process.env.CLERK_SECRET_KEY;
    try {
      const { deps } = makeDeps({ users: [{ id: 'u1', email: 'a@x.com' }] });
      const out = await sendFounderCampaign(deps, ['a@x.com'], false);
      expect(out).toMatchObject({ sent: 0, eligible: 0 });
      expect(deps.stripe.ensureCode).not.toHaveBeenCalled();
    } finally {
      if (savedClerk !== undefined) process.env.CLERK_SECRET_KEY = savedClerk;
    }
  });

  it(`limita a ${FOUNDER_MAX_PER_SEND} por disparo e ignora repetidos`, async () => {
    const emails = Array.from({ length: 60 }, (_, i) => `p${i}@x.com`);
    const { deps } = makeDeps({ users: [] });
    const out = await sendFounderCampaign(deps, [...emails, ...emails], true);
    expect(out.requested).toBe(FOUNDER_MAX_PER_SEND);
  });

  describe('lembretes', () => {
    const OLD = new Date('2026-11-30T12:00:00Z');
    const invite = (id: string, createdAt = OLD): Invite => ({ targetUserId: id, createdAt });

    it('e-mails: mesmo link com o codigo CHRISTMAS e a etapa na UTM; sem travessao nem emoji', () => {
      for (const stage of ['reminder', 'last_call'] as const) {
        const mail = renderFounderReminderEmail({
          stage,
          appUrl: 'https://tickrify.com',
          firstName: 'Alex',
          unsubscribeUrl: 'https://api.tickrify.com/u',
          expiresAt: FOUNDER_OFFER_ENDS,
        });
        expect(mail.from).toBe(FOUNDER_MAIL_FROM);
        expect(mail.subject).not.toContain('$');
        expect(mail.text).toContain(`utm_content=${stage}`);
        expect(mail.html).toContain(`?offer=CHRISTMAS&amp;utm_source=email`);
        expect(mail.html).not.toContain('spots');
        expect(mail.html).toContain(`utm_content=${stage}`);
        expect(mail.html).toContain('December 31');
        expect(`${mail.subject} ${mail.html}`).not.toMatch(/—|–/);
        expect(mail.html).not.toMatch(/[\u{1F300}-\u{1FAFF}☀-➿]/u);
      }
    });

    it('so para quem recebeu o convite ha 2+ dias, nao assinou, nao saiu da lista e nao recebeu esta etapa', async () => {
      const { deps, sent, created } = makeDeps({
        users: [
          { id: 'u1', email: 'a@x.com', name: 'Alex' },
          { id: 'u2', email: 'b@x.com', subscriptions: [{ status: 'active', stripeId: 'sub_1' }] },
          { id: 'u3', email: 'c@x.com' },
          { id: 'u4', email: 'd@x.com' },
          { id: 'u5', email: 'e@x.com' },
        ],
        invites: [invite('u1'), invite('u2'), invite('u3'), invite('u4'), invite('u5', new Date('2026-12-02T12:00:00Z'))],
        audits: [
          { action: UNSUBSCRIBE_AUDIT_ACTION, targetUserId: 'u3' },
          { action: founderReminderAction('reminder'), targetUserId: 'u4' },
        ],
      });
      const out = await sendFounderReminders(deps, 'reminder', false);
      expect(out).toMatchObject({
        invited: 5,
        eligible: 1,
        sent: 1,
        closed: null,
        skipped: { subscriber: 1, unsubscribed: 1, alreadySent: 1, tooRecent: 1 },
      });
      expect(sent.map((m) => m.to)).toEqual(['a@x.com']);
      expect(sent[0].html).toContain('?offer=CHRISTMAS');
      expect(created[0]).toMatchObject({ action: founderReminderAction('reminder'), targetUserId: 'u1' });
    });

    it('simulacao nao grava nem envia', async () => {
      const { deps } = makeDeps({ users: [{ id: 'u1', email: 'a@x.com' }], invites: [invite('u1')] });
      const out = await sendFounderReminders(deps, 'last_call', true);
      expect(out).toMatchObject({ dryRun: true, eligible: 1, sent: 0 });
      expect(deps.mail.sendLifecycle).not.toHaveBeenCalled();
      expect(deps.prisma.adminAudit.create).not.toHaveBeenCalled();
    });

    it('cupom invalido, sem cupom na Stripe ou oferta encerrada: nada sai', async () => {
      const base = { users: [{ id: 'u1', email: 'a@x.com' }], invites: [invite('u1')] };
      expect((await sendFounderReminders(makeDeps({ ...base, seats: { used: 3, total: null, valid: false } }).deps, 'reminder', false)).closed).toBe('coupon_invalid');
      expect((await sendFounderReminders(makeDeps({ ...base, seats: null }).deps, 'reminder', false)).closed).toBe('stripe_unavailable');
      const ended = makeDeps({ ...base, now: new Date('2027-01-01T00:00:00Z') });
      expect((await sendFounderReminders(ended.deps, 'reminder', false)).closed).toBe('ended');
      expect(ended.deps.mail.sendLifecycle).not.toHaveBeenCalled();
    });

    it('provedor recusou: tira a marca para o proximo disparo tentar de novo', async () => {
      const { deps } = makeDeps({ users: [{ id: 'u1', email: 'a@x.com' }], invites: [invite('u1')], sendOk: () => false });
      const out = await sendFounderReminders(deps, 'reminder', false);
      expect(out).toMatchObject({ sent: 0, failed: 1 });
      expect(deps.prisma.adminAudit.delete).toHaveBeenCalledWith({ where: { id: 'aud_1' } });
    });

  });

  describe('piloto automatico (fila + volta diaria)', () => {
    type Row = { id: string; action: string; targetUserId?: string | null; targetEmail?: string | null; createdAt: Date; details?: unknown };
    const match = (v: unknown, cond: any) =>
      cond === undefined ? true : cond && typeof cond === 'object' && 'in' in cond ? cond.in.includes(v) : v === cond;

    function world(opts: { users: U[]; now: Date; rows?: Row[]; sendOk?: () => boolean }) {
      const rows: Row[] = [...(opts.rows ?? [])];
      let seq = rows.length;
      const users = opts.users.map((u) => ({ name: null, role: 'user', subscriptions: [], ...u }));
      const sent: string[] = [];
      const where = (w: any) => (r: Row) =>
        match(r.action, w?.action) && match(r.targetEmail, w?.targetEmail) && match(r.targetUserId, w?.targetUserId);
      const prisma: any = {
        user: {
          findMany: jest.fn(async ({ where: w }: any) =>
            users.filter((u) => (w.email ? w.email.in.includes(u.email.toLowerCase()) : w.id.in.includes(u.id))),
          ),
        },
        adminAudit: {
          findMany: jest.fn(async ({ where: w }: any) => rows.filter(where(w))),
          findFirst: jest.fn(async ({ where: w }: any) => rows.find(where(w)) ?? null),
          create: jest.fn(async ({ data }: any) => {
            seq += 1;
            const row = { id: `r${String(seq).padStart(4, '0')}`, createdAt: opts.now, ...data };
            rows.push(row);
            return { id: row.id };
          }),
          delete: jest.fn(async ({ where: w }: any) => {
            const i = rows.findIndex((r) => r.id === w.id);
            if (i >= 0) rows.splice(i, 1);
            return {};
          }),
        },
      };
      const deps: FounderDeps = {
        prisma,
        mail: {
          sendLifecycle: jest.fn(async (to: string) => {
            sent.push(to);
            return opts.sendOk ? opts.sendOk() : true;
          }),
        },
        stripe: { ensureCode: jest.fn().mockResolvedValue({}), seats: jest.fn().mockResolvedValue({ used: 0, total: null, valid: true }) },
        appUrl: 'https://tickrify.com',
        apiBaseUrl: 'https://api.tickrify.com',
        now: () => opts.now,
        sleep: async () => undefined,
        log: jest.fn(),
      };
      return { deps, rows, sent, prisma };
    }

    it('fila: sem repetir e-mail; pendentes sao os da fila que ainda nao receberam o convite de Natal', async () => {
      const { prisma } = world({ users: [], now: NOW, rows: [{ id: 'x1', action: FOUNDER_XMAS_ACTION, targetEmail: 'b@x.com', createdAt: NOW }] });
      expect(await queueFounderInvites(prisma, ['A@x.com', 'b@x.com', 'a@x.com'])).toEqual({ queued: 2, alreadyQueued: 0 });
      expect(await queueFounderInvites(prisma, ['a@x.com', 'c@x.com'])).toEqual({ queued: 1, alreadyQueued: 1 });
      expect(await pendingFounderQueue(prisma)).toEqual(['a@x.com', 'c@x.com']);
    });

    it('antes das 13h UTC e depois do fim da oferta nao faz nada', async () => {
      for (const now of [new Date('2026-12-03T12:59:00Z'), new Date('2027-01-01T13:30:00Z')]) {
        const { deps, rows } = world({ users: [{ id: 'u1', email: 'a@x.com' }], now, rows: [{ id: 'q1', action: FOUNDER_QUEUE_ACTION, targetEmail: 'a@x.com', createdAt: now }] });
        expect(await runFounderAutopilot(deps)).toBeNull();
        expect(rows).toHaveLength(1);
      }
    });

    it('uma volta por dia: convida a fila ate 40, pulando quem nao pode receber sem travar; a segunda chamada do dia nao envia', async () => {
      const now = new Date('2026-12-03T13:05:00Z');
      const users: U[] = Array.from({ length: 45 }, (_, i) => ({ id: `u${i}`, email: `p${i}@x.com` }));
      users[0] = { id: 'u0', email: 'p0@x.com', subscriptions: [{ status: 'active', stripeId: 'sub_1' }] };
      const queue: Row[] = users.map((u, i) => ({ id: `q${String(i).padStart(3, '0')}`, action: FOUNDER_QUEUE_ACTION, targetEmail: u.email, createdAt: NOW }));
      const { deps, sent } = world({ users, now, rows: queue });
      const out = await runFounderAutopilot(deps);
      expect(out?.day).toBe('2026-12-03');
      expect(out?.invites).toMatchObject({ sent: 40, skipped: { subscriber: 1 } });
      expect(out?.reminders).toBeNull();
      expect(sent).toHaveLength(40);
      expect(sent).not.toContain('p0@x.com');
      expect(await runFounderAutopilot(deps)).toBeNull();
      expect(sent).toHaveLength(40);
    });

    it('com sobra de cota manda o lembrete; a partir de 29/12 manda o ultimo aviso', async () => {
      const invited: Row = { id: 'i1', action: FOUNDER_XMAS_ACTION, targetUserId: 'u1', targetEmail: 'a@x.com', createdAt: new Date('2026-12-02T19:00:00Z') };
      const a = world({ users: [{ id: 'u1', email: 'a@x.com' }], now: new Date('2026-12-05T13:10:00Z'), rows: [invited] });
      const out = await runFounderAutopilot(a.deps);
      expect(out?.invites).toBeNull();
      expect(out?.reminders).toMatchObject({ stage: 'reminder', sent: 1 });
      expect(a.rows.some((r) => r.action === founderReminderAction('reminder'))).toBe(true);

      const b = world({ users: [{ id: 'u1', email: 'a@x.com' }], now: new Date('2026-12-29T14:00:00Z'), rows: [invited] });
      expect((await runFounderAutopilot(b.deps))?.reminders).toMatchObject({ stage: 'last_call', sent: 1 });
    });

    it('duas instancias no mesmo dia: so a primeira marca roda', async () => {
      const now = new Date('2026-12-03T13:05:00Z');
      const { deps, rows } = world({
        users: [{ id: 'u1', email: 'a@x.com' }],
        now,
        rows: [{ id: 'r0000', action: FOUNDER_DAY_ACTION, targetEmail: 'other', createdAt: now }],
      });
      // A outra instancia marcou o mesmo dia um instante antes, entre a nossa leitura e a nossa marca.
      (deps.prisma.adminAudit.findFirst as jest.Mock).mockResolvedValueOnce(null);
      rows.push({ id: 'r0001', action: FOUNDER_DAY_ACTION, targetEmail: '2026-12-03', createdAt: now });
      expect(await runFounderAutopilot(deps)).toBeNull();
      expect(rows.filter((r) => r.action === FOUNDER_DAY_ACTION && r.targetEmail === '2026-12-03')).toHaveLength(1);
      expect(deps.mail.sendLifecycle).not.toHaveBeenCalled();
    });
  });
});
