-- Arquivo de noticias e calendario (07/12/2026, src/modules/calendar/market-archive.ts).
-- So grava; a analise nao le. Tambem criadas no boot do job (MARKET_ARCHIVE_SQL).
-- Fora do schema.prisma, como o AnalysisTrack.
CREATE TABLE IF NOT EXISTS "tickrify"."CalendarEventArchive" (
    "currency" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "eventAt" TIMESTAMPTZ NOT NULL,
    "impact" TEXT NOT NULL,
    "forecast" TEXT,
    "previous" TEXT,
    "firstSeenAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "lastSeenAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY ("currency", "title", "eventAt")
);

CREATE INDEX IF NOT EXISTS "CalendarEventArchive_eventAt_idx" ON "tickrify"."CalendarEventArchive"("eventAt");

CREATE TABLE IF NOT EXISTS "tickrify"."MarketBriefing" (
    "hourAt" TIMESTAMPTZ NOT NULL,
    "assetClass" TEXT NOT NULL,
    "risk" TEXT,
    "reason" TEXT,
    "summary" TEXT,
    "headlines" JSONB NOT NULL DEFAULT '[]',
    "model" TEXT,
    "costUsd" DOUBLE PRECISION,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY ("hourAt", "assetClass")
);
