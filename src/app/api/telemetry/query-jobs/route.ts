import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseJsonBody } from "@/utils/request-json";
import { recordAuditEvent } from "@/lib/audit/route";
import type { MetricParams, TimeLimit } from "@/lib/platform/common";
import { validateMetricsRequest, validateMetricsRequestType } from "@/helpers/server/platform";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET  /api/telemetry/query-jobs — the caller's background queries in the
//      current organisation and project.
// POST /api/telemetry/query-jobs — run a traces or exceptions search in the
//      background: the list's own filter (validated like the list's), resolved
//      to the same data source, never SQL. Needs what reading the list needs.

const EXCEPTION_STATUS = ["STATUS_CODE_ERROR", "Error", "ERROR"];

async function GETHandler() {
	const m = getMessage();
	const { currentQueryJobOwner } = await import("@/lib/platform/telemetry/query-jobs/owner");
	const owner = await currentQueryJobOwner();
	if (!owner) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	const { listQueryJobs } = await import("@/lib/platform/telemetry/query-jobs/store");
	return Response.json({ data: await listQueryJobs(owner) });
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody<Record<string, any>>(request, m.TELEMETRY_SOURCE_INVALID_JSON);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? parsed.data : {};
	const signal = body.signal;
	if (signal !== "traces" && signal !== "exceptions") {
		return Response.json({ err: m.QUERY_JOB_INVALID_SIGNAL }, { status: 400 });
	}
	const params: MetricParams = {
		timeLimit: body.timeLimit as TimeLimit,
		selectedConfig: body.selectedConfig && typeof body.selectedConfig === "object" ? body.selectedConfig : {},
		sorting: body.sorting && typeof body.sorting === "object" ? body.sorting : {},
		...(signal === "exceptions" ? { statusCode: EXCEPTION_STATUS } : {}),
		...(typeof body.sourceId === "string" ? { sourceId: body.sourceId } : {}),
		environment: typeof body.environment === "string" ? body.environment : getRequestEnvironment(request),
	};
	const validation = validateMetricsRequest(params, validateMetricsRequestType.GET_ALL);
	if (!validation.success) return Response.json(validation.err, { status: 400 });

	const { currentQueryJobOwner, ownerCanReadConfig } = await import("@/lib/platform/telemetry/query-jobs/owner");
	const owner = await currentQueryJobOwner();
	if (!owner) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });

	try {
		const { traceQueryJobTarget } = await import("@/lib/platform/traces/read");
		const target = await traceQueryJobTarget(params);
		if (!target) return Response.json({ err: m.QUERY_JOB_UNSUPPORTED_SOURCE }, { status: 400 });
		if (!(await ownerCanReadConfig(owner, target.databaseConfigId))) {
			return Response.json({ err: m.FORBIDDEN_ACTION }, { status: 403 });
		}
		const { createQueryJob } = await import("@/lib/platform/telemetry/query-jobs/store");
		const created = await createQueryJob(owner, target.databaseConfigId, signal, target.params);
		if (!created.ok) return Response.json({ err: m.QUERY_JOB_TOO_MANY }, { status: 429 });
		await recordAuditEvent({
			action: "telemetry.query_job.create",
			category: "access",
			targetType: "telemetry_query_job",
			targetId: created.job.id,
			metadata: { signal, tenantId: target.databaseConfigId },
		});
		// Queued only: the scheduled worker runs it (within the fleet and
		// per-organisation caps), never this web request.
		return Response.json({ data: created.job }, { status: 202 });
	} catch (err) {
		consoleLog(`Telemetry query job not started: ${err instanceof Error ? err.message : String(err)}`);
		return Response.json({ err: m.QUERY_JOB_START_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("traces.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("traces.read", POSTHandler, { requireDbConfig: true });
