// SHIELD: log triage — the request body the Groups and Triage routes share:
// the list's own (time range, filters, environment, source), checked as every
// list route checks it. Anything malformed is a 400 before any read.

import type { MetricParams, TimeLimit } from "@/lib/platform/common";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { validateMetricsRequest, validateMetricsRequestType } from "@/helpers/server/platform";
import { parseJsonBody } from "@/utils/request-json";
import getMessage from "@/constants/messages";

export type ModeRequest = { ok: true; body: Record<string, unknown>; params: MetricParams } | { ok: false; response: Response };

export async function parseModeRequest(request: Request): Promise<ModeRequest> {
	const m = getMessage();
	const parsed = await parseJsonBody<Record<string, unknown>>(request, m.TELEMETRY_SOURCE_INVALID_JSON);
	if (!parsed.ok) return { ok: false, response: parsed.response };
	const invalid = (err: string) => ({ ok: false as const, response: Response.json({ err }, { status: 400 }) });
	if (!parsed.data || typeof parsed.data !== "object" || Array.isArray(parsed.data)) return invalid(m.LOG_MODES_INVALID);
	const body = parsed.data as Record<string, unknown>;
	const selectedConfig = body.selectedConfig ?? {};
	if (!selectedConfig || typeof selectedConfig !== "object" || Array.isArray(selectedConfig)) return invalid(m.LOG_MODES_INVALID);
	if (body.environment !== undefined && typeof body.environment !== "string") return invalid(m.LOG_MODES_INVALID);
	if (body.sourceId !== undefined && typeof body.sourceId !== "string") return invalid(m.LOG_MODES_INVALID);
	const params: MetricParams = {
		timeLimit: body.timeLimit as TimeLimit,
		selectedConfig: selectedConfig as MetricParams["selectedConfig"],
		environment: typeof body.environment === "string" ? body.environment : getRequestEnvironment(request),
		...(typeof body.sourceId === "string" ? { sourceId: body.sourceId } : {}),
		...(request.signal ? { signal: request.signal } : {}),
	} as MetricParams;
	// The range and the clauses, checked as every list route checks them.
	const validation = validateMetricsRequest(params, validateMetricsRequestType.GET_ALL);
	if (!validation.success) return invalid(String(validation.err));
	if (!params.timeLimit?.start || !params.timeLimit?.end) return invalid(m.LOG_MODES_INVALID);
	return { ok: true, body, params };
}
