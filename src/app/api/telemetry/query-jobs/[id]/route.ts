import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET    /api/telemetry/query-jobs/:id — one background query's status and progress.
// DELETE /api/telemetry/query-jobs/:id — cancel it.
//
// Only the person who asked, in the organisation and project it was asked in:
// anyone else's id is not found.

type Context = { params: Promise<{ id: string }> | { id: string } };

async function GETHandler(_request: Request, context: Context) {
	const m = getMessage();
	const { id } = await context.params;
	const { currentQueryJobOwner } = await import("@/lib/platform/telemetry/query-jobs/owner");
	const owner = await currentQueryJobOwner();
	if (!owner) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	const { getQueryJob, summary } = await import("@/lib/platform/telemetry/query-jobs/store");
	const job = await getQueryJob(owner, String(id || ""));
	if (!job) return Response.json({ err: m.QUERY_JOB_NOT_FOUND }, { status: 404 });
	return Response.json({ data: summary(job) });
}

async function DELETEHandler(_request: Request, context: Context) {
	const m = getMessage();
	const { id } = await context.params;
	const { currentQueryJobOwner } = await import("@/lib/platform/telemetry/query-jobs/owner");
	const owner = await currentQueryJobOwner();
	if (!owner) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	const { cancelQueryJob } = await import("@/lib/platform/telemetry/query-jobs/store");
	const job = await cancelQueryJob(owner, String(id || ""));
	if (!job) return Response.json({ err: m.QUERY_JOB_NOT_FOUND }, { status: 404 });
	await recordAuditEvent({
		action: "telemetry.query_job.cancel",
		category: "access",
		targetType: "telemetry_query_job",
		targetId: job.id,
		metadata: { status: job.status },
	});
	return Response.json({ data: job });
}

export const GET = withResolvedParams(withRouteAccess("traces.read", GETHandler));
export const DELETE = withResolvedParams(withRouteAccess("traces.read", DELETEHandler));
