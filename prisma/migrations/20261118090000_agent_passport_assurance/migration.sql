-- SHIELD: agent passports — the person a passport was issued for and how
-- strongly Shield360 stood behind them, so the online check can say when the
-- mandate, consent or membership behind it has gone since.

ALTER TABLE "agent_passport" ADD COLUMN "assurance" TEXT;
ALTER TABLE "agent_passport" ADD COLUMN "on_behalf_of_user_id" TEXT;
ALTER TABLE "agent_passport" ADD COLUMN "mandate_id" TEXT;
