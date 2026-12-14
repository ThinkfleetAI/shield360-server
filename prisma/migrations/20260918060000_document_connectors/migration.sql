-- Document sources moved from tool resources to connectors (category
-- "documents"). Grants to them are resource_kind 'documents' and name the
-- connector; the old tool-resource rows and their grants go.
DELETE FROM "agent_grant"
WHERE "resource_kind" = 'tool_resource'
  AND "resource_id" IN (SELECT "id" FROM "tool_resource" WHERE "kind" IN ('google_drive', 'microsoft_graph'));
DELETE FROM "tool_resource" WHERE "kind" IN ('google_drive', 'microsoft_graph');

-- Display names of the granted folders, by id. The ids are what is enforced.
ALTER TABLE "agent_grant" ADD COLUMN "scope_labels" JSONB NOT NULL DEFAULT '{}';
