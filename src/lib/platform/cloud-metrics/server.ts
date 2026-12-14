import getMessage from "@/constants/messages";
import { ConnectorInputError, requireCurrentProject } from "@/lib/platform/connectors/pull/crud";
import { consoleLog } from "@/utils/log";
import { CLOUD_METRICS_CATEGORY } from "./catalog";
import { createConnection, findConnection, listConnections, removeConnection, updateConnection, viewOf } from "./crud";
import { CloudReadError } from "./reader";

// SHIELD: cloud metrics — the HTTP side of /api/telemetry/cloud. The route
// files wrap these in withRouteAccess: observability.read to see connections,
// connector.manage (and withAudit) to change, test, estimate or pull one. The
// path is Observability's (lib/modules/routes.ts /api/telemetry), so the
// module gate keeps it to Engineering. Everything acts on the caller's current
// project; an id from another project is "not found". Bodies must be JSON
// objects (400 otherwise); secrets are never in a response.

const NO_STORE = { "Cache-Control": "private, no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

function failure(err: unknown): Response {
	if (err instanceof ConnectorInputError) return json({ err: err.message }, /not found/i.test(err.message) ? 404 : 400);
	if (err instanceof CloudReadError) return json({ err: err.message }, 400);
	consoleLog(`Cloud metrics request failed: ${err instanceof Error ? err.name : "error"}`);
	return json({ err: getMessage().CLOUD_METRICS_REQUEST_FAILED }, 500);
}

async function objectBody(request: Request): Promise<Record<string, unknown> | Response> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ err: getMessage().CLOUD_METRICS_INVALID_JSON }, 400);
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) return json({ err: getMessage().CLOUD_METRICS_INVALID_JSON }, 400);
	return body as Record<string, unknown>;
}

async function idOf(context: { params?: Record<string, string> | Promise<Record<string, string>> }): Promise<string> {
	const params = await context?.params;
	const raw = String(params?.id || "");
	let id = raw;
	try {
		id = decodeURIComponent(raw);
	} catch {
		/* kept */
	}
	if (!/^cloud-metrics:[A-Za-z0-9-]{1,64}$/.test(id)) throw new ConnectorInputError("Connection not found.");
	return id;
}

/** The principal ARN customers trust in their role; null when this deployment has not published one. */
export const awsPrincipalArn = () => process.env.CLOUD_METRICS_AWS_PRINCIPAL_ARN || process.env.SIEM_S3_SOURCE_ROLE_ARN || null;

export async function handleList(request: Request): Promise<Response> {
	try {
		const { projectId } = await requireCurrentProject();
		const { currentPrincipal, allows } = await import("@/lib/rbac/permissions");
		const principal = await currentPrincipal(request);
		return json({
			data: {
				connections: await listConnections(projectId),
				awsPrincipalArn: awsPrincipalArn(),
				canManage: !!principal && allows(principal.permissions, "connector.manage"),
			},
		});
	} catch (err) {
		return failure(err);
	}
}

export async function handleCreate(request: Request): Promise<Response> {
	const body = await objectBody(request);
	if (body instanceof Response) return body;
	try {
		return json({ data: await createConnection(body) }, 201);
	} catch (err) {
		return failure(err);
	}
}

export async function handleUpdate(request: Request, context: { params?: Record<string, string> | Promise<Record<string, string>> }): Promise<Response> {
	const body = await objectBody(request);
	if (body instanceof Response) return body;
	try {
		return json({ data: await updateConnection(await idOf(context), body) });
	} catch (err) {
		return failure(err);
	}
}

export async function handleDelete(_request: Request, context: { params?: Record<string, string> | Promise<Record<string, string>> }): Promise<Response> {
	try {
		await removeConnection(await idOf(context));
		return json({ data: { ok: true } });
	} catch (err) {
		return failure(err);
	}
}

export async function handleTest(_request: Request, context: { params?: Record<string, string> | Promise<Record<string, string>> }): Promise<Response> {
	try {
		const row = await findConnection(await idOf(context));
		const { testConnection } = await import("./pull");
		return json({ data: await testConnection(row) });
	} catch (err) {
		return failure(err);
	}
}

export async function handleEstimate(_request: Request, context: { params?: Record<string, string> | Promise<Record<string, string>> }): Promise<Response> {
	try {
		const row = await findConnection(await idOf(context));
		const { estimateConnection } = await import("./pull");
		return json({ data: await estimateConnection(row) });
	} catch (err) {
		return failure(err);
	}
}

/** Pull now: the same run the schedule makes, on one pod (lease), recorded on the connection. */
export async function handlePull(_request: Request, context: { params?: Record<string, string> | Promise<Record<string, string>> }): Promise<Response> {
	try {
		const row = await findConnection(await idOf(context));
		if (row.status === "disabled") throw new ConnectorInputError(getMessage().CLOUD_METRICS_ENABLE_FIRST);
		const { withLease } = await import("@/lib/scheduler/lease");
		const { syncNow } = await import("@/lib/platform/connectors/pull/schedule");
		await import("@/lib/platform/connectors/pull/families");
		const run = await withLease(`connector-sync:${row.id}`, 30 * 60_000, () => syncNow(row, CLOUD_METRICS_CATEGORY));
		if (!run.ran) return json({ err: getMessage().CLOUD_METRICS_PULL_RUNNING }, 409);
		return json({ data: { outcome: run.result, connection: viewOf(await findConnection(row.id)) } });
	} catch (err) {
		return failure(err);
	}
}
