-- Alvo fixo em 1R (15/12/2026, worker/analysis-tracker.ts): o mesmo fill e o
-- mesmo stop do plano com o alvo a 1 risco do preco executado, pela regua do
-- TP1 (resolveTp1). So medicao: o "outcome" nao muda. r1R = R bruto (+1, -1,
-- 0 no TIMEOUT), antes do spread. Tambem criadas no boot do rastreador
-- (TRACKER_SQL). Fora do schema.prisma, como o AnalysisTrack.
ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "outcome1R" TEXT;
ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "r1R" DOUBLE PRECISION;
