import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { transportCaller } from "@/lib/platform/governance/transports/caller";
import { pendingChanges } from "@/lib/platform/governance/transports/compare";
import { environmentsOf } from "@/lib/platform/governance/transports/records";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/governance/transports/changes?source=<config>&target=<config>
// — changes not yet transported: each prompt, the approved-model list and the
// policy overrides where the source environment differs from the target, for
// the create form. Both must be environments of the current project the
// caller may use. Reads only; names and versions, never prompt text.

const CONFIG_ID = /^[A-Za-z0-9_-]{1,64}$/;

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const source = params.get("source") || "";
	const target = params.get("target") || "";
	if (!CONFIG_ID.test(source) || !CONFIG_ID.test(target)) return Response.json({ err: m.TRANSPORT_ENVIRONMENTS_REQUIRED }, { status: 400 });
	if (source === target) return Response.json({ err: m.TRANSPORT_SAME_ENVIRONMENT }, { status: 400 });
	const [denied, caller] = await transportCaller(request);
	if (denied) return denied;
	if (caller.auditor) return Response.json({ err: m.TRANSPORT_ENVIRONMENT_NOT_FOUND }, { status: 404 });
	try {
		const environments = await environmentsOf(caller.scope.projectId, caller.userId);
		const ids = new Set(environments.map((e) => e.databaseConfigId));
		if (!ids.has(source) || !ids.has(target)) return Response.json({ err: m.TRANSPORT_ENVIRONMENT_NOT_FOUND }, { status: 404 });
		return Response.json({ data: await pendingChanges(source, target) }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		consoleLog(`Transport changes could not be compared: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("transports.read", GETHandler, { requireDbConfig: true });
