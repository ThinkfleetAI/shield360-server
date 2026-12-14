import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { consoleLog } from "@/utils/log";

// SHIELD: saved views — who is asking, and which environment (database
// config) their views belong to. The config is the one the session resolves
// to, never an id from the request, and it must belong to a project of the
// caller's organization. The route's own permission check runs first.

export class SavedViewError extends Error {
	constructor(message: string, readonly status: number) {
		super(message);
	}
}

export type SavedViewScope = { organisationId: string; projectId: string; databaseConfigId: string; userId: string };

export async function savedViewScope(request: Request): Promise<SavedViewScope> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new SavedViewError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new SavedViewError(m.NO_ORGANISATION_SELECTED, 403);
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		const unauthorised = tenantErr === "Unauthorized";
		throw new SavedViewError(unauthorised ? m.UNAUTHORIZED_USER : m.PROJECT_ACCESS_REQUIRED, unauthorised ? 401 : 403);
	}
	const config = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	if (!config?.projectId || config.project?.organisationId !== principal.organisationId) {
		throw new SavedViewError(m.PROJECT_ACCESS_REQUIRED, 403);
	}
	return { organisationId: principal.organisationId, projectId: config.projectId, databaseConfigId: tenantId, userId: principal.userId };
}

const NO_STORE = { "Cache-Control": "private, no-store" };

/** `failed` is the message for an unexpected error (log pipelines and log metrics use this too). */
export async function withSavedViewScope(request: Request, work: (scope: SavedViewScope) => Promise<unknown>, status = 200, failed?: string): Promise<Response> {
	try {
		const data = await work(await savedViewScope(request));
		return Response.json({ data }, { status, headers: NO_STORE });
	} catch (err) {
		if (err instanceof SavedViewError) return Response.json({ err: err.message }, { status: err.status });
		consoleLog(`Environment request failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: failed || getMessage().SAVED_VIEWS_FAILED }, { status: 500 });
	}
}

/** The request body as a JSON object, or null. */
export async function readSavedViewJson(request: Request): Promise<Record<string, unknown> | null> {
	try {
		const body = JSON.parse(await request.text());
		return body && typeof body === "object" && !Array.isArray(body) ? body : null;
	} catch {
		return null;
	}
}
