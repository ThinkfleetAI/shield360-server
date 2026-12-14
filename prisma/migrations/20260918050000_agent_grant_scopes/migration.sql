-- Folders a document-source grant is limited to. Empty: everything the connection sees.
ALTER TABLE "agent_grant" ADD COLUMN "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[];
