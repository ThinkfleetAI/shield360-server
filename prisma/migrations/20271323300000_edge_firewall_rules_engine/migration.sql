-- SHIELD: Edge firewall rules — the Edge screen's network firewall rules move
-- into the rules engine (security_rule_set_versions, threat kind
-- edge_firewall). The move itself runs in the app (lib/security/rules/import.ts)
-- on the environment's first rule set read, change or Edge policy fetch,
-- because each new rule set version carries the app's canonical SHA-256 hash
-- that change control compares; SQL cannot compute it. One transaction writes
-- the new version, empties `rules` here and stamps this column. The groups
-- stay: they are the IP sets the rules refer to. Until it runs, Edge is served
-- the old rules unchanged.
ALTER TABLE "edge_network_firewall_settings" ADD COLUMN "rules_moved_at" TIMESTAMP(3);
