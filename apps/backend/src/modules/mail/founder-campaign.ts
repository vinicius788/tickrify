/**
 * Campanha Founding Member (27/10/2026): oferta unica de US$ 15/mes, preco
 * travado, 30 vagas, so por link pessoal (ver `payments/founding-offer.ts`).
 * Sai como a oferta de Natal de 2026: todo codigo vence em
 * `FOUNDER_OFFER_ENDS` (31/12) e ha dois lembretes so para quem ainda nao
 * assinou (`sendFounderReminders`, etapas `reminder` e `last_call`).
 *
 * Arquivo proprio porque e outra campanha, com a propria marca no AdminAudit
 * (`campaign:founder_2026_10`) e o proprio codigo por pessoa; a de reativacao
 * (`reactivation-campaign.ts`) escolhe quem recebe por cota gratis, e esta
 * recebe a lista pronta de quem o dono decidiu convidar.
 *
 * Regras (as mesmas das outras campanhas):
 * - nunca para assinante, admin, acesso manual nem para quem se descadastrou;
 * - uma vez por pessoa: o AdminAudit e gravado ANTES de enviar;
 * - e-mail recusado pelo provedor perde a marca E o codigo e desativado, para
 *   um proximo disparo tentar de novo so essa pessoa sem deixar codigo solto;
 * - sem `confirm: 'SEND'` e simulacao: conta quem receberia, sem tocar na
 *   Stripe nem no provedor de e-mail;
 * - no maximo 40 por disparo: o Resend gratis e 100 e-mails/dia para o site
 *   inteiro (boas-vindas e recuperacao dividem a mesma cota).
 * - todo link leva `utm_campaign=founder_xmas` e a etapa em `utm_content`: o
 *   PostHog mostra quem clicou, abriu o checkout e pagou.
 */
import type { PrismaClient } from '@prisma/client';
import { FOUNDER_CAMPAIGN, FOUNDER_MONTHLY_USD, FOUNDER_SEATS } from '../payments/founding-offer';
import { UNSUBSCRIBE_AUDIT_ACTION, letter, letterText, unsubscribeUrl } from './lifecycle-email';
import { cleanFirstName } from './welcome-email';

/** Leva de outubro (codigos de 7 dias, ja vencidos). So leitura: a leva de Natal tem marca propria. */
export const FOUNDER_AUDIT_ACTION = `campaign:${FOUNDER_CAMPAIGN}`;
/** Leva de Natal (12/2026): convite e lembretes contam so esta marca; quem recebeu em outubro pode receber de novo. */
export const FOUNDER_XMAS_ACTION = `${FOUNDER_AUDIT_ACTION}:xmas`;
export const FOUNDER_MAX_PER_SEND = 40;
/** Fim da oferta de Natal: validade de TODO codigo e data citada nos e-mails. */
export const FOUNDER_OFFER_ENDS = new Date('2026-12-31T23:59:59Z');
/** Remetente da campanha: a marca no nome, a resposta cai na caixa do fundador. */
export const FOUNDER_MAIL_FROM = 'Tickrify <vinicius@tickrify.com>';
export const FOUNDER_REMINDER_STAGES = ['reminder', 'last_call'] as const;
export type FounderReminderStage = (typeof FOUNDER_REMINDER_STAGES)[number];
/** Lembrete so sai para convite com pelo menos 2 dias. */
const REMINDER_MIN_AGE_MS = 2 * 24 * 60 * 60 * 1000;
const MAX_CONSECUTIVE_FAILURES = 5;
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export type FounderEmail = { kind: string; subject: string; html: string; text: string; unsubscribeUrl: string; from: string };

type LetterBody = {
  preview: string;
  firstName: string | null;
  paragraphs: string[];
  cta: { label: string; url: string };
  afterCta: string[];
  unsubscribeUrl: string;
};

/** Carta simples (sem logo nem botao) + texto puro: a campanha foi para Promocoes no teste de 02/12. */
function founderLetter(kind: string, subject: string, body: LetterBody): FounderEmail {
  return {
    kind,
    from: FOUNDER_MAIL_FROM,
    subject,
    unsubscribeUrl: body.unsubscribeUrl,
    html: letter({ ...body, plain: true }),
    text: letterText(body),
  };
}

export function founderReminderAction(stage: FounderReminderStage): string {
  return `${FOUNDER_XMAS_ACTION}:${stage}`;
}

function offerUrl(appUrl: string, code: string, content: 'invite' | FounderReminderStage): string {
  const app = appUrl.replace(/\/+$/, '');
  const query = new URLSearchParams({
    offer: code,
    utm_source: 'email',
    utm_medium: 'email',
    utm_campaign: 'founder_xmas',
    utm_content: content,
  });
  return `${app}/pricing?${query.toString()}`;
}

function formatDay(date: Date): string {
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
}

export function renderFounderEmail(params: {
  appUrl: string;
  firstName?: string | null;
  unsubscribeUrl: string;
  code: string;
  expiresAt: Date;
}): FounderEmail {
  const until = formatDay(params.expiresAt);
  return founderLetter('campaign_founder', 'Your Christmas price for Tickrify', {
    firstName: cleanFirstName(params.firstName),
    unsubscribeUrl: params.unsubscribeUrl,
    preview: `$${FOUNDER_MONTHLY_USD} a month instead of $29, locked for as long as you keep your plan. Until ${until}.`,
    paragraphs: [
      'You are one of the traders who really used Tickrify, so before the year ends I am making you an offer that is not on the website.',
      `Christmas founding price: $${FOUNDER_MONTHLY_USD} a month instead of $29. Same plan, same 200 analyses a month. The price stays at $${FOUNDER_MONTHLY_USD} for as long as your subscription stays active, even if Tickrify raises its price later.`,
      `There are ${FOUNDER_SEATS} spots in total, first come, first served, and the offer ends on ${until}. Your link is personal and works once. If you cancel later you can come back, but at the regular price.`,
      'Tickrify is a second opinion on your chart, not trading signals, and I cannot promise results. If the way it reads a chart is useful to you, this is the lowest price you will see.',
    ],
    cta: { label: 'Claim my Christmas price', url: offerUrl(params.appUrl, params.code, 'invite') },
    afterCta: ['If something stopped you from subscribing before, reply and tell me what it was. I read every message.'],
  });
}

export function renderFounderReminderEmail(params: {
  stage: FounderReminderStage;
  appUrl: string;
  firstName?: string | null;
  unsubscribeUrl: string;
  code: string;
  expiresAt: Date;
}): FounderEmail {
  const until = formatDay(params.expiresAt);
  const lastCall = params.stage === 'last_call';
  return founderLetter(
    lastCall ? 'campaign_founder_last_call' : 'campaign_founder_reminder',
    lastCall ? `Your Christmas price for Tickrify ends on ${until}` : 'Your Christmas price for Tickrify is still open',
    {
      firstName: cleanFirstName(params.firstName),
      unsubscribeUrl: params.unsubscribeUrl,
      preview: lastCall
        ? `$${FOUNDER_MONTHLY_USD} a month instead of $29. After ${until} the plan goes back to $29.`
        : `$${FOUNDER_MONTHLY_USD} a month instead of $29. Your personal link works until ${until}.`,
      paragraphs: lastCall
        ? [
            `Quick note before the year closes: your Christmas founding price for Tickrify ends on ${until}.`,
            `$${FOUNDER_MONTHLY_USD} a month instead of $29, same plan, same 200 analyses a month, locked for as long as your subscription stays active. After ${until} the link stops working and the plan is back to $29.`,
          ]
        : [
            `A few days ago I sent you the Christmas founding price for Tickrify: $${FOUNDER_MONTHLY_USD} a month instead of $29, locked for as long as you keep your plan.`,
            `Your personal link still works. The ${FOUNDER_SEATS} spots are shared by everyone who got the offer, so when they are gone the offer closes, even before ${until}.`,
          ],
      cta: { label: 'Claim my Christmas price', url: offerUrl(params.appUrl, params.code, params.stage) },
      afterCta: ['If you have a question about the plan, just reply to this email.'],
    },
  );
}

export type FounderDeps = {
  prisma: Pick<PrismaClient, 'user' | 'adminAudit'>;
  mail: { sendLifecycle(to: string, email: FounderEmail): Promise<boolean> };
  stripe: {
    issue(userId: string, expiresAt: number): Promise<{ id: string; code: string }>;
    revoke(promotionCodeId: string): Promise<void>;
    /** Vagas do cupom na Stripe; null = consulta falhou. */
    seats(): Promise<{ used: number; total: number | null; valid: boolean } | null>;
  };
  appUrl: string;
  apiBaseUrl: string;
  now?: () => Date;
  /** Pausa entre envios (o Resend aceita poucas requisicoes por segundo). */
  sleep?: (ms: number) => Promise<void>;
  log(level: 'log' | 'warn', message: string): void;
};

export type FounderResult = {
  dryRun: boolean;
  requested: number;
  /** Simulacao: quantos sairiam. Envio real: igual a `sent`. */
  eligible: number;
  sent: number;
  failed: number;
  skipped: { notFound: number; admin: number; subscriber: number; unsubscribed: number; alreadySent: number };
};

export async function sendFounderCampaign(deps: FounderDeps, emails: string[], dryRun: boolean): Promise<FounderResult> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = deps.now ? deps.now() : new Date();
  const wanted = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, FOUNDER_MAX_PER_SEND);
  const result: FounderResult = {
    dryRun,
    requested: wanted.length,
    eligible: 0,
    sent: 0,
    failed: 0,
    skipped: { notFound: 0, admin: 0, subscriber: 0, unsubscribed: 0, alreadySent: 0 },
  };

  const users = await deps.prisma.user.findMany({
    where: { email: { in: wanted, mode: 'insensitive' } },
    select: { id: true, email: true, name: true, role: true, subscriptions: { select: { status: true, stripeId: true } } },
  });
  const byEmail = new Map(users.map((u) => [String(u.email).toLowerCase(), u]));
  const audits = await deps.prisma.adminAudit.findMany({
    where: { action: { in: [UNSUBSCRIBE_AUDIT_ACTION, FOUNDER_XMAS_ACTION] }, targetUserId: { in: users.map((u) => u.id) } },
    select: { action: true, targetUserId: true },
  });
  const unsubscribed = new Set(audits.filter((a) => a.action === UNSUBSCRIBE_AUDIT_ACTION).map((a) => a.targetUserId));
  const already = new Set(audits.filter((a) => a.action === FOUNDER_XMAS_ACTION).map((a) => a.targetUserId));

  const expiresAtDate = FOUNDER_OFFER_ENDS;
  if (now.getTime() >= expiresAtDate.getTime()) {
    deps.log('warn', '[founder] Oferta encerrada: nada sai.');
    return result;
  }
  let consecutiveFailures = 0;

  for (const address of wanted) {
    const user = byEmail.get(address);
    if (!user || !user.email) { result.skipped.notFound += 1; continue; }
    if (user.role === 'admin') { result.skipped.admin += 1; continue; }
    if (user.subscriptions.some((s) => ['active', 'trialing'].includes(s.status) || s.stripeId.startsWith('manual_'))) {
      result.skipped.subscriber += 1;
      continue;
    }
    if (unsubscribed.has(user.id)) { result.skipped.unsubscribed += 1; continue; }
    if (already.has(user.id)) { result.skipped.alreadySent += 1; continue; }

    result.eligible += 1;
    if (dryRun) continue;

    const url = unsubscribeUrl(deps.apiBaseUrl, user.id);
    if (!url) {
      deps.log('warn', '[founder] Sem segredo de descadastro: nada sai.');
      result.eligible -= 1;
      break;
    }

    let promo: { id: string; code: string };
    try {
      promo = await deps.stripe.issue(user.id, Math.floor(expiresAtDate.getTime() / 1000));
    } catch (error) {
      deps.log('warn', `[founder] Stripe recusou criar o codigo: ${error instanceof Error ? error.message : String(error)}`);
      result.failed += 1;
      consecutiveFailures += 1;
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) break;
      continue;
    }

    const audit = await deps.prisma.adminAudit.create({
      data: {
        action: FOUNDER_XMAS_ACTION,
        targetUserId: user.id,
        targetEmail: user.email,
        details: { promotionCodeId: promo.id, code: promo.code, expiresAt: expiresAtDate.toISOString() },
      },
      select: { id: true },
    });
    const ok = await deps.mail.sendLifecycle(
      user.email,
      renderFounderEmail({
        appUrl: deps.appUrl,
        firstName: user.name ? user.name.trim().split(/\s+/)[0] : null,
        unsubscribeUrl: url,
        code: promo.code,
        expiresAt: expiresAtDate,
      }),
    );
    deps.log('log', `[founder] ${FOUNDER_CAMPAIGN} user=${user.id} sent=${ok ? 1 : 0}`);
    if (ok) {
      result.sent += 1;
      consecutiveFailures = 0;
    } else {
      await deps.prisma.adminAudit.delete({ where: { id: audit.id } }).catch(() => undefined);
      await deps.stripe.revoke(promo.id).catch(() => undefined);
      result.failed += 1;
      consecutiveFailures += 1;
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        deps.log('warn', `[founder] ${MAX_CONSECUTIVE_FAILURES} falhas seguidas do provedor: disparo interrompido.`);
        break;
      }
    }
    await sleep(600);
  }
  deps.log('log', `[founder] ${FOUNDER_CAMPAIGN} fim ${JSON.stringify(result)}`);
  return result;
}

export type FounderReminderResult = {
  dryRun: boolean;
  stage: FounderReminderStage;
  /** Convites ja enviados (base dos lembretes). */
  invited: number;
  eligible: number;
  sent: number;
  failed: number;
  /** Motivo de nada sair: oferta encerrada, vagas esgotadas ou Stripe sem resposta. */
  closed: 'ended' | 'sold_out' | 'stripe_unavailable' | null;
  skipped: { subscriber: number; unsubscribed: number; alreadySent: number; tooRecent: number; noCode: number };
};

/**
 * Lembrete para quem recebeu o convite e nao assinou, com o MESMO codigo
 * pessoal. Uma vez por pessoa e por etapa (marca gravada ANTES de enviar,
 * tirada se o provedor recusar). Nada sai com a oferta encerrada ou as vagas
 * esgotadas, para o e-mail nunca prometer o que o link ja nao entrega.
 */
export async function sendFounderReminders(
  deps: FounderDeps,
  stage: FounderReminderStage,
  dryRun: boolean,
): Promise<FounderReminderResult> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = deps.now ? deps.now() : new Date();
  const action = founderReminderAction(stage);
  const result: FounderReminderResult = {
    dryRun,
    stage,
    invited: 0,
    eligible: 0,
    sent: 0,
    failed: 0,
    closed: null,
    skipped: { subscriber: 0, unsubscribed: 0, alreadySent: 0, tooRecent: 0, noCode: 0 },
  };

  if (now.getTime() >= FOUNDER_OFFER_ENDS.getTime()) {
    result.closed = 'ended';
    return result;
  }
  const seats = await deps.stripe.seats();
  if (!seats) {
    result.closed = 'stripe_unavailable';
    return result;
  }
  if (!seats.valid || (seats.total != null && seats.used >= seats.total)) {
    result.closed = 'sold_out';
    return result;
  }

  const invites = await deps.prisma.adminAudit.findMany({
    where: { action: FOUNDER_XMAS_ACTION },
    select: { targetUserId: true, createdAt: true, details: true },
  });
  result.invited = invites.length;
  const userIds = invites.map((i) => i.targetUserId).filter((id): id is string => Boolean(id));
  const users = await deps.prisma.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, email: true, name: true, role: true, subscriptions: { select: { status: true, stripeId: true } } },
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  const audits = await deps.prisma.adminAudit.findMany({
    where: { action: { in: [UNSUBSCRIBE_AUDIT_ACTION, action] }, targetUserId: { in: userIds } },
    select: { action: true, targetUserId: true },
  });
  const unsubscribed = new Set(audits.filter((a) => a.action === UNSUBSCRIBE_AUDIT_ACTION).map((a) => a.targetUserId));
  const already = new Set(audits.filter((a) => a.action === action).map((a) => a.targetUserId));

  let consecutiveFailures = 0;
  for (const invite of invites) {
    if (result.sent + result.failed >= FOUNDER_MAX_PER_SEND) break;
    const user = invite.targetUserId ? byId.get(invite.targetUserId) : undefined;
    const details = (invite.details ?? {}) as { code?: unknown };
    const code = typeof details.code === 'string' ? details.code : '';
    if (!user || !user.email || user.role === 'admin' || !code) { result.skipped.noCode += 1; continue; }
    if (user.subscriptions.some((s) => ['active', 'trialing'].includes(s.status) || s.stripeId.startsWith('manual_'))) {
      result.skipped.subscriber += 1;
      continue;
    }
    if (unsubscribed.has(user.id)) { result.skipped.unsubscribed += 1; continue; }
    if (already.has(user.id)) { result.skipped.alreadySent += 1; continue; }
    if (now.getTime() - invite.createdAt.getTime() < REMINDER_MIN_AGE_MS) { result.skipped.tooRecent += 1; continue; }

    result.eligible += 1;
    if (dryRun) continue;

    const url = unsubscribeUrl(deps.apiBaseUrl, user.id);
    if (!url) {
      deps.log('warn', '[founder] Sem segredo de descadastro: nada sai.');
      result.eligible -= 1;
      break;
    }
    const audit = await deps.prisma.adminAudit.create({
      data: { action, targetUserId: user.id, targetEmail: user.email, details: { code } },
      select: { id: true },
    });
    const ok = await deps.mail.sendLifecycle(
      user.email,
      renderFounderReminderEmail({
        stage,
        appUrl: deps.appUrl,
        firstName: user.name ? user.name.trim().split(/\s+/)[0] : null,
        unsubscribeUrl: url,
        code,
        expiresAt: FOUNDER_OFFER_ENDS,
      }),
    );
    deps.log('log', `[founder] ${FOUNDER_CAMPAIGN} ${stage} user=${user.id} sent=${ok ? 1 : 0}`);
    if (ok) {
      result.sent += 1;
      consecutiveFailures = 0;
    } else {
      await deps.prisma.adminAudit.delete({ where: { id: audit.id } }).catch(() => undefined);
      result.failed += 1;
      consecutiveFailures += 1;
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        deps.log('warn', `[founder] ${MAX_CONSECUTIVE_FAILURES} falhas seguidas do provedor: lembrete interrompido.`);
        break;
      }
    }
    await sleep(600);
  }
  deps.log('log', `[founder] ${FOUNDER_CAMPAIGN} ${stage} fim ${JSON.stringify(result)}`);
  return result;
}
