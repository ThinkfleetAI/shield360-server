import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { resetTraceRollupCoverageFor } from "@/lib/platform/telemetry/trace-rollups/backfill";
import { parseJsonBody } from "@/utils/request-json";
import getMessage from "@/constants/messages";

export const dynamic = "force-dynamic";

// POST /api/telemetry-rollups/reset — an operator's action, with the cron
// secret: forget what one database's span rollups and trace index are trusted
// to hold (after a restore from backup, or any doubt). Reads fall back to
// otel_traces at once and the backfill rebuilds. Body: { databaseConfigId }.

const ID = /^[A-Za-z0-9_-]{6,64}$/;

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const parsed = await parseJsonBody<Record<string, unknown>>(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const id = parsed.data && typeof parsed.data === "object" ? (parsed.data as Record<string, unknown>).databaseConfigId : undefined;
	if (typeof id !== "string" || !ID.test(id)) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	const result = await resetTraceRollupCoverageFor(id);
	if (!result.ok) return Response.json({ err: result.reason }, { status: result.reason === "not-found" ? 404 : 409 });
	return Response.json({ ok: true });
}
