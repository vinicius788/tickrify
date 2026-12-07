-- Fila do rastreador (07/12/2026, worker/analysis-tracker.ts): espera crescente
-- por analise sem velas, reserva entre as 2 instancias e o teto de tentativas.
-- Tambem criadas no boot do rastreador (TRACKER_SQL). Fora do schema.prisma,
-- como o AnalysisTrack.
ALTER TABLE "tickrify"."AnalysisTrack" ADD COLUMN IF NOT EXISTS "dirStretched" BOOLEAN;

CREATE TABLE IF NOT EXISTS "tickrify"."AnalysisTrackAttempt" (
    "analysisId" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastReason" TEXT,
    "dirStretched" BOOLEAN,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AnalysisTrackAttempt_pkey" PRIMARY KEY ("analysisId"),
    CONSTRAINT "AnalysisTrackAttempt_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "tickrify"."Analysis"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
