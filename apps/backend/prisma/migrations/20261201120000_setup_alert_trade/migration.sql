-- Alerta da operacao aberta (01/12/2026): stop e TP1 de quem marcou que entrou, sem setup.
-- Criado e cancelado junto com o TradeState (syncTradeAlerts). Fora do schema.prisma.
ALTER TABLE "tickrify"."SetupAlert" ADD COLUMN IF NOT EXISTS "tradeAlert" BOOLEAN NOT NULL DEFAULT false;
