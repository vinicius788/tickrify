import { HttpException } from '@nestjs/common';
import {
  RECAP_RULES,
  computeMonthlyRecap,
  loadRecapEmailCandidates,
  recapEmailAuditAction,
  recapMonth,
  recapRowsQuery,
  runRecapNoticeSweep,
  type RecapRow,
} from './monthly-recap';
import { TradesService } from './trades.service';
import { TradesController } from './trades.controller';
import { resetUserNoticeForTest } from '../../common/user-notice';
import { renderLifecycleEmail, runLifecycleSweep, type LifecycleDeps } from '../mail/lifecycle-email';

const ME = 'user-me';
const row = (over: Partial<RecapRow> = {}): RecapRow => ({ userId: ME, symbol: 'BTCUSDT', verdict: null, rrTp1: null, rrTp2: null, ...over });
const many = (n: number, over: Partial<RecapRow> = {}) => Array.from({ length: n }, () => row(over));

describe('recapMonth', () => {
  it('e o mes fechado anterior em UTC', () => {
    const m = recapMonth(new Date('2026-12-02T10:00:00Z'));
    expect(m.key).toBe('2026-11');
    expect(m.name).toBe('November');
    expect(m.start.toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(m.end.toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  it('em janeiro volta para dezembro do ano anterior', () => {
    const m = recapMonth(new Date('2027-01-01T00:30:00Z'));
    expect(m.key).toBe('2026-12');
    expect(m.start.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(m.end.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
});

describe('computeMonthlyRecap', () => {
  it('sem analise no mes nao ha recap', () => {
    expect(computeMonthlyRecap(ME, '2026-11', [], 0)).toBeNull();
    expect(computeMonthlyRecap(ME, '2026-11', many(3, { userId: 'other' }), 2)).toBeNull();
  });

  it('so conta a propria conta, mesmo se a consulta trouxer outra', () => {
    const r = computeMonthlyRecap(ME, '2026-11', [...many(2), ...many(9, { userId: 'other', verdict: 'tp1', rrTp1: 9 })], 1)!;
    expect(r.analyses).toBe(2);
    expect(r.closed).toBe(0);
    expect(r.bestTrade).toBeNull();
  });

  it('abaixo de 5 fechadas mostra as contagens e esconde a taxa', () => {
    const r = computeMonthlyRecap(ME, '2026-11', [
      ...many(3, { verdict: 'tp1', rrTp1: 1.5 }), row({ verdict: 'stop' }),
      row({ verdict: 'breakeven' }), row({ verdict: 'open' }), row(),
    ], 2)!;
    expect(r.closed).toBe(4);
    expect(r.wins).toBe(3);
    expect(r.winRate).toBeNull();
    expect(r.minClosedForRate).toBe(5);
    expect(r.setupsFollowed).toBe(2);
  });

  it('com 5 fechadas mostra a taxa (alvo antes do stop, como o espelho)', () => {
    const r = computeMonthlyRecap(ME, '2026-11', [...many(3, { verdict: 'tp2', rrTp2: 2 }), ...many(2, { verdict: 'stop' }), row({ verdict: 'breakeven' })], 0)!;
    expect(r.closed).toBe(RECAP_RULES.minClosedForRate);
    expect(r.winRate).toBeCloseTo(0.6);
  });

  it('ativo mais analisado e melhor operacao em R, sem nenhum valor em dinheiro', () => {
    const r = computeMonthlyRecap(ME, '2026-11', [
      ...many(3, { symbol: 'EURUSD' }),
      row({ symbol: 'BTCUSDT', verdict: 'tp1', rrTp1: 1.234 }),
      row({ symbol: 'XAUUSD', verdict: 'tp2', rrTp1: 1, rrTp2: 2.5 }),
      row({ symbol: 'ETHUSDT', verdict: 'stop', rrTp1: 3 }),
      row({ symbol: 'SOLUSDT', verdict: 'tp1', rrTp1: null }),
    ], 0)!;
    expect(r.topSymbol).toEqual({ symbol: 'EURUSD', analyses: 3 });
    expect(r.bestTrade).toEqual({ symbol: 'XAUUSD', r: 2.5 });
    expect(JSON.stringify(r)).not.toMatch(/pnl|amount|\$/i);
  });
});

describe('TradesService.recap e rota', () => {
  it('consulta so o dono e so o mes fechado anterior', async () => {
    const queryRaw = jest.fn().mockResolvedValueOnce([...many(2), row({ userId: 'other' })]).mockResolvedValueOnce([{ n: 1 }]);
    const service = new TradesService({ $queryRaw: queryRaw } as any, {} as any, {} as any);
    const { recap } = await service.recap(ME, new Date('2026-12-03T12:00:00Z'));
    const sql = queryRaw.mock.calls[0][0];
    expect(sql.sql).toContain('WHERE a."userId" = ?');
    expect(sql.values).toEqual([ME, new Date('2026-11-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'), RECAP_RULES.maxRows]);
    expect(queryRaw.mock.calls[1][0].values[0]).toBe(ME);
    expect(recap).toMatchObject({ month: '2026-11', analyses: 2, setupsFollowed: 1 });
  });

  it('mes sem analise devolve recap null sem contar setups', async () => {
    const queryRaw = jest.fn().mockResolvedValueOnce([]);
    const service = new TradesService({ $queryRaw: queryRaw } as any, {} as any, {} as any);
    expect(await service.recap(ME)).toEqual({ recap: null });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('falha de banco vira 503', async () => {
    const service = new TradesService({ $queryRaw: jest.fn().mockRejectedValue(new Error('x')) } as any, {} as any, {} as any);
    await expect(service.recap(ME)).rejects.toBeInstanceOf(HttpException);
  });

  it('gratis esgotado recebe 402 e nao le nada', async () => {
    const trades = { recap: jest.fn() };
    const locked = new HttpException('locked', 402);
    const ai = { isFreeLocked: jest.fn().mockResolvedValue(true), freeLockedError: () => locked };
    const controller = new TradesController(trades as any, ai as any, {} as any, {} as any);
    await expect(controller.recap({ id: ME, clerkUserId: 'c' })).rejects.toBe(locked);
    expect(trades.recap).not.toHaveBeenCalled();
  });

  it('a consulta conta so analises concluidas dentro do mes', () => {
    const sql = recapRowsQuery('abc', recapMonth(new Date('2026-12-01T00:00:00Z'))).sql;
    expect(sql).toMatch(/a\."status" = 'completed'/);
    expect(sql).toMatch(/a\."createdAt" >= \? AND a\."createdAt" < \?/);
  });
});

/** Banco falso: so o que o aviso usa (UserNotice e o candidato). */
function noticeDb(candidates: Array<{ userId: string; clerkUserId: string | null; chatId: string | null; hasPush: boolean }>) {
  const notices = new Map<string, string[]>();
  const queryRaw = jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    if (text.includes('FROM "tickrify"."User" u')) {
      const period = values[values.length - 2];
      return candidates.filter((c) => !notices.has(`${c.userId}|monthly_recap|${period}`));
    }
    return [];
  });
  const executeRaw = jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    if (text.includes('INSERT INTO "tickrify"."UserNotice"')) {
      const key = values.slice(0, 3).join('|');
      if (notices.has(key)) return 0;
      notices.set(key, []);
      return 1;
    }
    if (text.includes('UPDATE "tickrify"."UserNotice"')) {
      const [channels, userId, kind, period] = values as [string[], string, string, string];
      notices.set(`${userId}|${kind}|${period}`, channels);
    }
    return 1;
  });
  return { prisma: { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: jest.fn(async () => 0) }, notices };
}

describe('aviso do recap (push e Telegram)', () => {
  beforeEach(() => resetUserNoticeForTest());

  const telegramOk = () => jest.fn(async () => ({ status: 200, json: async () => ({ ok: true, result: {} }) }));

  it('uma vez por pessoa e mes, mesmo com duas voltas', async () => {
    const { prisma, notices } = noticeDb([{ userId: 'u1', clerkUserId: 'c1', chatId: '42', hasPush: false }]);
    const fetchImpl = telegramOk();
    const capture = jest.fn();
    const deps = {
      prisma: prisma as any,
      vapid: null,
      telegramToken: 't',
      canSee: async () => true,
      appUrl: 'https://tickrify.com',
      now: () => new Date('2026-12-02T14:00:00Z'),
      capture,
      telegramFetch: fetchImpl as any,
      log: () => undefined,
    };
    expect(await runRecapNoticeSweep(deps)).toEqual({ due: 1, sent: 1 });
    expect(await runRecapNoticeSweep(deps)).toEqual({ due: 0, sent: 0 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchImpl.mock.calls[0] as any)[1].body);
    expect(body.text).toContain('Your November recap is ready');
    expect(body.text).not.toMatch(/[—–]/);
    expect(notices.get('u1|monthly_recap|2026-11')).toEqual(['telegram']);
    expect(capture).toHaveBeenCalledWith('c1', 'recap_notified', { month: '2026-11', channels: ['telegram'] }, { dedupeKey: 'recap_notified:u1:2026-11' });
  });

  it('outra instancia que ja reservou: nao envia', async () => {
    const { prisma, notices } = noticeDb([{ userId: 'u1', clerkUserId: 'c1', chatId: '42', hasPush: false }]);
    const fetchImpl = telegramOk();
    // Reserva feita entre a consulta e o envio (a consulta ainda o traz).
    prisma.$executeRaw.mockImplementationOnce(async () => 0);
    await runRecapNoticeSweep({
      prisma: prisma as any, vapid: null, telegramToken: 't', canSee: async () => true,
      appUrl: 'https://tickrify.com', now: () => new Date('2026-12-02T14:00:00Z'), telegramFetch: fetchImpl as any, log: () => undefined,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(notices.size).toBe(0);
  });

  it('conta travada e reservada sem envio; fora dos 7 dias ou antes das 13h UTC nada roda', async () => {
    const { prisma, notices } = noticeDb([{ userId: 'u1', clerkUserId: 'c1', chatId: '42', hasPush: false }]);
    const fetchImpl = telegramOk();
    const base = { prisma: prisma as any, vapid: null, telegramToken: 't', appUrl: 'https://tickrify.com', telegramFetch: fetchImpl as any, log: () => undefined };
    expect(await runRecapNoticeSweep({ ...base, canSee: async () => true, now: () => new Date('2026-12-08T14:00:00Z') })).toEqual({ due: 0, sent: 0 });
    expect(await runRecapNoticeSweep({ ...base, canSee: async () => true, now: () => new Date('2026-12-02T09:00:00Z') })).toEqual({ due: 0, sent: 0 });
    expect(await runRecapNoticeSweep({ ...base, canSee: async () => false, now: () => new Date('2026-12-02T14:00:00Z') })).toEqual({ due: 1, sent: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(notices.get('u1|monthly_recap|2026-11')).toEqual([]);
  });
});

describe('e-mail do recap (ciclo de vida)', () => {
  const env = { ...process.env };
  beforeEach(() => { process.env.EMAIL_UNSUBSCRIBE_SECRET = 'test-only-secret'; });
  afterEach(() => { process.env = { ...env }; });

  it('teto de 24h cheio: nenhum candidato', async () => {
    const queryRaw = jest.fn().mockResolvedValueOnce([{ n: RECAP_RULES.emailsPer24h }]);
    expect(await loadRecapEmailCandidates({ $queryRaw: queryRaw } as any, async () => true, new Date('2026-12-02T14:00:00Z'))).toEqual([]);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('candidato marcado com o mes; travado fica fora', async () => {
    const queryRaw = jest.fn()
      .mockResolvedValueOnce([{ n: 0 }])
      .mockResolvedValueOnce([
        { userId: 'u1', email: 'a@example.com', name: 'Ana', clerkUserId: 'c1', analyses: 12 },
        { userId: 'u2', email: 'b@example.com', name: null, clerkUserId: 'c2', analyses: 3 },
      ]);
    const out = await loadRecapEmailCandidates({ $queryRaw: queryRaw } as any, async (id) => id === 'u1', new Date('2026-12-02T14:00:00Z'));
    expect(out).toEqual([expect.objectContaining({ userId: 'u1', auditAction: 'lifecycle:monthly_recap:2026-11', recap: { month: '2026-11', monthName: 'November', analyses: 12 } })]);
  });

  it('assinante recebe, uma vez no mes, com descadastro', async () => {
    const audits: Array<{ action: string; targetUserId: string }> = [];
    const sent: string[] = [];
    const deps: LifecycleDeps = {
      prisma: {
        user: { findMany: jest.fn(async () => []), findUnique: jest.fn(async () => null) },
        subscription: { findFirst: jest.fn(async () => ({ id: 's' })) },
        adminAudit: {
          findMany: jest.fn(async () => []),
          findFirst: jest.fn(async ({ where }: any) =>
            audits.find((a) => (typeof where.action === 'string' ? a.action === where.action : a.action.startsWith(where.action.startsWith)) && a.targetUserId === where.targetUserId && !where.createdAt) ?? null),
          create: jest.fn(async ({ data }: any) => { audits.push(data); return { id: 'a' }; }),
          delete: jest.fn(),
        },
      } as any,
      loadRecapCandidates: async () => [{
        userId: 'u1', email: 'a@example.com', name: 'Ana', clerkUserId: null,
        auditAction: recapEmailAuditAction('2026-11'), recap: { month: '2026-11', monthName: 'November', analyses: 12 },
      }],
      mail: { sendLifecycle: jest.fn(async (_to, email) => { sent.push(email.subject); return true; }) },
      isEnabled: (kind) => kind === 'monthly_recap',
      appUrl: 'https://tickrify.com',
      apiBaseUrl: 'https://tickrify.onrender.com',
      now: () => new Date('2026-12-02T14:00:00Z'),
      log: () => undefined,
    };
    await runLifecycleSweep(deps);
    await runLifecycleSweep(deps);
    expect(sent).toEqual(['Your November on Tickrify']);
    expect(audits).toEqual([expect.objectContaining({ action: 'lifecycle:monthly_recap:2026-11', targetUserId: 'u1' })]);
  });

  it('texto em ingles, sem travessao, sem emoji, sem prometer resultado', () => {
    const email = renderLifecycleEmail('monthly_recap', {
      appUrl: 'https://tickrify.com', unsubscribeUrl: 'https://x/u', firstName: 'Ana', recap: { monthName: 'November', analyses: 1 },
    });
    expect(email.html).toContain('In November you ran 1 analysis on Tickrify.');
    expect(email.html).toContain('utm_campaign=monthly_recap');
    expect(email.html).toContain('https://x/u');
    expect(email.html + email.subject).not.toMatch(/[—–]|\p{Extended_Pictographic}|guarantee|profit/u);
  });
});
