-- Indique e ganhe (02/12/2026): codigo proprio de todo usuario e as indicacoes.
-- Mesmo SQL do boot (REFERRAL_BOOT_SQL em referral-rewards.ts). Fora do schema.prisma.
CREATE TABLE IF NOT EXISTS "tickrify"."ReferralCode" (
  "userId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReferralCode_pkey" PRIMARY KEY ("userId"),
  CONSTRAINT "ReferralCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "tickrify"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE
  );
CREATE UNIQUE INDEX IF NOT EXISTS "ReferralCode_code_key" ON "tickrify"."ReferralCode"("code");
CREATE TABLE IF NOT EXISTS "tickrify"."UserReferral" (
  "id" TEXT NOT NULL,
  "referrerId" TEXT NOT NULL,
  "referredId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "paidUsdCents" INTEGER NOT NULL DEFAULT 0,
  "firstPaidAt" TIMESTAMP(3),
  "qualifiedInvoiceId" TEXT,
  "qualifiedPaidAt" TIMESTAMP(3),
  "earnedAt" TIMESTAMP(3),
  "rewardAmount" INTEGER,
  "rewardCurrency" TEXT,
  "stripeBalanceTxnId" TEXT,
  "grantedAt" TIMESTAMP(3),
  "cancelledReason" TEXT,
  "checkedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UserReferral_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UserReferral_status_check" CHECK ("status" IN ('PENDING', 'EARNED', 'GRANTING', 'GRANTED', 'CAPPED', 'CANCELLED')),
  CONSTRAINT "UserReferral_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "tickrify"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "UserReferral_referredId_fkey" FOREIGN KEY ("referredId") REFERENCES "tickrify"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE
  );
CREATE UNIQUE INDEX IF NOT EXISTS "UserReferral_referredId_key" ON "tickrify"."UserReferral"("referredId");
CREATE INDEX IF NOT EXISTS "UserReferral_referrerId_status_idx" ON "tickrify"."UserReferral"("referrerId", "status");
CREATE INDEX IF NOT EXISTS "UserReferral_status_idx" ON "tickrify"."UserReferral"("status");
