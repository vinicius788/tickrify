-- Qualidade do WATCH (16/12/2026, worker/analysis-tracker.ts): result.watchQuality.grade
-- ("bom" ou "fraco") copiado para o AnalysisTrack. Os dois tipos seguem rastreados do mesmo
-- jeito. Tambem criada no boot do rastreador (TRACKER_SQL). Fora do schema.prisma, como o AnalysisTrack.
ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "watchGrade" TEXT;
