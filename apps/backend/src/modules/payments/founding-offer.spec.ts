import { ValidationPipe } from '@nestjs/common';
import {
  FOUNDER_OFFER_ENDS,
  ensureFounderCoupon,
  ensureFounderPublicCode,
  findFounderPromotion,
  founderOfferFromPromotion,
} from './founding-offer';
import { CreateCheckoutSessionDto } from './dto/create-checkout-session.dto';

describe('oferta de Natal (codigo CHRISTMAS)', () => {
  const promo = (over: Record<string, unknown> = {}, coupon: Record<string, unknown> = {}) =>
    ({
      id: 'promo_x1',
      code: 'CHRISTMAS',
      active: true,
      max_redemptions: null,
      times_redeemed: 40,
      expires_at: Math.floor(Date.now() / 1000) + 86_400,
      coupon: { id: 'XMAS2026', valid: true, max_redemptions: null, times_redeemed: 40, ...coupon },
      ...over,
    }) as any;

  it('ativa mostra preco e validade, sem limite de vagas', () => {
    const p = promo();
    expect(founderOfferFromPromotion(p)).toEqual({ active: true, priceUsd: 14.99, seatsLeft: null, expiresAt: p.expires_at });
  });

  it('fechada: sem codigo, expirado, desativado, cupom errado (inclusive o FOUNDER15 de outubro) ou invalido', () => {
    expect(founderOfferFromPromotion(null).active).toBe(false);
    expect(founderOfferFromPromotion(promo({ expires_at: Math.floor(Date.now() / 1000) - 5 })).active).toBe(false);
    expect(founderOfferFromPromotion(promo({ active: false })).active).toBe(false);
    expect(founderOfferFromPromotion(promo({}, { id: 'FOUNDER15' })).active).toBe(false);
    expect(founderOfferFromPromotion(promo({}, { id: 'EARLY35' })).active).toBe(false);
    expect(founderOfferFromPromotion(promo({}, { valid: false })).active).toBe(false);
  });

  it('so o codigo CHRISTMAS e procurado na Stripe, e a resposta tem que ser o mesmo codigo', async () => {
    const list = jest.fn().mockResolvedValue({ data: [promo()] });
    const stripe = { promotionCodes: { list } } as any;
    expect(await findFounderPromotion(stripe, 'EARLY35')).toBeNull();
    expect(await findFounderPromotion(stripe, 'FND-ABCD2345')).toBeNull();
    expect(await findFounderPromotion(stripe, 'christmas')).toBeNull();
    expect(list).not.toHaveBeenCalled();
    expect((await findFounderPromotion(stripe, 'CHRISTMAS'))?.id).toBe('promo_x1');
  });

  it('cria o cupom de Natal so quando ele nao existe (404), sem limite e com resgate ate 31/12; outro erro sobe', async () => {
    const create = jest.fn().mockResolvedValue({});
    await ensureFounderCoupon({ coupons: { retrieve: jest.fn().mockResolvedValue({}), create } } as any);
    expect(create).not.toHaveBeenCalled();

    const notFound = Object.assign(new Error('No such coupon'), { statusCode: 404 });
    await ensureFounderCoupon({ coupons: { retrieve: jest.fn().mockRejectedValue(notFound), create } } as any);
    const params = create.mock.calls[0][0];
    expect(params).toMatchObject({ id: 'XMAS2026', percent_off: 48.31, duration: 'forever', redeem_by: Math.floor(FOUNDER_OFFER_ENDS.getTime() / 1000) });
    expect(params.max_redemptions).toBeUndefined();

    await expect(
      ensureFounderCoupon({ coupons: { retrieve: jest.fn().mockRejectedValue(new Error('ECONNRESET')), create } } as any),
    ).rejects.toThrow('ECONNRESET');
  });

  it('codigo CHRISTMAS: cria uma vez, so quem nunca pagou, vence com a oferta; se ja existe, nao cria de novo', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'promo_new', code: 'CHRISTMAS' });
    const empty = { promotionCodes: { list: jest.fn().mockResolvedValue({ data: [] }), create } } as any;
    expect(await ensureFounderPublicCode(empty)).toEqual({ id: 'promo_new', code: 'CHRISTMAS', created: true });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        coupon: 'XMAS2026',
        code: 'CHRISTMAS',
        expires_at: Math.floor(FOUNDER_OFFER_ENDS.getTime() / 1000),
        restrictions: { first_time_transaction: true },
      }),
    );
    expect(create.mock.calls[0][0].max_redemptions).toBeUndefined();

    const create2 = jest.fn();
    const existing = { promotionCodes: { list: jest.fn().mockResolvedValue({ data: [promo()] }), create: create2 } } as any;
    expect(await ensureFounderPublicCode(existing)).toEqual({ id: 'promo_x1', code: 'CHRISTMAS', created: false });
    expect(create2).not.toHaveBeenCalled();
  });

  it('US$ 29 com o desconto do cupom fica em US$ 14,99 depois do arredondamento da Stripe', () => {
    expect(Math.round(2900 * 0.4831)).toBe(1401);
    expect(2900 - Math.round(2900 * 0.4831)).toBe(1499);
  });
});

describe('DTO do checkout aceita so o codigo da oferta', () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true });
  const META = { type: 'body' as const, metatype: CreateCheckoutSessionDto };

  it('offerCode opcional e so CHRISTMAS', async () => {
    await expect(pipe.transform({ billingCycle: 'monthly' }, META)).resolves.toBeDefined();
    await expect(pipe.transform({ billingCycle: 'monthly', offerCode: 'CHRISTMAS' }, META)).resolves.toBeDefined();
    await expect(pipe.transform({ offerCode: 'christmas' }, META)).rejects.toBeDefined();
    await expect(pipe.transform({ offerCode: 'EARLY35' }, META)).rejects.toBeDefined();
    await expect(pipe.transform({ offerCode: 'FND-ABCD2345' }, META)).rejects.toBeDefined();
    await expect(pipe.transform({ offerCode: 'CHRISTMAS; DROP' }, META)).rejects.toBeDefined();
  });

  it('cupom EARLY35 nao existe mais no checkout (23/11/2026)', async () => {
    await expect(pipe.transform({ billingCycle: 'monthly', coupon: 'EARLY35' }, META)).rejects.toBeDefined();
  });
});
