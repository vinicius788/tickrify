-- Votacao completa (15/12/2026, worker/analysis-tracker.ts): result.engine.vote.agreementFull
-- e result.engine.vote.wouldDowngrade copiados para o AnalysisTrack. So medicao. Tambem
-- criadas no boot do rastreador (TRACKER_SQL). Fora do schema.prisma, como o AnalysisTrack.
-- Nomes com prefixo "vote" para nao colidir com "wouldDowngrade" do filtro de volatilidade.
ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "voteAgreementFull" TEXT;
ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "voteWouldDowngrade" BOOLEAN;
