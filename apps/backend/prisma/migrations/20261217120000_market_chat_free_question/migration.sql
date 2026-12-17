-- Market chat gratis (17/12/2026): 3 perguntas por conta, no total, para quem nao assina.
-- Tambem criada no boot (MarketChatService). Fora do schema.prisma. "answeredAt" NULL = pergunta em voo
-- (conta por 2 min; falha do modelo ou da Binance apaga a linha). O texto da pergunta nao e gravado.
CREATE TABLE IF NOT EXISTS "tickrify"."MarketChatFreeQuestion" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "answeredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MarketChatFreeQuestion_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MarketChatFreeQuestion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "tickrify"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "MarketChatFreeQuestion_userId_idx" ON "tickrify"."MarketChatFreeQuestion"("userId");
