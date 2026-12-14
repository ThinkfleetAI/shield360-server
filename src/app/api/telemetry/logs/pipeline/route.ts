import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import getMessage from "@/constants/messages";
import { readSavedViewJson, withSavedViewScope, SavedViewError } from "@/lib/platform/saved-views/scope";
import { parseLogPipeline } from "@/lib/platform/logs/pipeline/model";
import { getLogPipeline, saveLogPipeline } from "@/lib/platform/logs/pipeline/store";

export const dynamic = "force-dynamic";

// SHIELD: log pipelines of the caller's environment.
//
// GET /api/telemetry/logs/pipeline — the pipeline, its counters and recent versions.
// PUT /api/telemetry/logs/pipeline — save a new version: { enabled, processors, version }.
//     `version` is the one the editor started from; 409 when someone saved since.

async function GETHandler(request: Request) {
	return withSavedViewScope(request, (scope) => getLogPipeline(scope.databaseConfigId), 200, getMessage().LOG_PIPELINE_FAILED);
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const body = await readSavedViewJson(request);
	if (!body) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const [err, config] = parseLogPipeline(body);
	if (err || !config) return Response.json({ err: err || m.MALFORMED_INPUTS }, { status: 400 });
	const expected = body.version;
	if (expected !== undefined && (typeof expected !== "number" || !Number.isInteger(expected) || expected < 0)) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	return withSavedViewScope(request, async (scope) => {
		const saved = await saveLogPipeline(scope, config, expected as number | undefined);
		if (!saved) throw new SavedViewError(m.LOG_PIPELINE_CONFLICT, 409);
		return saved;
	}, 200, m.LOG_PIPELINE_FAILED);
}

export const GET = withRouteAccess("logs.read", GETHandler);
export const PUT = withRouteAccess("collector.policy", withDemoReadOnly(withAudit(PUTHandler)));
