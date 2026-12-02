import {
  RITUAL_LANGS,
  RITUAL_RULES,
  computeWeeklyDigest,
  digestEmailAuditAction,
  digestEmailRoom,
  digestPeriod,
  loadDigestEmailCandidates,
  premarketDue,
  renderDigestCopy,
  renderPremarketCopy,
  runPremarketLevelsSweep,
  runWeeklyDigestSweep,
  type WeeklyDigest,
} from './rituals';
import type { TradeMirror } from './trade-mirror';
import { resetUserNoticeForTest } from '../../common/user-notice';
import { renderLifecycleEmail, runLifecycleSweep, type LifecycleDeps } from '../mail/lifecycle-email';

// Domingo 06/12/2026.
const SUNDAY_22_UTC = new Date('2026-12-06T22:00:00Z');
// Segunda 07/12/2026, 08:30 em Londres (inverno = UTC).
const MONDAY_LONDON_OPEN = new Date('2026-12-07T08:30:00Z');

const DIGEST: WeeklyDigest = { analyses: 4, wins: 2, stops: 1, openWatches: 1, highlight: null };

describe('horario dos rituais', () => {
  it('resumo: domingo a partir das 19h no fuso; sem fuso, 21h UTC', () => {
    // 19:30 em Sao Paulo = 22:30 UTC.
    expect(digestPeriod(new Date('2026-12-06T22:30:00Z'), 'America/Sao_Paulo')).toBe('2026-12-06');
    expect(digestPeriod(new Date('2026-12-06T21:30:00Z'), 'America/Sao_Paulo')).toBeNull();
    expect(digestPeriod(new Date('2026-12-06T20:59:00Z'), null)).toBeNull();
    expect(digestPeriod(new Date('2026-12-06T21:00:00Z'), null)).toBe('2026-12-06');
    expect(digestPeriod(new Date('2026-12-05T22:00:00Z'), null)).toBeNull();
    // Fuso invalido vale como sem fuso.
    expect(digestPeriod(new Date('2026-12-06T21:00:00Z'), 'Mars/Base')).toBe('2026-12-06');
  });

  it('niveis: cripto 08h no fuso da pessoa, forex na abertura de Londres em dia util', () => {
    const crypto = new Set(['crypto']);
    const fx = new Set(['fx']);
    expect(premarketDue(new Date('2026-12-07T11:10:00Z'), 'America/Sao_Paulo', crypto)?.period).toBe('2026-12-07');
    expect(premarketDue(new Date('2026-12-07T10:10:00Z'), 'America/Sao_Paulo', crypto)).toBeNull();
    expect(premarketDue(new Date('2026-12-07T14:10:00Z'), 'America/Sao_Paulo', crypto)).toBeNull();
    expect(premarketDue(MONDAY_LONDON_OPEN, 'America/Sao_Paulo', fx)?.markets).toEqual(new Set(['fx']));
    // Sabado: forex fechado, cripto segue.
    expect(premarketDue(new Date('2026-12-05T08:30:00Z'), null, fx)).toBeNull();
    expect(premarketDue(new Date('2026-12-05T08:30:00Z'), null, new Set(['fx', 'crypto']))?.markets).toEqual(new Set(['crypto']));
  });
});

describe('computeWeeklyDigest', () => {
  it('semana sem analise: nada', () => {
    expect(computeWeeklyDigest('me', [], null, 3)).toBeNull();
    expect(computeWeeklyDigest('me', [{ userId: 'other', verdict: 'tp1' }], null, 0)).toBeNull();
  });

  it('conta so a propria conta; resultado pela regra do espelho; destaque do espelho', () => {
    const mirror = {
      bestContext: { symbol: 'BTCUSDT', timeframe: '15m', trades: 6, wins: 4, winRate: 4 / 6, hourBandUtc: null },
      costlyHabit: null,
    } as unknown as TradeMirror;
    const d = computeWeeklyDigest('me', [
      { userId: 'me', verdict: 'tp1' }, { userId: 'me', verdict: 'tp2' }, { userId: 'me', verdict: 'stop' },
      { userId: 'me', verdict: 'breakeven' }, { userId: 'me', verdict: null }, { userId: 'other', verdict: 'stop' },
    ], mirror, 2)!;
    expect(d).toEqual({ analyses: 5, wins: 2, stops: 1, openWatches: 2, highlight: { kind: 'context', asset: 'BTCUSDT 15m', wins: 4, trades: 6 } });
  });
});

describe('texto dos rituais', () => {
  it('seis idiomas, sem travessao, sem emoji, sem dinheiro', () => {
    for (const lang of RITUAL_LANGS) {
      const digest = renderDigestCopy(lang, { ...DIGEST, highlight: { kind: 'habit', habit: 'watch_entry', wins: 1, trades: 6 } });
      const levels = renderPremarketCopy(lang, [{ symbol: 'EURUSD', timeframe: '15m', levels: { above: { price: 1.0912, atr: 1, pct: 0.3 }, below: null } }]);
      const all = [digest.title, ...digest.lines, digest.button, levels.title, ...levels.lines, levels.footer, levels.button].join(' ');
      expect(all).not.toMatch(/[—–]|\p{Extended_Pictographic}|\$|profit|guarantee/u);
      expect(digest.lines).toHaveLength(4);
      expect(levels.lines[0]).toContain('EURUSD 15m');
      expect(levels.lines[0]).toContain('1.0912');
    }
    expect(renderDigestCopy('pt', DIGEST).lines[0]).toBe('4 análises nesta semana.');
    expect(renderDigestCopy('en', { ...DIGEST, analyses: 1, wins: 0, stops: 0, openWatches: 0 }).lines).toEqual([
      '1 analysis this week.', 'No outcomes marked this week yet.',
    ]);
  });
});

type FakeUser = {
  userId: string; clerkUserId: string | null; chatId: string | null; hasPush: boolean;
  lang?: string | null; timezone?: string | null; enabled?: boolean | null; isSubscriber?: boolean;
  assets?: Array<{ symbol: string; timeframe: string }>;
};

/** Banco falso: UserNotice e as listas de candidatos dos dois rituais. */
function ritualDb(users: FakeUser[]) {
  const notices = new Map<string, string[]>();
  const queryRaw = jest.fn(async (strings: TemplateStringsArray) => {
    const text = strings.join('?');
    if (text.includes('FROM "tickrify"."UserWatchAsset" w')) {
      return users.flatMap((u) => (u.assets ?? []).map((a) => ({
        userId: u.userId, clerkUserId: u.clerkUserId, chatId: u.chatId, hasPush: u.hasPush, lang: u.lang ?? null,
        timezone: u.timezone ?? null, enabled: u.enabled ?? null, isSubscriber: u.isSubscriber ?? false, ...a,
      })));
    }
    if (text.includes('FROM "tickrify"."User" u')) {
      return users.map((u) => ({ userId: u.userId, clerkUserId: u.clerkUserId, chatId: u.chatId, hasPush: u.hasPush, lang: u.lang ?? null, timezone: u.timezone ?? null, enabled: u.enabled ?? null }));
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

const telegramOk = () => jest.fn(async () => ({ status: 200, json: async () => ({ ok: true, result: {} }) }));
const sentTexts = (fetchImpl: jest.Mock) => fetchImpl.mock.calls.map((call) => JSON.parse((call as any)[1].body));

describe('resumo semanal por push e Telegram', () => {
  beforeEach(() => resetUserNoticeForTest());

  const base = (prisma: unknown, fetchImpl: jest.Mock, over: Record<string, unknown> = {}) => ({
    prisma: prisma as any, vapid: null, telegramToken: 't', canSee: async () => true, appUrl: 'https://tickrify.com',
    now: () => SUNDAY_22_UTC, telegramFetch: fetchImpl as any, log: () => undefined, loadDigest: async () => DIGEST, ...over,
  });

  it('uma vez por pessoa e semana, mesmo com duas voltas, no idioma dela', async () => {
    const { prisma, notices } = ritualDb([{ userId: 'u1', clerkUserId: 'c1', chatId: '42', hasPush: false, lang: 'pt' }]);
    const fetchImpl = telegramOk();
    const capture = jest.fn();
    expect(await runWeeklyDigestSweep(base(prisma, fetchImpl, { capture }))).toEqual({ due: 1, sent: 1 });
    expect(await runWeeklyDigestSweep(base(prisma, fetchImpl, { capture }))).toEqual({ due: 1, sent: 0 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [body] = sentTexts(fetchImpl);
    expect(body.text).toContain('Sua semana no Tickrify');
    expect(body.reply_markup.inline_keyboard[0][0].url).toContain('ritual=weekly_digest&utm_source=telegram');
    expect(notices.get('u1|weekly_digest|2026-12-06')).toEqual(['telegram']);
    expect(capture).toHaveBeenCalledWith('c1', 'weekly_digest_sent', { channel: 'telegram', period: '2026-12-06', analyses: 4 }, { dedupeKey: 'weekly_digest_sent:u1:2026-12-06:telegram' });
  });

  it('semana sem analise nao envia nem reserva', async () => {
    const { prisma, notices } = ritualDb([{ userId: 'u1', clerkUserId: 'c1', chatId: '42', hasPush: false }]);
    const fetchImpl = telegramOk();
    expect(await runWeeklyDigestSweep(base(prisma, fetchImpl, { loadDigest: async () => null }))).toEqual({ due: 0, sent: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(notices.size).toBe(0);
  });

  it('desligado em Configuracoes, fora do domingo ou conta travada: nao envia', async () => {
    const fetchImpl = telegramOk();
    const off = ritualDb([{ userId: 'u1', clerkUserId: 'c1', chatId: '42', hasPush: false, enabled: false }]);
    expect(await runWeeklyDigestSweep(base(off.prisma, fetchImpl))).toEqual({ due: 0, sent: 0 });
    const saturday = ritualDb([{ userId: 'u1', clerkUserId: 'c1', chatId: '42', hasPush: false }]);
    expect(await runWeeklyDigestSweep(base(saturday.prisma, fetchImpl, { now: () => new Date('2026-12-05T22:00:00Z') }))).toEqual({ due: 0, sent: 0 });
    const locked = ritualDb([{ userId: 'u1', clerkUserId: 'c1', chatId: '42', hasPush: false }]);
    expect(await runWeeklyDigestSweep(base(locked.prisma, fetchImpl, { canSee: async () => false }))).toEqual({ due: 1, sent: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('niveis do dia', () => {
  beforeEach(() => resetUserNoticeForTest());

  const level = (price: number) => ({ price, atr: 1, pct: 0.5 });
  const levels = jest.fn(async (symbol: string) => ({
    price: 1, atr: 1, trend: null, candleAt: 0,
    above: level(symbol === 'EURUSD' ? 1.0912 : symbol === 'GBPUSD' ? 1.2733 : 99000), below: level(symbol === 'EURUSD' ? 1.0851 : 95000),
  }));
  const base = (prisma: unknown, fetchImpl: jest.Mock, over: Record<string, unknown> = {}) => ({
    prisma: prisma as any, vapid: null, telegramToken: 't', canSee: async () => true, appUrl: 'https://tickrify.com',
    now: () => MONDAY_LONDON_OPEN, telegramFetch: fetchImpl as any, log: () => undefined, levels, ...over,
  });

  it('uma mensagem por pessoa por dia, so com os ativos dela', async () => {
    const { prisma, notices } = ritualDb([
      { userId: 'u1', clerkUserId: 'c1', chatId: '1', hasPush: false, assets: [{ symbol: 'EURUSD', timeframe: '15m' }, { symbol: 'BTCUSDT', timeframe: '1h' }] },
      { userId: 'u2', clerkUserId: 'c2', chatId: '2', hasPush: false, timezone: 'Europe/London', assets: [{ symbol: 'GBPUSD', timeframe: '5m' }] },
    ]);
    const fetchImpl = telegramOk();
    const capture = jest.fn();
    expect(await runPremarketLevelsSweep(base(prisma, fetchImpl, { capture }))).toEqual({ due: 2, sent: 2 });
    await runPremarketLevelsSweep(base(prisma, fetchImpl, { capture }));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [first, second] = sentTexts(fetchImpl);
    expect(first.chat_id).toBe('1');
    // u1 sem fuso: 08:30 UTC = abertura de Londres e tambem 08h UTC para a cripto.
    expect(first.text).toContain('EURUSD 15m: above 1.0912, below 1.0851');
    expect(first.text).toContain('BTCUSDT 1h');
    expect(first.text).not.toContain('GBPUSD');
    expect(second.chat_id).toBe('2');
    expect(second.text).toContain('GBPUSD 5m');
    expect(second.text).not.toMatch(/EURUSD|BTCUSDT/);
    expect(notices.get('u1|premarket_levels|2026-12-07')).toEqual(['telegram']);
    expect(capture).toHaveBeenCalledWith('c1', 'premarket_levels_sent', { channel: 'telegram', period: '2026-12-07', assets: 2 }, { dedupeKey: 'premarket_levels_sent:u1:2026-12-07:telegram' });
  });

  it('desligado, sem velas ou fora da abertura: nao envia', async () => {
    const fetchImpl = telegramOk();
    const off = ritualDb([{ userId: 'u1', clerkUserId: 'c1', chatId: '1', hasPush: false, enabled: false, assets: [{ symbol: 'EURUSD', timeframe: '15m' }] }]);
    expect(await runPremarketLevelsSweep(base(off.prisma, fetchImpl))).toEqual({ due: 0, sent: 0 });
    const noCandles = ritualDb([{ userId: 'u1', clerkUserId: 'c1', chatId: '1', hasPush: false, assets: [{ symbol: 'EURUSD', timeframe: '15m' }] }]);
    expect(await runPremarketLevelsSweep(base(noCandles.prisma, fetchImpl, { levels: async () => null }))).toEqual({ due: 0, sent: 0 });
    expect(noCandles.notices.size).toBe(0);
    const late = ritualDb([{ userId: 'u1', clerkUserId: 'c1', chatId: '1', hasPush: false, assets: [{ symbol: 'EURUSD', timeframe: '15m' }] }]);
    expect(await runPremarketLevelsSweep(base(late.prisma, fetchImpl, { now: () => new Date('2026-12-07T13:00:00Z') }))).toEqual({ due: 0, sent: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('respeita o teto de ativos do plano', async () => {
    const assets = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'].map((symbol) => ({ symbol, timeframe: '1h' }));
    const { prisma } = ritualDb([{ userId: 'u1', clerkUserId: 'c1', chatId: '1', hasPush: false, assets }]);
    const fetchImpl = telegramOk();
    await runPremarketLevelsSweep(base(prisma, fetchImpl));
    const [body] = sentTexts(fetchImpl);
    expect(body.text).toContain('ETHUSDT');
    expect(body.text).not.toContain('SOLUSDT');
  });
});

describe('e-mail do resumo e cota da Resend', () => {
  const env = { ...process.env };
  beforeEach(() => { process.env.EMAIL_UNSUBSCRIBE_SECRET = 'test-only-secret'; });
  afterEach(() => { process.env = { ...env }; });

  it('cabe o que sobra da cota diaria, com 20 de reserva, e o teto proprio', () => {
    expect(digestEmailRoom({ all: 0, digest: 0 })).toBe(RITUAL_RULES.digestEmailBatch);
    expect(digestEmailRoom({ all: 79, digest: 0 })).toBe(1);
    expect(digestEmailRoom({ all: 80, digest: 0 })).toBe(0);
    expect(digestEmailRoom({ all: 95, digest: 0 })).toBe(0);
    expect(digestEmailRoom({ all: 30, digest: RITUAL_RULES.digestEmailsPer24h })).toBe(0);
  });

  it('cota cheia: nenhum candidato e nem consulta a lista', async () => {
    const queryRaw = jest.fn().mockResolvedValueOnce([{ all: 80, digest: 0 }]).mockResolvedValueOnce([{ n: 0 }]);
    expect(await loadDigestEmailCandidates({ $queryRaw: queryRaw } as any, async () => true, SUNDAY_22_UTC, async () => DIGEST)).toEqual([]);
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it('assinante primeiro (ordem da consulta), corta no limite, pula desligado e semana vazia', async () => {
    const queryRaw = jest.fn()
      .mockResolvedValueOnce([{ all: 78, digest: 0 }])
      .mockResolvedValueOnce([{ n: 0 }])
      .mockResolvedValueOnce([
        { userId: 'off', email: 'o@example.com', name: null, clerkUserId: null, lang: null, timezone: null, enabled: false },
        { userId: 'empty', email: 'e@example.com', name: null, clerkUserId: null, lang: null, timezone: null, enabled: null },
        { userId: 'sub', email: 's@example.com', name: 'Ana', clerkUserId: 'c1', lang: 'es', timezone: null, enabled: null },
        { userId: 'free', email: 'f@example.com', name: null, clerkUserId: null, lang: null, timezone: null, enabled: null },
        { userId: 'late', email: 'l@example.com', name: null, clerkUserId: null, lang: null, timezone: null, enabled: null },
      ]);
    const out = await loadDigestEmailCandidates({ $queryRaw: queryRaw } as any, async () => true, SUNDAY_22_UTC, async (id) => (id === 'empty' ? null : DIGEST));
    expect(out.map((c) => c.userId)).toEqual(['sub', 'free']);
    expect(out[0]).toEqual(expect.objectContaining({ auditAction: digestEmailAuditAction('2026-12-06') }));
    expect(out[0].digest?.subject).toBe('Tu semana en Tickrify');
  });

  it('pelo ciclo de vida: assinante recebe uma vez na semana, no idioma dele, com descadastro', async () => {
    const audits: Array<{ action: string; targetUserId: string }> = [];
    const sent: string[] = [];
    const copy = renderDigestCopy('pt', DIGEST);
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
      loadDigestCandidates: async () => [{
        userId: 'u1', email: 'a@example.com', name: 'Ana', clerkUserId: null, auditAction: digestEmailAuditAction('2026-12-06'),
        digest: { period: '2026-12-06', analyses: 4, subject: copy.title, paragraphs: copy.lines, cta: copy.button, hello: copy.hello },
      }],
      mail: { sendLifecycle: jest.fn(async (_to, email) => { sent.push(email.html); return true; }) },
      isEnabled: (kind) => kind === 'weekly_digest',
      appUrl: 'https://tickrify.com',
      apiBaseUrl: 'https://tickrify.onrender.com',
      now: () => SUNDAY_22_UTC,
      log: () => undefined,
    };
    await runLifecycleSweep(deps);
    await runLifecycleSweep(deps);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('Olá Ana,');
    expect(sent[0]).toContain('4 análises nesta semana.');
    expect(sent[0]).toContain('ritual=weekly_digest&amp;utm_source=email');
    expect(sent[0]).toContain('/api/email/unsubscribe');
    expect(audits).toEqual([expect.objectContaining({ action: 'lifecycle:weekly_digest:2026-12-06', targetUserId: 'u1' })]);
  });

  it('texto do e-mail no assunto do resumo, sem travessao nem emoji', () => {
    const email = renderLifecycleEmail('weekly_digest', {
      appUrl: 'https://tickrify.com', unsubscribeUrl: 'https://x/u', firstName: null,
      digest: { subject: 'Your week on Tickrify', paragraphs: ['1 analysis this week.'], cta: 'Open your dashboard', hello: 'Hi' },
    });
    expect(email.subject).toBe('Your week on Tickrify');
    expect(email.html + email.subject).not.toMatch(/[—–]|\p{Extended_Pictographic}/u);
  });
});
