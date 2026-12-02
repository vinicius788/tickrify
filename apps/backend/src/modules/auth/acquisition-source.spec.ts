import { ValidationPipe } from '@nestjs/common';
import { AuthController, SetAcquisitionSourceDto, SetPreferencesDto } from './auth.controller';
import { captureServer as captureServerMock } from '../../common/analytics/posthog';

jest.mock('../../common/analytics/posthog', () => ({
  ...jest.requireActual('../../common/analytics/posthog'),
  captureServer: jest.fn(),
}));
const captureServer = captureServerMock as jest.Mock;

/**
 * "Onde voce ouviu falar da gente?" (AcquisitionSurvey). So o pipe DE VERDADE
 * (com `forbidNonWhitelisted`, igual ao main.ts) mostra se o corpo que a tela
 * manda passa: campo sem decorator derruba a requisicao inteira.
 */
const PIPE_CONFIG = { whitelist: true, transform: true, forbidNonWhitelisted: true };
const META = { type: 'body' as const, metatype: SetAcquisitionSourceDto };

describe('SetAcquisitionSourceDto contra o ValidationPipe real', () => {
  const pipe = new ValidationPipe(PIPE_CONFIG);

  it('aceita todas as opcoes da tela, com e sem detalhe', async () => {
    for (const source of ['chatgpt', 'other_ai', 'google', 'social', 'community', 'friend', 'ad', 'other']) {
      await expect(pipe.transform({ source }, META)).resolves.toMatchObject({ source });
    }
    await expect(pipe.transform({ source: 'other', detail: 'a podcast' }, META)).resolves.toMatchObject({ detail: 'a podcast' });
  });

  it('recusa origem fora da lista, campo desconhecido e detalhe longo', async () => {
    await expect(pipe.transform({ source: 'tiktok' }, META)).rejects.toBeDefined();
    await expect(pipe.transform({ source: 'google', userId: 'x' }, META)).rejects.toBeDefined();
    await expect(pipe.transform({ source: 'other', detail: 'x'.repeat(121) }, META)).rejects.toBeDefined();
  });
});

describe('POST /auth/acquisition-source', () => {
  let prisma: any;
  let controller: AuthController;

  beforeEach(() => {
    captureServer.mockClear();
    prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: 'usr_1', clerkUserId: 'clerk_1', acquisitionSource: null }),
        update: jest.fn().mockResolvedValue({ id: 'usr_1' }),
      },
    };
    controller = new AuthController(prisma, {} as any);
  });

  it('grava a primeira resposta nas colunas do User e marca a pessoa no PostHog', async () => {
    await expect(
      controller.setAcquisitionSource({ id: 'usr_1', clerkUserId: 'clerk_1' }, { source: 'chatgpt', detail: '  asked for chart tools ' }),
    ).resolves.toEqual({ ok: true });

    const data = prisma.user.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ acquisitionSource: 'chatgpt', acquisitionDetail: 'asked for chart tools' });
    expect(data.acquisitionAnsweredAt).toBeInstanceOf(Date);
    expect(captureServer).toHaveBeenCalledWith('clerk_1', 'acquisition_source_answered', {
      source: 'chatgpt',
      $set_once: { acquisition_source: 'chatgpt' },
    });
  });

  it('a primeira resposta vale: reenvio nao sobrescreve nem manda evento', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'usr_1', clerkUserId: 'clerk_1', acquisitionSource: 'google' });
    await expect(
      controller.setAcquisitionSource({ id: 'usr_1', clerkUserId: 'clerk_1' }, { source: 'ad' }),
    ).resolves.toEqual({ ok: true, alreadyAnswered: true });
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(captureServer).not.toHaveBeenCalled();
  });
});

describe('PATCH /auth/preferences (tema)', () => {
  const pipe = new ValidationPipe(PIPE_CONFIG);
  const PREFS = { type: 'body' as const, metatype: SetPreferencesDto };

  it('aceita so dark e light', async () => {
    await expect(pipe.transform({ theme: 'light' }, PREFS)).resolves.toMatchObject({ theme: 'light' });
    await expect(pipe.transform({ theme: 'dark' }, PREFS)).resolves.toMatchObject({ theme: 'dark' });
    await expect(pipe.transform({ theme: 'blue' }, PREFS)).rejects.toBeDefined();
    await expect(pipe.transform({ theme: 'light', userId: 'x' }, PREFS)).rejects.toBeDefined();
  });

  it('grava pela conta do token e so emite theme_changed quando muda', async () => {
    captureServer.mockClear();
    const prisma: any = { $executeRawUnsafe: jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0) };
    const controller = new AuthController(prisma, {} as any);

    await controller.setPreferences({ clerkUserId: 'clerk_1' }, { theme: 'light' });
    await controller.setPreferences({ clerkUserId: 'clerk_1' }, { theme: 'light' });

    expect(prisma.$executeRawUnsafe.mock.calls[0].slice(1)).toEqual(['clerk_1', 'light']);
    expect(captureServer).toHaveBeenCalledTimes(1);
    expect(captureServer).toHaveBeenCalledWith('clerk_1', 'theme_changed', { theme: 'light', $set: { theme: 'light' } });
  });
});

describe('account language preferences', () => {
  const pipe = new ValidationPipe(PIPE_CONFIG);
  const meta = { type: 'body' as const, metatype: SetPreferencesDto };

  it('validates the real PATCH body, independently of theme', async () => {
    for (const language of ['en', 'pt', 'es', 'fr', 'de', 'ja']) {
      await expect(pipe.transform({ language }, meta)).resolves.toMatchObject({ language });
      await expect(pipe.transform({ theme: 'light', language }, meta)).resolves.toMatchObject({ theme: 'light', language });
    }
    for (const language of ['EN', 'xx', '', null, 1, {}, ['es']]) {
      await expect(pipe.transform({ language }, meta)).rejects.toBeDefined();
    }
    await expect(pipe.transform({ language: 'es', userId: 'other' }, meta)).rejects.toBeDefined();
    await expect(pipe.transform({ theme: null }, meta)).rejects.toBeDefined();
  });

  it('updates only the authenticated account, stamps languageUpdatedAt and preserves an omitted theme', async () => {
    const at = new Date('2026-12-02T18:00:00.000Z');
    const prisma: any = { $executeRawUnsafe: jest.fn().mockResolvedValue(1), $queryRawUnsafe: jest.fn().mockResolvedValue([{ languageUpdatedAt: at }]) };
    const controller = new AuthController(prisma, {} as any);
    await expect(controller.setPreferences({ clerkUserId: 'owner' }, { language: 'ja' }))
      .resolves.toEqual({ language: 'ja', languageUpdatedAt: '2026-12-02T18:00:00.000Z' });
    expect(prisma.$queryRawUnsafe).toHaveBeenCalledTimes(1);
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    const [sql, ...args] = prisma.$queryRawUnsafe.mock.calls[0];
    expect(args).toEqual(['owner', 'ja']);
    expect(sql).toContain('"languagePreference" = $2');
    expect(sql).toContain('"languageUpdatedAt" = NOW()');
    expect(sql).toContain('RETURNING "languageUpdatedAt"');
    expect(sql).not.toContain('IS DISTINCT FROM');
    expect(sql).not.toContain('themePreference');
  });

  it('a theme-only PATCH never touches the language or its date', async () => {
    const prisma: any = { $executeRawUnsafe: jest.fn().mockResolvedValue(0), $queryRawUnsafe: jest.fn() };
    const controller = new AuthController(prisma, {} as any);
    await expect(controller.setPreferences({ clerkUserId: 'owner' }, { theme: 'light' })).resolves.toEqual({ theme: 'light' });
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
    expect(prisma.$executeRawUnsafe.mock.calls.every(([sql]: [string]) => !sql.includes('language'))).toBe(true);
  });

  it('reads saved language with its date, nullable defaults and invalid old data', async () => {
    const prisma: any = { $queryRawUnsafe: jest.fn() };
    const controller = new AuthController(prisma, {} as any);
    const base = { weeklyDigest: true, premarketLevels: true, timezone: null };
    prisma.$queryRawUnsafe.mockResolvedValue([{ languagePreference: 'es', languageUpdatedAt: new Date('2026-12-01T10:00:00Z'), themePreference: 'light' }]);
    await expect(controller.getPreferences({ clerkUserId: 'owner' })).resolves.toEqual({ ...base, language: 'es', languageUpdatedAt: '2026-12-01T10:00:00.000Z', theme: 'light' });
    expect(prisma.$queryRawUnsafe.mock.calls[0][0]).toContain('"languageUpdatedAt"');
    expect(prisma.$queryRawUnsafe.mock.calls[0].slice(1)).toEqual(['owner']);
    prisma.$queryRawUnsafe.mockResolvedValue([{ languagePreference: 'pt', languageUpdatedAt: null, themePreference: null }]);
    await expect(controller.getPreferences({ clerkUserId: 'old-choice' })).resolves.toEqual({ ...base, language: 'pt', languageUpdatedAt: null, theme: null });
    prisma.$queryRawUnsafe.mockResolvedValue([{ languagePreference: null, themePreference: null }]);
    await expect(controller.getPreferences({ clerkUserId: 'new' })).resolves.toEqual({ ...base, language: null, languageUpdatedAt: null, theme: null });
    prisma.$queryRawUnsafe.mockResolvedValue([{ languagePreference: 'xx', languageUpdatedAt: new Date('2026-12-01T10:00:00Z'), themePreference: 'dark' }]);
    await expect(controller.getPreferences({ clerkUserId: 'legacy' })).resolves.toEqual({ ...base, language: null, languageUpdatedAt: null, theme: 'dark' });
  });
});

describe('rituais em /auth/preferences', () => {
  const pipe = new ValidationPipe(PIPE_CONFIG);
  const meta = { type: 'body' as const, metatype: SetPreferencesDto };

  it('valida o corpo real: booleanos e fuso em texto curto', async () => {
    await expect(pipe.transform({ weeklyDigest: false }, meta)).resolves.toMatchObject({ weeklyDigest: false });
    await expect(pipe.transform({ premarketLevels: true, timezone: 'America/Sao_Paulo' }, meta)).resolves.toMatchObject({ premarketLevels: true });
    for (const body of [{ weeklyDigest: 'no' }, { premarketLevels: null }, { timezone: 'x'.repeat(65) }, { timezone: 3 }]) {
      await expect(pipe.transform(body, meta)).rejects.toBeDefined();
    }
  });

  it('liga e desliga pela conta do token, ritual_toggled so quando muda; fuso invalido e ignorado', async () => {
    captureServer.mockClear();
    const prisma: any = { $executeRawUnsafe: jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0).mockResolvedValue(1) };
    const controller = new AuthController(prisma, {} as any);
    await expect(controller.setPreferences({ clerkUserId: 'owner' }, { weeklyDigest: false })).resolves.toEqual({ weeklyDigest: false });
    await controller.setPreferences({ clerkUserId: 'owner' }, { weeklyDigest: false });
    expect(prisma.$executeRawUnsafe.mock.calls[0]).toEqual([expect.stringContaining('"ritualWeeklyDigest"'), 'owner', false]);
    expect(captureServer).toHaveBeenCalledTimes(1);
    expect(captureServer).toHaveBeenCalledWith('owner', 'ritual_toggled', { ritual: 'weekly_digest', on: false });

    prisma.$executeRawUnsafe.mockClear();
    await expect(controller.setPreferences({ clerkUserId: 'owner' }, { timezone: 'Mars/Base' })).resolves.toEqual({});
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    await expect(controller.setPreferences({ clerkUserId: 'owner' }, { timezone: 'Europe/Lisbon' })).resolves.toEqual({ timezone: 'Europe/Lisbon' });
    expect(prisma.$executeRawUnsafe.mock.calls[0]).toEqual([expect.stringContaining('"timezone"'), 'owner', 'Europe/Lisbon']);
  });

  it('le desligado e fuso salvos; NULL = ligado', async () => {
    const prisma: any = { $queryRawUnsafe: jest.fn().mockResolvedValue([{ ritualWeeklyDigest: false, ritualPremarket: null, timezone: 'Asia/Tokyo' }]) };
    const controller = new AuthController(prisma, {} as any);
    await expect(controller.getPreferences({ clerkUserId: 'owner' })).resolves.toMatchObject({ weeklyDigest: false, premarketLevels: true, timezone: 'Asia/Tokyo' });
  });
});
