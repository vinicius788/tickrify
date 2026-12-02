-- Data da escolha de idioma da conta (02/12/2026): entre a conta e o aparelho
-- vale a escolha mais recente (lib/i18n/LanguageContext.tsx). NULL = escolha
-- antiga, sem data. Tambem criada no boot (AuthController) e lida/gravada por
-- SQL; fica FORA do schema.prisma, como o languagePreference.
ALTER TABLE "tickrify"."User" ADD COLUMN IF NOT EXISTS "languageUpdatedAt" TIMESTAMP(3);
