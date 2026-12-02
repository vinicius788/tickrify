-- Rituais de retorno (02/12/2026, ai/rituals.ts): resumo semanal e niveis do
-- dia, ligados e desligados em Configuracoes (NULL = ligado), e o fuso IANA do
-- navegador. Tambem criadas no boot (AuthController) e lidas/gravadas por SQL.
-- Ficam FORA do schema.prisma de proposito, como o themePreference.
ALTER TABLE "tickrify"."User" ADD COLUMN IF NOT EXISTS "ritualWeeklyDigest" BOOLEAN;
ALTER TABLE "tickrify"."User" ADD COLUMN IF NOT EXISTS "ritualPremarket" BOOLEAN;
ALTER TABLE "tickrify"."User" ADD COLUMN IF NOT EXISTS "timezone" TEXT;
