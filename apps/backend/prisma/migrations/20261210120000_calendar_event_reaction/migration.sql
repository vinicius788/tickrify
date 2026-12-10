-- Reacao do preco aos eventos High (10/12/2026, src/modules/calendar/agenda-reactions.ts).
-- So para a tela da Agenda; a analise nao le. Tambem criadas no boot do job (REACTION_SQL).
-- Fora do schema.prisma, como o CalendarEventArchive.
CREATE TABLE IF NOT EXISTS "tickrify"."CalendarEventReaction" (
    "currency" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "eventAt" TIMESTAMPTZ NOT NULL,
    "symbol" TEXT NOT NULL,
    "basePrice" DOUBLE PRECISION NOT NULL,
    "move5m" DOUBLE PRECISION NOT NULL,
    "move1h" DOUBLE PRECISION NOT NULL,
    "move4h" DOUBLE PRECISION NOT NULL,
    "pct5m" DOUBLE PRECISION NOT NULL,
    "pct1h" DOUBLE PRECISION NOT NULL,
    "pct4h" DOUBLE PRECISION NOT NULL,
    "timeframe" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "measuredAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY ("currency", "title", "eventAt", "symbol")
  );

CREATE INDEX IF NOT EXISTS "CalendarEventReaction_title_idx" ON "tickrify"."CalendarEventReaction"("currency", "title");

CREATE TABLE IF NOT EXISTS "tickrify"."CalendarReactionVolta" (
    "slotAt" TIMESTAMPTZ PRIMARY KEY,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
