import Stripe from 'stripe';

/**
 * Founding Member: US$ 14,99/mes no MENSAL. Desde 02/12/2026 e a oferta de Natal:
 * cupom `XMAS2026` sem limite de usos, que deixa de aceitar resgate em
 * `FOUNDER_OFFER_ENDS` (31/12), e UM codigo publico, `CHRISTMAS`, usado no
 * e-mail e no story (`?offer=CHRISTMAS`), so para quem nunca pagou. O cupom de
 * outubro (`FOUNDER15`, 30 vagas, codigos pessoais `FND-`, 0 usadas) ficou
 * para tras.
 *
 * Como funciona: UM cupom `forever` (percent_off) e o codigo nele.
 * O preco fica travado porque a assinatura continua no MESMO price de US$ 29 e
 * o desconto e percentual dele: preco de lista novo = price novo (a Stripe nao
 * edita valor de price), e quem ja assina nao muda de price sozinho.
 * Por isso: NUNCA migrar estas assinaturas para um price novo e nunca editar o
 * cupom, senao a promessa do e-mail deixa de ser verdade.
 *
 * Cada vaga e real: o contador mostrado vem de `times_redeemed` do cupom.
 */
export const FOUNDER_COUPON_ID = 'XMAS2026';
export const FOUNDER_MONTHLY_USD = 14.99;
export const FOUNDER_CAMPAIGN = 'founder_2026_10';
/** Fim da oferta de Natal: resgate do cupom, validade de todo codigo e data citada nos e-mails e no story. */
export const FOUNDER_OFFER_ENDS = new Date('2026-12-31T23:59:59Z');
/** O codigo da oferta: e-mail e story (o checkout mostra o nome do cupom). */
export const FOUNDER_PUBLIC_CODE = 'CHRISTMAS';
export const FOUNDER_CODE_PATTERN = /^CHRISTMAS$/;
// Desconto de 2900 x 0,4831 = 1400,99 centavos; a Stripe arredonda ao centavo (1401): US$ 14,99.
const FOUNDER_PERCENT_OFF = 48.31;

export type FounderOffer = {
  active: boolean;
  priceUsd: number;
  seatsLeft: number | null;
  /** Segundos desde 1970 (formato da Stripe). */
  expiresAt: number | null;
};

export const FOUNDER_CLOSED: FounderOffer = {
  active: false,
  priceUsd: FOUNDER_MONTHLY_USD,
  seatsLeft: null,
  expiresAt: null,
};

/** Estado de UM codigo, como a Stripe o ve. Codigo inexistente, usado, expirado ou cupom esgotado: fechada. */
export function founderOfferFromPromotion(promo: Stripe.PromotionCode | null, now = Date.now()): FounderOffer {
  if (!promo) return FOUNDER_CLOSED;
  const coupon = promo.coupon;
  const seatsLeft =
    coupon.max_redemptions != null ? Math.max(coupon.max_redemptions - coupon.times_redeemed, 0) : null;
  const expired = promo.expires_at != null && promo.expires_at * 1000 <= now;
  const used = promo.max_redemptions != null && promo.times_redeemed >= promo.max_redemptions;
  const active =
    promo.active && coupon.id === FOUNDER_COUPON_ID && coupon.valid && !expired && !used && seatsLeft !== 0;
  return active
    ? { active: true, priceUsd: FOUNDER_MONTHLY_USD, seatsLeft, expiresAt: promo.expires_at }
    : FOUNDER_CLOSED;
}

/** Procura o codigo na Stripe. null = nao existe; erro de API sobe (quem chama decide). */
export async function findFounderPromotion(
  stripe: Pick<Stripe, 'promotionCodes'>,
  code: string,
): Promise<Stripe.PromotionCode | null> {
  if (!FOUNDER_CODE_PATTERN.test(code)) return null;
  const found = await stripe.promotionCodes.list({ code, limit: 1 });
  const promo = found.data[0];
  return promo && promo.code.toUpperCase() === code ? promo : null;
}

/** Cria o cupom de Natal se ainda nao existir (sem limite de usos; resgate ate o fim da oferta). */
export async function ensureFounderCoupon(stripe: Pick<Stripe, 'coupons'>): Promise<void> {
  try {
    await stripe.coupons.retrieve(FOUNDER_COUPON_ID);
    return;
  } catch (error) {
    if ((error as { statusCode?: number })?.statusCode !== 404) throw error;
  }
  await stripe.coupons.create({
    id: FOUNDER_COUPON_ID,
    name: 'Christmas founding price',
    percent_off: FOUNDER_PERCENT_OFF,
    duration: 'forever',
    redeem_by: Math.floor(FOUNDER_OFFER_ENDS.getTime() / 1000),
    metadata: { campaign: FOUNDER_CAMPAIGN },
  });
}

/** Cria o codigo `CHRISTMAS` se ainda nao existir: sem limite de usos, so quem nunca pagou, vence com a oferta. */
export async function ensureFounderPublicCode(
  stripe: Pick<Stripe, 'promotionCodes'>,
): Promise<{ id: string; code: string; created: boolean }> {
  const existing = await findFounderPromotion(stripe, FOUNDER_PUBLIC_CODE);
  if (existing) return { id: existing.id, code: existing.code, created: false };
  const promo = await stripe.promotionCodes.create({
    coupon: FOUNDER_COUPON_ID,
    code: FOUNDER_PUBLIC_CODE,
    expires_at: Math.floor(FOUNDER_OFFER_ENDS.getTime() / 1000),
    restrictions: { first_time_transaction: true },
    metadata: { campaign: FOUNDER_CAMPAIGN },
  });
  return { id: promo.id, code: promo.code, created: true };
}

/** Usos do cupom de Natal (conferencia do /admin e trava dos lembretes). null = cupom ainda nao criado. */
export async function founderCouponUsage(
  stripe: Pick<Stripe, 'coupons'>,
): Promise<{ used: number; total: number | null; valid: boolean } | null> {
  try {
    const coupon = await stripe.coupons.retrieve(FOUNDER_COUPON_ID);
    return { used: coupon.times_redeemed, total: coupon.max_redemptions, valid: coupon.valid };
  } catch (error) {
    if ((error as { statusCode?: number })?.statusCode === 404) return null;
    throw error;
  }
}

/** Cupom e codigo `CHRISTMAS` garantidos num cliente Stripe qualquer (servico ou worker). */
export async function ensureFounderOffer(stripe: Pick<Stripe, 'coupons' | 'promotionCodes'>) {
  await ensureFounderCoupon(stripe);
  return ensureFounderPublicCode(stripe);
}
