import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";

// Who is asking, and in which organisation, project and environment.
//
// Agent tests belong to a project and use one of its database configs (its
// environment): the vault, gateway agents and prompts a target names live
// there. The config comes from a verified API key or the signed-in user's
// current selection, never from the request body, and the project and
// organisation are read from the config itself, so a caller cannot name
// someone else's.

import type { AgentTestsContext } from "./scope";

export { scopeOf, type AgentTestsContext } from "./scope";

export type ContextOutcome = { denied: Response } | ({ denied?: undefined } & AgentTestsContext);

export async function agentTestsContext(request: Request): Promise<ContextOutcome> {
	const m = getMessage();
	const [tenantError, tenantId] = await resolveCollectorTenant(request);
	if (tenantError || !tenantId) {
		const status = tenantError === "Unauthorized" ? 401 : 403;
		return { denied: Response.json({ err: tenantError || m.DATABASE_CONFIG_NOT_FOUND }, { status }) };
	}
	const [, auth] = await resolveRequestAuth(request);
	const config = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	if (!config?.projectId || !config.project?.organisationId) {
		return { denied: Response.json({ err: m.AGENT_TESTS_NO_PROJECT }, { status: 400 }) };
	}
	return {
		organisationId: config.project.organisationId,
		projectId: config.projectId,
		databaseConfigId: tenantId,
		userId: auth?.userId || null,
		via: auth?.via === "apiKey" ? "apiKey" : "session",
	};
}
