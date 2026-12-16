-- Monitor de noticia da Agenda (16/12/2026, src/modules/calendar/agenda-monitor.ts):
-- lado da 1a vela de 5 min forte (buy/sell), mantido depois do expired.
-- A tabela ja existe em producao: so a coluna nova. Tambem roda no boot do job (MONITOR_SQL).
ALTER TABLE "tickrify"."CalendarEventMonitor" ADD COLUMN IF NOT EXISTS "leaning" TEXT;
