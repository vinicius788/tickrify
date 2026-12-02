/**
 * Aviso recorrente por pessoa e periodo (02/12/2026): uma linha por
 * (usuario, tipo, periodo) em `UserNotice`, gravada ANTES de enviar. Duas
 * instancias nunca avisam a mesma pessoa duas vezes no mesmo periodo: so quem
 * inseriu a linha envia. Comecou no recap mensal (`monthly_recap`, periodo
 * "2026-11"); serve a qualquer aviso por periodo (semana, dia de pregao).
 * Tabela por SQL (fora do schema.prisma), criada na primeira volta do worker.
 */
import type { PrismaClient } from '@prisma/client';

type Db = Pick<PrismaClient, '$executeRaw' | '$executeRawUnsafe'>;

export const USER_NOTICE_BOOT_SQL = [
  `CREATE TABLE IF NOT EXISTS "tickrify"."UserNotice" (
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "channels" TEXT[] NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY ("userId", "kind", "period")
  )`,
  `CREATE INDEX IF NOT EXISTS "UserNotice_kind_period_idx" ON "tickrify"."UserNotice"("kind", "period")`,
];

let tableReady = false;
/** So para teste. */
export const resetUserNoticeForTest = () => { tableReady = false; };

export async function ensureUserNoticeTable(db: Db): Promise<void> {
  if (tableReady) return;
  for (const sql of USER_NOTICE_BOOT_SQL) await db.$executeRawUnsafe(sql);
  tableReady = true;
}

/** true = esta chamada reservou o aviso e deve enviar; false = ja avisado (ou outra instancia na frente). */
export async function claimNotice(db: Db, userId: string, kind: string, period: string): Promise<boolean> {
  const inserted = await db.$executeRaw`
    INSERT INTO "tickrify"."UserNotice" ("userId", "kind", "period") VALUES (${userId}, ${kind}, ${period})
    ON CONFLICT ("userId", "kind", "period") DO NOTHING
  `;
  return Number(inserted) === 1;
}

/** Canais que entregaram; lista vazia = reservado sem entrega (nao tenta de novo no periodo). */
export async function recordNoticeChannels(db: Db, userId: string, kind: string, period: string, channels: string[]): Promise<void> {
  await db.$executeRaw`
    UPDATE "tickrify"."UserNotice" SET "channels" = ${channels}::text[]
    WHERE "userId" = ${userId} AND "kind" = ${kind} AND "period" = ${period}
  `;
}
