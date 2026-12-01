import { ValidationPipe } from '@nestjs/common';
import { AnalysisReadyDto, PushSubscribeDto, PushUnsubscribeDto } from './dto/push-subscription.dto';

/** Pipe DE VERDADE (igual ao main.ts). O corpo e o `PushSubscription.toJSON()` do navegador. */
const PIPE_CONFIG = { whitelist: true, transform: true, forbidNonWhitelisted: true };
const SUB = { type: 'body' as const, metatype: PushSubscribeDto };
const UNSUB = { type: 'body' as const, metatype: PushUnsubscribeDto };
const KEYS = { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' };

describe('PushSubscribeDto contra o ValidationPipe real', () => {
  const pipe = new ValidationPipe(PIPE_CONFIG);

  it('aceita o corpo que o navegador entrega', async () => {
    const body = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: KEYS };
    await expect(pipe.transform(body, SUB)).resolves.toMatchObject(body);
    await expect(pipe.transform({ endpoint: body.endpoint }, UNSUB)).resolves.toMatchObject({ endpoint: body.endpoint });
  });

  it('recusa sem chaves, chave fora do formato, campo desconhecido e expirationTime solto', async () => {
    await expect(pipe.transform({ endpoint: 'https://fcm.googleapis.com/x' }, SUB)).rejects.toBeDefined();
    await expect(pipe.transform({ endpoint: 'https://fcm.googleapis.com/x', keys: { ...KEYS, auth: 'a b' } }, SUB)).rejects.toBeDefined();
    await expect(pipe.transform({ endpoint: 'https://fcm.googleapis.com/x', keys: KEYS, userId: 'x' }, SUB)).rejects.toBeDefined();
    await expect(pipe.transform({ endpoint: 'https://fcm.googleapis.com/x', keys: { ...KEYS, extra: 1 } }, SUB)).rejects.toBeDefined();
  });
});

describe('AnalysisReadyDto contra o ValidationPipe real', () => {
  const pipe = new ValidationPipe(PIPE_CONFIG);
  const META_READY = { type: 'body' as const, metatype: AnalysisReadyDto };
  it('aceita id de analise e recusa o resto', async () => {
    await expect(pipe.transform({ analysisId: 'cmh1x2y3z0000abcd' }, META_READY)).resolves.toMatchObject({ analysisId: 'cmh1x2y3z0000abcd' });
    await expect(pipe.transform({ analysisId: '../x' }, META_READY)).rejects.toBeDefined();
    await expect(pipe.transform({ analysisId: 'cmh1x2y3z0000abcd', userId: 'u2' }, META_READY)).rejects.toBeDefined();
  });
});
