-- Monitor de noticia da Agenda (15/12/2026, src/modules/calendar/agenda-monitor.ts).
-- So para a tela da Agenda e os avisos; a analise nao le. Tambem criadas no boot do job (MONITOR_SQL).
-- Fora do schema.prisma, como o CalendarEventArchive.
CREATE TABLE IF NOT EXISTS "tickrify"."CalendarEventMonitor" (
    "currency" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "eventAt" TIMESTAMPTZ NOT NULL,
    "symbol" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "openPrice" DOUBLE PRECISION,
    "barHigh" DOUBLE PRECISION,
    "barLow" DOUBLE PRECISION,
    "level" DOUBLE PRECISION,
    "confirmedAt" TIMESTAMPTZ,
    "confirmPrice" DOUBLE PRECISION,
    "price1h" DOUBLE PRECISION,
    "source" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY ("currency", "title", "eventAt", "symbol")
  );

CREATE INDEX IF NOT EXISTS "CalendarEventMonitor_eventAt_idx" ON "tickrify"."CalendarEventMonitor"("eventAt");

CREATE TABLE IF NOT EXISTS "tickrify"."CalendarMonitorAlert" (
    "kind" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sentAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY ("kind", "eventId", "userId")
  );

CREATE TABLE IF NOT EXISTS "tickrify"."CalendarMonitorTick" (
    "slotAt" TIMESTAMPTZ PRIMARY KEY,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

CREATE TABLE IF NOT EXISTS "tickrify"."CalendarMonitorFetch" (
    "source" TEXT NOT NULL,
    "slotAt" TIMESTAMPTZ NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY ("source", "slotAt")
  );
