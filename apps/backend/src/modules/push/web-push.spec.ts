import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'crypto';
import { makeRawSqlPrisma as makePrisma } from '../../__tests__/raw-sql-mock';
import {
  encryptPushPayload,
  isAllowedPushEndpoint,
  isValidSubscriptionKeys,
  readySymbol,
  renderAnalysisReadyPush,
  renderSetupAlertPush,
  resetPushSchemaForTest,
  runAnalysisReadySweep,
  runSetupAlertPushSweep,
  vapidAuthorization,
  vapidConfig,
  PUSH_RULES,
} from './web-push';

/** Decifra pelo lado do navegador (RFC 8291), para conferir o que o servidor cifra. */
function browserDecrypt(body: Buffer, ua: ReturnType<typeof createECDH>, auth: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const idLen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idLen);
  const shared = ua.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, auth, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const data = body.subarray(21 + idLen);
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]);
  expect(plain[plain.length - 1]).toBe(2);
  return plain.subarray(0, plain.length - 1);
}

function browserKeys() {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = randomBytes(16);
  return { ua, auth, p256dh: ua.getPublicKey().toString('base64url'), authB64: auth.toString('base64url') };
}

function vapidEnv() {
  const k = createECDH('prime256v1');
  k.generateKeys();
  // getPrivateKey() corta zeros a esquerda: ~0,5% das chaves saem com 31 bytes, o
  // vapidConfig recusa e o teste do sweep falhava ao acaso com { due: 0, sent: 0 }.
  const priv = k.getPrivateKey();
  const d = Buffer.concat([Buffer.alloc(32 - priv.length), priv]);
  return { VAPID_PUBLIC_KEY: k.getPublicKey().toString('base64url'), VAPID_PRIVATE_KEY: d.toString('base64url') } as NodeJS.ProcessEnv;
}

describe('Web Push: criptografia e VAPID', () => {
  it('o navegador decifra exatamente o que o servidor mandou', () => {
    const { ua, auth, p256dh, authB64 } = browserKeys();
    const msg = Buffer.from(JSON.stringify({ title: 'BTCUSDT 5m reached 74,530', body: 'x', url: 'https://tickrify.com', tag: 't' }));
    const body = encryptPushPayload(msg, p256dh, authB64);
    expect(body.readUInt32BE(16)).toBe(4096);
    expect(browserDecrypt(body, ua, auth).equals(msg)).toBe(true);
  });

  it('chaves VAPID: par certo vira config; par trocado, tamanho errado ou ausente vira null', () => {
    const env = vapidEnv();
    expect(vapidConfig(env)?.subject).toBe('mailto:support@tickrify.com');
    expect(vapidConfig({ ...env, VAPID_PRIVATE_KEY: randomBytes(32).toString('base64url') })).toBeNull();
    expect(vapidConfig({ ...env, VAPID_PUBLIC_KEY: 'abc' })).toBeNull();
    expect(vapidConfig({})).toBeNull();
  });

  it('o JWT aponta para a origem do servico e vence em 12h', () => {
    const cfg = vapidConfig(vapidEnv())!;
    const header = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', cfg, Date.UTC(2026, 10, 30));
    const claims = JSON.parse(Buffer.from(header.split('t=')[1].split('.')[1], 'base64url').toString());
    expect(claims).toEqual({ aud: 'https://fcm.googleapis.com', exp: Date.UTC(2026, 10, 30) / 1000 + 43200, sub: 'mailto:support@tickrify.com' });
    expect(header).toMatch(new RegExp(`, k=${cfg.publicKey}$`));
  });

  it('so aceita servicos de push conhecidos, por https', () => {
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://web.push.apple.com/QGx')).toBe(true);
    expect(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true);
    expect(isAllowedPushEndpoint('https://wns2-bl2p.notify.windows.com/w/?token=x')).toBe(true);
    expect(isAllowedPushEndpoint('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(isAllowedPushEndpoint('https://evil.com/fcm.googleapis.com')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://169.254.169.254/latest')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com:8443/x')).toBe(false);
    expect(isAllowedPushEndpoint(`https://fcm.googleapis.com/${'a'.repeat(PUSH_RULES.maxEndpointLength)}`)).toBe(false);
  });

  it('confere o formato das chaves do navegador', () => {
    const { p256dh, authB64 } = browserKeys();
    expect(isValidSubscriptionKeys(p256dh, authB64)).toBe(true);
    expect(isValidSubscriptionKeys(p256dh.slice(4), authB64)).toBe(false);
    expect(isValidSubscriptionKeys(p256dh, 'abc')).toBe(false);
    expect(isValidSubscriptionKeys(undefined, authB64)).toBe(false);
  });
});

const NOW = new Date('2026-11-30T14:45:00Z');
const pending = (extra: Record<string, unknown> = {}) => ({
  alertId: 'alert-1',
  setupId: 'setup-1',
  userId: 'u1',
  symbol: 'BTCUSDT',
  priceSymbol: 'BTCUSDT',
  timeframe: '5m',
  level: 74530,
  label: 'entry',
  triggeredAt: new Date('2026-11-30T14:44:00Z'),
  clerkUserId: 'clerk_1',
  analysisResult: { analysis: { symbol: 'BTCUSDT', entry: 74530, stopLoss: 74380, takeProfit1: 74880 } },
  analysisRecommendation: 'BUY',
  ...extra,
});

function makeDeps(opts: { rows?: unknown[]; personRecent?: number; claimed?: number; statuses?: number[]; vapid?: boolean } = {}) {
  const device = browserKeys();
  const devices = (opts.statuses ?? [201]).map((_, i) => ({ id: `s${i}`, endpoint: `https://fcm.googleapis.com/fcm/send/d${i}`, p256dh: device.p256dh, auth: device.authB64 }));
  const { prisma, calls } = makePrisma([
    ['WHERE a."status" = \'triggered\'', () => opts.rows ?? [pending()]],
    ['AS "personRecent"', () => [{ personRecent: opts.personRecent ?? 0 }]],
    ['INSERT INTO "tickrify"."PushAlertSend"', () => opts.claimed ?? 1],
    ['FROM "tickrify"."UserPushSubscription"\n    WHERE "userId"', () => devices],
  ]);
  let call = 0;
  const statuses = opts.statuses ?? [201];
  const fetchImpl = jest.fn(async () => ({ status: statuses[call++] ?? 500 }));
  const capture = jest.fn();
  const log = jest.fn();
  return {
    calls, fetchImpl, capture, device,
    deps: { prisma, vapid: opts.vapid === false ? null : vapidConfig(vapidEnv()), appUrl: 'https://tickrify.com', now: () => NOW, capture, fetchImpl, log },
  };
}
const executed = (calls: Array<{ kind: string; text: string }>, needle: string) => calls.filter((c) => c.kind === 'execute' && c.text.includes(needle));

describe('alerta de nivel no celular', () => {
  beforeEach(() => resetPushSchemaForTest());

  it('texto curto, sem travessao, diz que nao e sinal e leva ao fluxo de atualizar com utm push', () => {
    const m = renderSetupAlertPush('https://tickrify.com/', {
      ...pending(), level: 74530, plan: { direction: 'long', invalidation: 74410, target: 74880, conditional: null },
    } as any);
    expect(m.title).toBe('BTCUSDT 5m reached 74,530');
    expect(m.body).toContain('This is not a signal to enter.');
    expect(`${m.title}${m.body}`).not.toMatch(/[—–]/);
    expect(m.url).toBe('https://tickrify.com/dashboard/new?setup=setup-1&alert=alert-1&utm_source=push&utm_campaign=setup_alert');
    expect(m.tag).toBe('alert-alert-1');
  });

  it('WATCH fraco: corpo de aviso de preco com o motivo; bom fica como antes', () => {
    const weak = renderSetupAlertPush('https://tickrify.com', {
      ...pending(), label: 'entry', level: 74530, plan: { direction: null, invalidation: 74410, target: null, conditional: null, weak: ['vol_regime_high'] },
    } as any);
    expect(weak.title).toBe('BTCUSDT 5m reached 74,530');
    expect(weak.body).toBe('Price level from your analysis. Weak setup by track record: volatility outside normal. Price alert only, not an entry alert.');
    const good = renderSetupAlertPush('https://tickrify.com', {
      ...pending(), label: 'entry', level: 74530, plan: { direction: 'long', invalidation: 74410, target: null, conditional: null },
    } as any);
    expect(good.body).toBe('Possible buy level from your analysis. Re-check the chart before you act. This is not a signal to enter.');
  });

  it('alerta da operacao aberta: titulo e corpo da operacao, link para o painel dela', () => {
    const m = renderSetupAlertPush('https://tickrify.com', {
      ...pending(), setupId: null, level: 74300, label: 'stop', plan: { direction: null, invalidation: null, target: null, conditional: null },
      trade: { analysisId: 'analysis00009', direction: 'long', entryPrice: 74530 },
    } as any);
    expect(m.title).toBe('BTCUSDT 5m reached the stop of your trade');
    expect(m.body).toBe('Your buy from 74,530 reached the stop at 74,300. If you are out, mark the trade as closed so your journal stays right.');
    expect(`${m.title}${m.body}`).not.toMatch(/[—–]/);
    expect(m.url).toBe('https://tickrify.com/dashboard/analysis/analysis00009?alert=alert-1&utm_source=push&utm_campaign=trade_alert');
  });

  it('sem chaves VAPID nao toca no banco', async () => {
    const { deps, calls, fetchImpl } = makeDeps({ vapid: false });
    await expect(runSetupAlertPushSweep(deps)).resolves.toEqual({ due: 0, sent: 0 });
    expect(calls).toHaveLength(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('entregou: cifra o corpo, marca o alerta (o e-mail nao sai) e registra o evento', async () => {
    const { deps, calls, fetchImpl, capture, device } = makeDeps();
    await expect(runSetupAlertPushSweep(deps)).resolves.toEqual({ due: 1, sent: 1 });
    const [url, init] = (fetchImpl.mock.calls[0] as unknown) as [string, { headers: Record<string, string>; body: Buffer }];
    expect(url).toBe('https://fcm.googleapis.com/fcm/send/d0');
    expect(init.headers).toMatchObject({ 'Content-Encoding': 'aes128gcm', TTL: '3600', Urgency: 'high' });
    const payload = JSON.parse(browserDecrypt(init.body, device.ua, device.auth).toString());
    expect(payload.title).toBe('BTCUSDT 5m reached 74,530');
    expect(executed(calls, 'SET "emailedAt"')).toHaveLength(1);
    expect(capture).toHaveBeenCalledWith('clerk_1', 'setup_alert_push_sent', expect.objectContaining({ alertId: 'alert-1', devices: 1 }), expect.anything());
  });

  it('aparelho morto (410) e apagado; nada entregue devolve a reserva e o e-mail segue', async () => {
    const { deps, calls } = makeDeps({ statuses: [410] });
    await expect(runSetupAlertPushSweep(deps)).resolves.toEqual({ due: 1, sent: 0 });
    expect(executed(calls, 'DELETE FROM "tickrify"."UserPushSubscription"')).toHaveLength(1);
    expect(executed(calls, 'DELETE FROM "tickrify"."PushAlertSend"')).toHaveLength(1);
    expect(executed(calls, 'SET "emailedAt"')).toHaveLength(0);
  });

  it('um de dois aparelhos chegou: conta como entregue e mantem o que falhou por erro temporario', async () => {
    const { deps, calls } = makeDeps({ statuses: [500, 201] });
    await expect(runSetupAlertPushSweep(deps)).resolves.toEqual({ due: 1, sent: 1 });
    expect(executed(calls, 'DELETE FROM "tickrify"."UserPushSubscription"')).toHaveLength(0);
  });

  it('teto por pessoa e reserva de outra instancia nao enviam', async () => {
    const capped = makeDeps({ personRecent: PUSH_RULES.perPersonPer24h });
    await expect(runSetupAlertPushSweep(capped.deps)).resolves.toEqual({ due: 0, sent: 0 });
    resetPushSchemaForTest();
    const taken = makeDeps({ claimed: 0 });
    await expect(runSetupAlertPushSweep(taken.deps)).resolves.toEqual({ due: 1, sent: 0 });
    expect(taken.fetchImpl).not.toHaveBeenCalled();
  });
});

describe('aviso de analise pronta', () => {
  it('titulo com o simbolo quando ele parece simbolo; link abre a analise com utm push', () => {
    expect(readySymbol(' xauusd ')).toBe('XAUUSD');
    expect(readySymbol('BINANCE:BTCUSDT')).toBe('BINANCE:BTCUSDT');
    expect(readySymbol('<script>')).toBeNull();
    expect(readySymbol('a'.repeat(40))).toBeNull();
    const m = renderAnalysisReadyPush('https://tickrify.com/', 'an_123', 'XAUUSD');
    expect(m.title).toBe('Your XAUUSD analysis is ready');
    expect(m.url).toBe('https://tickrify.com/dashboard/analysis/an_123?utm_source=push&utm_campaign=analysis_ready');
    expect(renderAnalysisReadyPush('https://tickrify.com', 'an_1', null).title).toBe('Your analysis is ready');
  });

  it('so a analise concluida ganha aviso; a que falhou fica marcada calada', async () => {
    const device = browserKeys();
    const { prisma } = makePrisma([
      ['UPDATE "tickrify"."AnalysisReadyPush"', () => [
        { analysisId: 'an_ok', userId: 'u1', status: 'completed', symbol: 'btcusdt', clerkUserId: 'clerk_1' },
        { analysisId: 'an_fail', userId: 'u1', status: 'failed', symbol: null, clerkUserId: 'clerk_1' },
      ]],
      ['FROM "tickrify"."UserPushSubscription"\n    WHERE "userId"', () => [{ id: 's0', endpoint: 'https://fcm.googleapis.com/fcm/send/d0', p256dh: device.p256dh, auth: device.authB64 }]],
    ]);
    const fetchImpl = jest.fn(async () => ({ status: 201 }));
    const capture = jest.fn();
    await expect(runAnalysisReadySweep({ prisma, vapid: vapidConfig(vapidEnv())!, appUrl: 'https://tickrify.com', fetchImpl, capture, log: jest.fn() })).resolves.toEqual({ sent: 1 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const body = ((fetchImpl.mock.calls[0] as unknown) as [string, { body: Buffer }])[1].body;
    expect(JSON.parse(browserDecrypt(body, device.ua, device.auth).toString()).title).toBe('Your BTCUSDT analysis is ready');
    expect(capture).toHaveBeenCalledWith('clerk_1', 'analysis_ready_push_sent', expect.objectContaining({ analysisId: 'an_ok' }), expect.anything());
  });
});
