/**
 * E-mail do checkout expirado (11/12/2026), disparado pelo webhook
 * `checkout.session.expired`. Leva o link de recuperacao da Stripe
 * (`after_expiration.recovery.url`), que abre uma COPIA da sessao expirada
 * com o mesmo plano, desconto e metadados. O link vale 30 dias.
 *
 * Arquivo proprio pelo mesmo motivo do recovery-email.ts: as regras precisam
 * de teste sem subir o Nest.
 *
 * Regras:
 * - Chave EMAIL_CHECKOUT_RECOVERY (a mesma do checkout abandonado da
 *   varredura). Desligada: so loga `[lifecycle] dry-run kind=checkout_expired`.
 * - So sessao que expirou SOZINHA (24h). Sessao que o proprio servidor
 *   expirou para abrir outra (Trava 3 do checkout) nao e abandono.
 * - No maximo 1 por pessoa a cada 7 dias (AdminAudit `lifecycle:checkout_expired`).
 *   O prefixo `lifecycle:` tambem entra na regra geral dos e-mails de ciclo
 *   de vida: nunca dois em 20h para a mesma pessoa, nos dois sentidos.
 * - Sequencia do abandono: 1h (checkout_recovery, semanal), 24h (este, link da
 *   Stripe). O winback de 3 dias nao sai para quem recebeu este depois do
 *   mesmo checkout (lifecycle-email.ts, winbackCandidates).
 * - Nunca para quem tem assinatura ativa, nunca para quem se descadastrou,
 *   nunca sem link de descadastro.
 * - Marca gravada ANTES de enviar; envio recusado pelo provedor tira a marca.
 * - Best-effort: nunca lanca (o webhook nao pode falhar por e-mail).
 */
import type { PrismaClient } from '@prisma/client';
import {
  CHECKOUT_EXPIRED_AUDIT_ACTION,
  ONE_EMAIL_PER_MS,
  UNSUBSCRIBE_AUDIT_ACTION,
  letter,
  letterText,
  unsubscribeUrl,
} from './lifecycle-email';
import { cleanFirstName } from './welcome-email';

export { CHECKOUT_EXPIRED_AUDIT_ACTION };
export const CHECKOUT_EXPIRED_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
/** Sessao expirada antes disto do `expires_at` foi expirada por alguem, nao pelo tempo. */
const NATURAL_EXPIRY_SLACK_S = 5 * 60;

export type ExpiredCheckoutSession = {
  id: string;
  expires_at: number;
  client_reference_id?: string | null;
  metadata?: Record<string, string> | null;
  after_expiration?: { recovery?: { url?: string | null } | null } | null;
};

export type CheckoutExpiredDeps = {
  prisma: Pick<PrismaClient, 'user' | 'adminAudit' | 'subscription'>;
  mail: { sendLifecycle(to: string, email: { kind: string; subject: string; html: string; text?: string; unsubscribeUrl: string }): Promise<boolean> } | null;
  isEnabled(): boolean;
  apiBaseUrl: string;
  now?: () => Date;
  log(level: 'log' | 'warn', message: string): void;
};

export type CheckoutExpiredResult =
  | { sent: true; userId: string; billingCycle: string | null }
  | { sent: false; reason: string };

export function renderCheckoutExpiredEmail(params: {
  firstName: string | null;
  recoveryUrl: string;
  unsubscribeUrl: string;
}) {
  const firstName = cleanFirstName(params.firstName);
  const paragraphs = [
    'You started a Tickrify subscription but the checkout timed out before it was finished.',
    'I saved it for you. The link below opens the same plan, ready to pay with card, Apple Pay, Google Pay or Link. It works for 30 days.',
  ];
  const cta = { label: 'Finish my checkout', url: params.recoveryUrl };
  const afterCta = ['If the payment was the problem, reply and tell me what happened. I read every message.'];
  return {
    kind: 'checkout_expired',
    subject: 'Your Tickrify checkout is saved',
    unsubscribeUrl: params.unsubscribeUrl,
    html: letter({
      preview: 'Pick up where you left off. The link works for 30 days.',
      firstName,
      paragraphs,
      cta,
      afterCta,
      unsubscribeUrl: params.unsubscribeUrl,
    }),
    text: letterText({ firstName, paragraphs, cta, afterCta, unsubscribeUrl: params.unsubscribeUrl }),
  };
}

export async function sendCheckoutExpiredEmail(
  deps: CheckoutExpiredDeps,
  session: ExpiredCheckoutSession,
  eventCreated: number,
): Promise<CheckoutExpiredResult> {
  const skip = (reason: string): CheckoutExpiredResult => {
    deps.log('log', `[lifecycle] kind=checkout_expired session=${session.id} skipped=${reason}`);
    return { sent: false, reason };
  };
  try {
    const userId = session.metadata?.userId || session.client_reference_id || null;
    if (!userId) return skip('no_user');
    const recoveryUrl = session.after_expiration?.recovery?.url ?? null;
    if (!recoveryUrl || !/^https:\/\/\S+$/.test(recoveryUrl)) return skip('no_recovery_url');
    if (eventCreated < session.expires_at - NATURAL_EXPIRY_SLACK_S) return skip('expired_by_server');

    const now = deps.now ? deps.now() : new Date();
    const paying = await deps.prisma.subscription.findFirst({
      where: { userId, status: { in: ['active', 'trialing'] } },
      select: { id: true },
    });
    if (paying) return skip('subscribed');

    const unsubscribed = await deps.prisma.adminAudit.findFirst({
      where: { action: UNSUBSCRIBE_AUDIT_ACTION, targetUserId: userId },
      select: { id: true },
    });
    if (unsubscribed) return skip('unsubscribed');

    const sentThisWeek = await deps.prisma.adminAudit.findFirst({
      where: {
        action: CHECKOUT_EXPIRED_AUDIT_ACTION,
        targetUserId: userId,
        createdAt: { gt: new Date(now.getTime() - CHECKOUT_EXPIRED_EVERY_MS) },
      },
      select: { id: true },
    });
    if (sentThisWeek) return skip('sent_last_7_days');

    const recentLifecycle = await deps.prisma.adminAudit.findFirst({
      where: {
        action: { startsWith: 'lifecycle:' },
        targetUserId: userId,
        createdAt: { gt: new Date(now.getTime() - ONE_EMAIL_PER_MS) },
      },
      select: { id: true },
    });
    if (recentLifecycle) return skip('lifecycle_last_20h');

    const user = await deps.prisma.user.findUnique({ where: { id: userId }, select: { email: true, name: true } });
    if (!user?.email) return skip('no_email');

    const unsubUrl = unsubscribeUrl(deps.apiBaseUrl, userId);
    if (!unsubUrl) {
      deps.log('warn', '[lifecycle] Sem segredo de descadastro (EMAIL_UNSUBSCRIBE_SECRET/CLERK_SECRET_KEY): checkout_expired nao sai.');
      return skip('no_unsubscribe_secret');
    }

    const billingCycle = session.metadata?.billingCycle || null;
    if (!deps.isEnabled() || !deps.mail) {
      deps.log('log', `[lifecycle] dry-run kind=checkout_expired user=${userId}`);
      return { sent: false, reason: 'dry_run' };
    }

    const audit = await deps.prisma.adminAudit.create({
      select: { id: true },
      data: {
        action: CHECKOUT_EXPIRED_AUDIT_ACTION,
        targetUserId: userId,
        targetEmail: user.email,
        details: { sessionId: session.id, billingCycle },
      },
    });
    const email = renderCheckoutExpiredEmail({
      firstName: user.name ? user.name.trim().split(/\s+/)[0] : null,
      recoveryUrl,
      unsubscribeUrl: unsubUrl,
    });
    const ok = await deps.mail.sendLifecycle(user.email, email);
    if (!ok) {
      await deps.prisma.adminAudit.delete({ where: { id: audit.id } }).catch(() => undefined);
    }
    deps.log('log', `[lifecycle] kind=checkout_expired user=${userId} sent=${ok ? 1 : 0}`);
    return ok ? { sent: true, userId, billingCycle } : { sent: false, reason: 'provider_refused' };
  } catch (err) {
    deps.log('warn', `[lifecycle] Falha best-effort em checkout_expired: ${(err as Error)?.message ?? err}`);
    return { sent: false, reason: 'error' };
  }
}
