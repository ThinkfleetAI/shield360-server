import { allows } from "@/lib/rbac/permissions";

// SHIELD: agent containment — who may make a detection rule pull kill
// switches: whoever may pull one by hand. The kill route
// (api/agent-authorization/agents/[id]/kill) is guarded by this key, and an
// auditor never may, as the agent-authorization screens decide it.

export const DETECTION_CONTAIN = "agent_authorization.manage";

export const mayContain = (principal: { permissions: Set<string>; auditor?: unknown }) => !principal.auditor && allows(principal.permissions, DETECTION_CONTAIN);
