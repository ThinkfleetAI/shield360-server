import getMessage from "@/constants/messages";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { environmentOf } from "@/lib/platform/collector/enforcement-store";
import { authenticateCollector, type AuthenticatedCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";

// SHIELD: OpenShell enforcement — what the OpenShell routes share: the
// environment a signed-in person acts on, and the collector a device route
// answers.

export type OpenShellScope = {
	userId: string;
	organisationId: string;
	databaseConfigId: string;
	environment: string;
	project: { id: string; name: string };
};

/**
 * The caller's current environment, which must belong to their current
 * organisation. Never one named in the request: a body or query naming
 * another environment is refused (requestedConfigId) rather than followed.
 */
export async function openShellScopeOf(request: Request, requestedConfigId?: unknown): Promise<[Response, null] | [null, OpenShellScope]> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return [Response.json({ err: m.CENTRAL_POLICY_NO_ORGANISATION }, { status: 403 }), null];
	const [denied, session] = await requireCollectorSession();
	if (denied) return [denied, null];
	const config = await environmentOf(session.databaseConfigId);
	if (!config?.project) return [Response.json({ err: m.CENTRAL_POLICY_NO_ENVIRONMENT_ORGANISATION }, { status: 404 }), null];
	if (config.project.organisationId !== principal.organisationId) {
		return [Response.json({ err: m.CENTRAL_POLICY_WRONG_ORGANISATION }, { status: 403 }), null];
	}
	if (requestedConfigId !== undefined && requestedConfigId !== config.id) {
		return [Response.json({ err: m.OPENSHELL_WRONG_ENVIRONMENT }, { status: 403 }), null];
	}
	return [
		null,
		{
			userId: session.userId,
			organisationId: config.project.organisationId,
			databaseConfigId: config.id,
			environment: config.environment,
			project: { id: config.project.id, name: config.project.name },
		},
	];
}

/**
 * The collector a device route answers: a valid token of a machine collector.
 * The browser extension, the AI proxy and the IDE extension hold device tokens
 * too, but none of them runs OpenShell.
 */
export async function openShellCollectorOf(request: Request): Promise<[Response, null] | [null, AuthenticatedCollector & { token: string }]> {
	const m = getMessage();
	const token = request.headers.get(COLLECTOR_TOKEN_HEADER) || "";
	const collector = await authenticateCollector(token);
	if (!collector) return [Response.json({ err: m.COLLECTOR_TOKEN_REJECTED }, { status: 401 }), null];
	if (collector.kind !== "machine") return [Response.json({ err: m.OPENSHELL_MACHINES_ONLY }, { status: 403 }), null];
	return [null, { ...collector, token }];
}
