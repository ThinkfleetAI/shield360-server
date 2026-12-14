import { Readable } from "stream";

import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { consoleLog } from "@/utils/log";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/telemetry/query-jobs/:id/download — a finished background query's
// result: gzipped JSON Lines (.ndjson.gz), newest first.
//
// Only the person who asked, only while they can still read the data source
// it ran on, only while it has not expired. The download is audited before
// any bytes or links are handed over; with S3 storage the answer is a
// redirect to a URL signed for five minutes, never logged.

type Context = { params: Promise<{ id: string }> | { id: string } };

async function GETHandler(_request: Request, context: Context) {
	const m = getMessage();
	const { id } = await context.params;
	const { currentQueryJobOwner, ownerCanReadConfig } = await import("@/lib/platform/telemetry/query-jobs/owner");
	const owner = await currentQueryJobOwner();
	if (!owner) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	const { downloadableQueryJob } = await import("@/lib/platform/telemetry/query-jobs/store");
	const job = await downloadableQueryJob(owner, String(id || ""));
	if (!job) return Response.json({ err: m.QUERY_JOB_NOT_FOUND }, { status: 404 });
	if (!(await ownerCanReadConfig(owner, job.databaseConfigId))) {
		return Response.json({ err: m.FORBIDDEN_ACTION }, { status: 403 });
	}

	await recordAuditEvent({
		action: "telemetry.query_job.download",
		category: "access",
		targetType: "telemetry_query_job",
		targetId: job.id,
		metadata: { signal: job.signal, rows: job.resultRows, tenantId: job.databaseConfigId },
	});
	const day = job.createdAt.toISOString().slice(0, 10);
	const filename = `shield360-${job.signal}-query_${day}_${job.id}.ndjson.gz`;
	const { archiveDownload } = await import("@/lib/offboarding/storage");
	let located;
	try {
		located = await archiveDownload(job.storageKey!, filename);
	} catch (err) {
		consoleLog(`Telemetry query job ${job.id} download not available: ${err instanceof Error ? err.message : String(err)}`);
		return Response.json({ err: m.QUERY_JOB_UNAVAILABLE }, { status: 503 });
	}
	if (!located) return Response.json({ err: m.QUERY_JOB_NOT_FOUND }, { status: 404 });
	if (located.kind === "redirect") {
		return new Response(null, {
			status: 302,
			headers: { Location: located.url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
		});
	}
	const stream = Readable.toWeb(located.open()) as unknown as ReadableStream;
	return new Response(stream, {
		headers: {
			"Content-Type": "application/gzip",
			"Content-Disposition": `attachment; filename="${filename}"`,
			"Cache-Control": "no-store",
			...(job.sizeBytes !== null ? { "Content-Length": String(job.sizeBytes) } : {}),
		},
	});
}

export const GET = withResolvedParams(withRouteAccess("traces.read", GETHandler));
