-- Each self-hosted install's own deployment id, generated once on first start.
-- A licence issued for it verifies on that install only.
ALTER TABLE "platform_state" ADD COLUMN "deployment_id" TEXT;

CREATE UNIQUE INDEX "platform_state_deployment_id_key" ON "platform_state"("deployment_id");
