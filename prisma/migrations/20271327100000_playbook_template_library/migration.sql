-- SHIELD: best-practice playbooks — the library version a playbook was added
-- from, and a slot that lets an environment hold one playbook per template
-- (NULL for playbooks written by hand, which never collide).
ALTER TABLE "security_playbooks" ADD COLUMN IF NOT EXISTS "template_version" INTEGER;
ALTER TABLE "security_playbooks" ADD COLUMN IF NOT EXISTS "template_slot" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "security_playbooks_database_config_id_template_slot_key" ON "security_playbooks"("database_config_id", "template_slot");
