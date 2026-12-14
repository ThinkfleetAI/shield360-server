-- No stored characters of any credential.
--
-- Keys Shield360 issues (API keys, collector install keys, hosted proxy keys,
-- agent tokens) used to keep their first, and for API keys last, characters
-- for telling keys apart. They are now shown by their public type marker and
-- record id, so what was kept is replaced by the type marker (or removed).
-- Alert channels kept the last characters of a routing key or webhook path;
-- they keep a mask, or the webhook's host, instead. Budgets scoped to a
-- vendor API key kept the vendor's redacted hint in their label; the label
-- falls back to the key's id.

UPDATE "APIKeys" SET "api_key_preview" = NULL WHERE "api_key_preview" IS NOT NULL;

UPDATE "collector_install_key" SET "key_prefix" = 's360i_' WHERE "key_prefix" <> 's360i_';

UPDATE "proxy_key" SET "prefix" = 's360p_' WHERE "prefix" <> 's360p_';

UPDATE "agent_identity" SET "token_prefix" = 's360a_' WHERE "token_prefix" <> 's360a_';

UPDATE "alert_channels"
SET "secret_hint" = CASE
    WHEN "type" = 'pagerduty' THEN '••••'
    WHEN position('/' IN "secret_hint") > 0 THEN split_part("secret_hint", '/', 1) || '/…'
    ELSE '••••'
END
WHERE "secret_hint" IS NOT NULL;

UPDATE "budgets" SET "scope_label" = NULL WHERE "scope_type" = 'api_key' AND "scope_label" IS NOT NULL;
