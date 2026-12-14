import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { readSavedViewJson } from "@/lib/platform/saved-views/scope";
import { parseLogPipeline } from "@/lib/platform/logs/pipeline/model";
import { compileLogPipeline, previewLogPipeline } from "@/lib/platform/logs/pipeline/engine";
import { parseLogSamples } from "@/lib/platform/logs/pipeline/samples";

export const dynamic = "force-dynamic";

// SHIELD: log pipelines — try a pipeline on sample lines before saving it.
//
// POST /api/telemetry/logs/pipeline/preview — { enabled, processors, samples }.
// Samples are lines of text or { body, severityText?, service?, attributes? }.
// Nothing is stored or logged.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const body = await readSavedViewJson(request);
	if (!body) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const [err, config] = parseLogPipeline(body);
	if (err || !config) return Response.json({ err: err || m.MALFORMED_INPUTS }, { status: 400 });
	const samples = parseLogSamples(body.samples);
	if (!samples) return Response.json({ err: m.LOG_PIPELINE_SAMPLES_INVALID }, { status: 400 });
	const results = previewLogPipeline(compileLogPipeline({ ...config, enabled: true }), samples);
	return Response.json({ data: results }, { headers: { "Cache-Control": "private, no-store" } });
}

export const POST = withRouteAccess("logs.read", POSTHandler);
