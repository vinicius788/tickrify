-- Creditos de teste do "Analisar pelo grafico" (02/12/2026): analise paga com credito,
-- fora da cota gratis e sem debito de tick. Criada tambem no boot (AiService). Fora do schema.prisma.
CREATE TABLE IF NOT EXISTS "tickrify"."ChartCredit" (
  "analysisId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ChartCredit_pkey" PRIMARY KEY ("analysisId")
);
CREATE INDEX IF NOT EXISTS "ChartCredit_userId_idx" ON "tickrify"."ChartCredit"("userId");
