// SHIELD: unified explore — the request body both explore routes accept,
// checked before anything is read: a source that is not one of the three, a
// page size that is not a number, a window without both ends, a cursor this
// server did not issue and filters the list routes would refuse are a 400.

import type { MetricParams, TimeLimit } from "@/lib/platform/common";
import { validateMetricsRequest, validateMetricsRequestType } from "@/helpers/server/platform";
import { getRequestEnvironment } from "@/constants/shield360-context";
import getMessage from "@/constants/messages";
import { timeZoneOf } from "@/lib/timezone";
import { isExploreSource, type ExploreSource } from "./links";
import { decodeExploreCursor, EXPLORE_MAX_PAGE, EXPLORE_PAGE, type ExploreCursor } from "./merge";
import type { ExploreSources } from "./read";

export type ExploreRequest = { params: MetricParams; source: ExploreSource; sources: ExploreSources; cursor: ExploreCursor; limit: number };

/** The permission each source's rows need, as their own list routes ask for. */
export const EXPLORE_SOURCE_ACCESS = { logs: "logs.read", spans: "traces.read" } as const;

export function sourcesOf(source: ExploreSource): ExploreSources {
	return { logs: source !== "spans", spans: source !== "logs" };
}

export function parseExploreRequest(
	formData: Record<string, any>,
	request: Request,
	{ paged }: { paged: boolean }
): { ok: true; value: ExploreRequest } | { ok: false; status: 400; err: string } {
	const m = getMessage();
	const source = formData.source ?? "both";
	if (!isExploreSource(source)) return { ok: false, status: 400, err: m.EXPLORE_INVALID_SOURCE };

	let limit = EXPLORE_PAGE;
	if (paged && formData.limit !== undefined) {
		const n = typeof formData.limit === "number" ? formData.limit : NaN;
		if (!Number.isInteger(n) || n < 1) return { ok: false, status: 400, err: m.EXPLORE_INVALID_LIMIT };
		limit = Math.min(n, EXPLORE_MAX_PAGE);
	}

	const cursor = paged ? decodeExploreCursor(formData.cursor) : decodeExploreCursor(undefined);
	if (cursor === "invalid") return { ok: false, status: 400, err: m.EXPLORE_INVALID_CURSOR };

	const timeLimit = formData.timeLimit as TimeLimit | undefined;
	if (!timeLimit || typeof timeLimit !== "object" || !timeLimit.start || !timeLimit.end) {
		return { ok: false, status: 400, err: m.EXPLORE_WINDOW_REQUIRED };
	}
	const selectedConfig = formData.selectedConfig && typeof formData.selectedConfig === "object" && !Array.isArray(formData.selectedConfig) ? formData.selectedConfig : {};

	const params: MetricParams = {
		timeLimit,
		selectedConfig,
		...(typeof formData.sourceId === "string" ? { sourceId: formData.sourceId } : {}),
		environment: typeof formData.environment === "string" ? formData.environment : getRequestEnvironment(request),
		timezone: timeZoneOf(formData),
		// A list the browser gives up on is cancelled on ClickHouse too.
		...(request.signal ? { signal: request.signal } : {}),
	};
	const validation = validateMetricsRequest(params, validateMetricsRequestType.GET_ALL);
	if (!validation.success) return { ok: false, status: 400, err: String(validation.err || m.EXPLORE_WINDOW_REQUIRED) };
	return { ok: true, value: { params, source, sources: sourcesOf(source), cursor, limit } };
}
