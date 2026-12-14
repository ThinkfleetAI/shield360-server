import { runOnLogsRequest } from "@/lib/platform/logs/pipeline/engine";
import { logPipelineFor, recordLogPipelineCounts } from "@/lib/platform/logs/pipeline/store";
import { consoleLog } from "@/utils/log";

// SHIELD: log pipelines — the step every OTLP logs entrance runs (the API-key
// route, the device route and the platform's own write), after the request
// is decoded and before data retention, enrichment and storage. Never throws:
// a pipeline that cannot run leaves the request as it came.

export async function applyLogPipeline(databaseConfigId: string, request: Record<string, unknown>): Promise<void> {
	const pipeline = await logPipelineFor(databaseConfigId);
	if (!pipeline) return;
	try {
		const counts = runOnLogsRequest(pipeline, request);
		recordLogPipelineCounts(databaseConfigId, pipeline.version, counts);
	} catch (err) {
		consoleLog(`Log pipeline did not run: ${err instanceof Error ? err.name : "error"}`);
	}
}
