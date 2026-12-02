/**
 * Analisar pelo grafico (02/12/2026): creditos de teste so desta porta nova.
 *
 * A porta e so outra forma de COMECAR a analise: a tela desenha as velas reais,
 * tira a foto e manda pelo envio de sempre (source=chart). O motor, a decisao,
 * o tempo e o custo da IA sao os mesmos do print. Aqui so mora a cobranca:
 *
 * - Cada conta tem CHART_PROMO.perUser analises pelo grafico sem custo ate
 *   CHART_PROMO.until. Assinante nao gasta tick; gratis e trial nao gastam cota.
 * - Credito nao destrava ninguem: so vale para quem ja poderia analisar (a cota
 *   e conferida antes, do jeito de sempre). Conta repetida fica com cota zero.
 * - O credito e gravado em `ChartCredit` na MESMA transacao que cria a analise;
 *   a cota gratis e o trial deixam essas analises de fora da contagem.
 * - Regra com data de fim, nao chave: passada a data, a analise pelo grafico
 *   custa igual a uma normal e nada mais muda.
 */
export const CHART_PROMO = {
  perUser: 5,
  /** 31/12/2026 23:59:59 em Brasilia. */
  until: new Date('2027-01-01T02:59:59.000Z'),
} as const;

export const CHART_PROMO_SQL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "tickrify"."ChartCredit" (
    "analysisId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChartCredit_pkey" PRIMARY KEY ("analysisId")
  )`,
  'CREATE INDEX IF NOT EXISTS "ChartCredit_userId_idx" ON "tickrify"."ChartCredit"("userId")',
];

type RawQuery = <T = unknown>(query: string, ...values: unknown[]) => Promise<T>;
type RawTx = { $queryRawUnsafe: RawQuery; $executeRawUnsafe: (query: string, ...values: unknown[]) => Promise<number> };

export function chartPromoActive(now: Date = new Date()): boolean {
  return now.getTime() <= CHART_PROMO.until.getTime();
}

/**
 * Ids das analises pagas com credito de teste. Mesma protecao da TradeCheck
 * (to_regclass): roda dentro da transacao serializavel da cota, e um SELECT em
 * tabela ausente abortaria a transacao inteira. Falhou = [] (conta como antes).
 */
let tableSeen = false;
export async function chartCreditIds(raw: RawQuery | undefined, userId: string): Promise<string[]> {
  if (!raw) return [];
  try {
    if (!tableSeen) {
      const ok = await raw<Array<{ ok: boolean }>>(`SELECT to_regclass('"tickrify"."ChartCredit"') IS NOT NULL AS ok`);
      tableSeen = ok?.[0]?.ok === true;
      if (!tableSeen) return [];
    }
    const rows = await raw<Array<{ analysisId: string }>>('SELECT "analysisId" FROM "tickrify"."ChartCredit" WHERE "userId" = $1', userId);
    return Array.isArray(rows) ? rows.map((r) => String(r.analysisId)) : [];
  } catch {
    return [];
  }
}

/** Testes: volta a conferir se a tabela existe. */
export function __resetChartPromoForTests(): void {
  tableSeen = false;
}

/** Quantos creditos de teste a conta ainda tem (0 depois da data). */
export async function chartCreditsLeft(raw: RawQuery, userId: string, now: Date = new Date()): Promise<number> {
  if (!chartPromoActive(now)) return 0;
  return Math.max(0, CHART_PROMO.perUser - (await chartCreditIds(raw, userId)).length);
}

/**
 * Dentro da transacao que cria a analise: trava a conta, confere se ainda ha
 * credito e a data. true = esta analise sai sem custo (quem chama grava o
 * credito com `saveChartCredit` na mesma transacao, depois de criar a analise).
 */
export async function claimChartCredit(tx: RawTx, userId: string, now: Date = new Date()): Promise<boolean> {
  if (!chartPromoActive(now)) return false;
  // $executeRaw: o lock devolve void, que o $queryRaw do Prisma nao desserializa.
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `chart-credit:${userId}`);
  const rows = await tx.$queryRawUnsafe<Array<{ n: number | bigint }>>(
    'SELECT COUNT(*)::int AS "n" FROM "tickrify"."ChartCredit" WHERE "userId" = $1',
    userId,
  );
  return Number(rows?.[0]?.n ?? 0) < CHART_PROMO.perUser;
}

export async function saveChartCredit(tx: RawTx, userId: string, analysisId: string): Promise<void> {
  await tx.$executeRawUnsafe('INSERT INTO "tickrify"."ChartCredit" ("analysisId", "userId") VALUES ($1, $2)', analysisId, userId);
}
