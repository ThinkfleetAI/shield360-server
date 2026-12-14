import type { MetricParams, TimeLimit } from "@/lib/platform/common";
import { withRouteAccess } from "@/lib/access/route-access";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { validateMetricsRequest, validateMetricsRequestType } from "@/helpers/server/platform";
import { parseJsonBody } from "@/utils/request-json";
import getMessage from "@/constants/messages";
import { isFilterSignal, parseFilterClauses } from "@/lib/platform/filter-query/model";
import { getFilterFieldKeys, getFilterFieldValues } from "@/lib/platform/filter-query/counts";

// SHIELD: shared filter bar — the key picker's fields and a field's values,
// with counts, read when the picker opens. The body is the list's own (time
// range, filters, environment, source) plus `signal`, `mode` (keys | values)
// and, for values, the field (`scope` and `key`). Anything malformed is a 400
// before any read; the read is bounded (lib/platform/filter-query/counts.ts).

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody<Record<string, unknown>>(request, m.TELEMETRY_SOURCE_INVALID_JSON);
	if (!parsed.ok) return parsed.response;
	const body: Record<string, any> = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? parsed.data : {};
	const { signal, mode } = body;
	if (!isFilterSignal(signal) || (mode !== "keys" && mode !== "values")) {
		return Response.json({ err: m.FILTER_BAR_INVALID }, { status: 400 });
	}
	const selectedConfig = body.selectedConfig ?? {};
	if (!selectedConfig || typeof selectedConfig !== "object" || Array.isArray(selectedConfig)) {
		return Response.json({ err: m.FILTER_BAR_INVALID }, { status: 400 });
	}
	const params: MetricParams = {
		timeLimit: body.timeLimit as TimeLimit,
		selectedConfig,
		environment: typeof body.environment === "string" ? body.environment : getRequestEnvironment(request),
		...(typeof body.sourceId === "string" ? { sourceId: body.sourceId } : {}),
		...(request.signal ? { signal: request.signal } : {}),
	};
	// The range and the clauses, checked as every list route checks them.
	const validation = validateMetricsRequest(params, validateMetricsRequestType.GET_ALL);
	if (!validation.success) return Response.json({ err: validation.err }, { status: 400 });
	if (!params.timeLimit?.start || !params.timeLimit?.end) return Response.json({ err: m.FILTER_BAR_INVALID }, { status: 400 });

	if (mode === "keys") return Response.json(await getFilterFieldKeys(signal, params));

	// A field is a clause without an operator: checked by the same rules.
	const field = parseFilterClauses([{ scope: body.scope, key: body.key, op: "exists", values: [] }]);
	if (!field.ok) return Response.json({ err: m.FILTER_BAR_INVALID }, { status: 400 });
	const [{ scope, key }] = field.clauses;
	return Response.json(await getFilterFieldValues(signal, params, { scope, key }));
}

export const POST = withRouteAccess("observability.read", POSTHandler, { requireDbConfig: true });
