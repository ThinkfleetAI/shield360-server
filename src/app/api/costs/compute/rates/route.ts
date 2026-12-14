import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { ComputeRouteError, computeCaller, getComputeRates, saveComputeRate } from "@/lib/platform/compute-cost/rates";
import { parseRateOverride } from "@/lib/platform/compute-cost/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: compute cost — the project's own rate and bill project per cluster
// (and for "(servers)"), for Costs → Compute. GET lists them and says whether
// the caller may change them; PUT sets or clears one and is audited. The
// project is the caller's current one, never one named in the body.

const NO_STORE = { "Cache-Control": "no-store" };

function failed(err: unknown): Response {
	if (err instanceof ComputeRouteError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
	consoleLog(`Compute rates request failed: ${err instanceof Error ? err.message.slice(0, 300) : "error"}`);
	return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500, headers: NO_STORE });
}

async function GETHandler(request: Request) {
	try {
		const caller = await computeCaller(request);
		return Response.json({ data: { rates: await getComputeRates(caller.databaseConfigId), canManage: caller.canManage } }, { headers: NO_STORE });
	} catch (err) {
		return failed(err);
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.COMPUTE_COSTS_RATE_INVALID_JSON }, { status: 400, headers: NO_STORE });
	}
	const parsed = parseRateOverride(body);
	if (!parsed.ok) return Response.json({ err: m.COMPUTE_COSTS_RATE_INVALID(parsed.field) }, { status: 400, headers: NO_STORE });
	try {
		const caller = await computeCaller(request);
		if (!caller.canManage) throw new ComputeRouteError(m.COMPUTE_COSTS_RATE_FORBIDDEN, 403);
		const saved = await saveComputeRate(caller.databaseConfigId, parsed.value, caller.userId);
		await recordAuditEvent({
			action: saved ? "costs.compute.rate.update" : "costs.compute.rate.clear",
			targetType: "database_config",
			targetId: caller.databaseConfigId,
			metadata: {
				cluster: parsed.value.cluster,
				cpuCoreHour: parsed.value.cpuCoreHour,
				memGiBHour: parsed.value.memGiBHour,
				billProject: parsed.value.billProject,
			},
		}).catch(() => undefined);
		return Response.json({ data: { rate: saved } }, { headers: NO_STORE });
	} catch (err) {
		return failed(err);
	}
}

export const GET = withRouteAccess("costs.read", GETHandler, { requireDbConfig: true });
export const PUT = withRouteAccess("costs.manage", withAudit(PUTHandler), { requireDbConfig: true });
