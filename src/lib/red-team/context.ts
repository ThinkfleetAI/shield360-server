import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";

// SHIELD: red team — who is asking, and in which organization, project and
// environment. The environment comes from a verified API key (the runner) or
// the signed-in user's current selection, never from the request body; the
// project and organization are read from it, so a caller cannot name
// someone else's.

export type RedTeamContext = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	userId: string | null;
	via: "session" | "apiKey";
};

export type ContextOutcome = { denied: Response } | ({ denied?: undefined } & RedTeamContext);

export async function redTeamContext(request: Request): Promise<ContextOutcome> {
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
		return { denied: Response.json({ err: m.RT_NO_PROJECT }, { status: 400 }) };
	}
	return {
		organisationId: config.project.organisationId,
		projectId: config.projectId,
		databaseConfigId: tenantId,
		userId: auth?.userId || null,
		via: auth?.via === "apiKey" ? "apiKey" : "session",
	};
}

/** Where a row must belong for this caller to see or change it. */
export function scopeOf(c: RedTeamContext) {
	return { organisationId: c.organisationId, projectId: c.projectId, databaseConfigId: c.databaseConfigId };
}
