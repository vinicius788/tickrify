-- Fluxo de cancelamento do painel e pausa de 1 mes (11/12/2026). Tambem
-- criadas no boot (StripeService) e gravadas por SQL, fora do schema.prisma
-- como as outras colunas de cancelamento.
ALTER TABLE "tickrify"."Subscription" ADD COLUMN IF NOT EXISTS "cancelComment" TEXT;
ALTER TABLE "tickrify"."Subscription" ADD COLUMN IF NOT EXISTS "pausedFrom" TIMESTAMP(3);
ALTER TABLE "tickrify"."Subscription" ADD COLUMN IF NOT EXISTS "pausedUntil" TIMESTAMP(3);
