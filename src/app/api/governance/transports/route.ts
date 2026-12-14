import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { transportCaller, userNames } from "@/lib/platform/governance/transports/caller";
import { parseTransportCreate, parseTransportFilters } from "@/lib/platform/governance/transports/input";
import { countByStatus, createTransport, environmentsOf, listTransports } from "@/lib/platform/governance/transports/records";
import { withoutSnapshots } from "@/lib/platform/governance/transports/view";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: transports — approved, audited releases of prompts, the
// approved-model list and policy settings between a project's environments.
//
// GET  /api/governance/transports?status=
//   The project's transports, newest first (without their snapshots), the
//   counts by status, the project's environments the caller may use, and what
//   the caller may do. Auditors read the transports into or out of their one
//   environment (lib/auditor/policy.ts).
// POST /api/governance/transports
//   { title, description?, sourceDatabaseConfigId, targetDatabaseConfigId,
//     items: [{ artifactType, artifactKey }], submit? } — a new transport by
//   the signed-in user. Both environments must be the current project's and
//   the caller's; both states are read by the server, never taken from the
//   request.

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

async function GETHandler(request: Request) {
	const m = getMessage();
	const [filterErr, filters] = parseTransportFilters(new URL(request.url).searchParams);
	if (filterErr || !filters) return Response.json({ err: filterErr }, { status: 400 });
	const [denied, caller] = await transportCaller(request);
	if (denied) return denied;
	try {
		const [transports, counts, environments] = await Promise.all([
			listTransports(caller.scope, filters),
			countByStatus(caller.scope),
			caller.auditor ? Promise.resolve([]) : environmentsOf(caller.scope.projectId, caller.userId),
		]);
		const names = await userNames(transports.flatMap((t) => [t.requesterUserId, t.approverUserId, t.releasedByUserId]), caller);
		return Response.json({
			data: {
				transports: transports.map(withoutSnapshots),
				counts,
				environments,
				names,
				canManage: caller.canManage,
				canRequest: caller.canRequest,
				userId: caller.userId,
				currentDatabaseConfigId: caller.databaseConfigId,
			},
		});
	} catch (err) {
		consoleLog(`Transports could not be read: ${errText(err)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseTransportCreate(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, caller] = await transportCaller(request);
	if (denied) return denied;
	if (!caller.canRequest) return Response.json({ err: m.TRANSPORT_REQUEST_NOT_ALLOWED }, { status: 403 });
	try {
		const environments = await environmentsOf(caller.scope.projectId, caller.userId);
		const [refusal, created] = await createTransport(caller.scope, input, caller.userId, environments);
		if (refusal || !created) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		// Ids, types, statuses and counts; never the title, description or any artifact's content.
		await recordAuditEvent({
			action: "transport.create",
			category: "change",
			targetType: "transport",
			targetId: created.id,
			metadata: {
				tenantId: caller.databaseConfigId,
				projectId: caller.scope.projectId,
				sourceDatabaseConfigId: created.sourceDatabaseConfigId,
				targetDatabaseConfigId: created.targetDatabaseConfigId,
				itemTypes: created.items.map((i) => i.artifactType).join(","),
				items: created.items.length,
				status: created.status,
			},
		});
		return Response.json({ data: { transport: withoutSnapshots(created) } }, { status: 201 });
	} catch (err) {
		consoleLog(`Transport could not be created: ${errText(err)}`);
		await recordAuditEvent({ action: "transport.create", category: "change", targetType: "transport", metadata: { tenantId: caller.databaseConfigId, outcome: "error" } }).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("transports.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("transports.request", POSTHandler, { requireDbConfig: true });
