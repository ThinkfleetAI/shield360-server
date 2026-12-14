-- SHIELD: agent authorization — the person an agent's header names is kept
-- apart from the verified one: asserted, recorded, never the requester.
ALTER TABLE "agent_elevation_request" ADD COLUMN "on_behalf_of_asserted_user_id" TEXT;
