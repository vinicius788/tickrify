-- Filtro de volatilidade (15/12/2026, worker/analysis-tracker.ts): a marca
-- result.volFilter.wouldDowngrade (regime low no ENTER_NOW ou WATCH, depois
-- da decisao) copiada para o AnalysisTrack. So medicao. Tambem criada no boot
-- do rastreador (TRACKER_SQL). Fora do schema.prisma, como o AnalysisTrack.
-- Linhas anteriores ficam NULL (sem a marca no resultado).
ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "wouldDowngrade" BOOLEAN;
