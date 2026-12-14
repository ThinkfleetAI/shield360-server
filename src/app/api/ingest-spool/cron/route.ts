import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { drainSpool } from "@/lib/platform/otlp/spool";
import { insertTelemetryRows } from "@/lib/platform/otlp/write";

export const dynamic = "force-dynamic";

// POST /api/ingest-spool/cron — SHIELD: durable ingest, the spool drainer:
// writes telemetry batches ClickHouse did not take in time, oldest first,
// with their deduplication tokens, deleting each once written. Cron-only,
// under a lease (one drainer at a time).

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await drainSpool(insertTelemetryRows));
}
