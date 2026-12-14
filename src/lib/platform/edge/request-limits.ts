// SHIELD: per-route request limits (cli/internal/edge/request_limits.go) —
// body, header, query, JSON, multipart, decompression and slow-body limits
// Edge enforces before the app reads a request, each off, monitor or block.
// Stored in the Edge WAF settings as `limits`, by route name ("*": every app
// route), and sent to Edge as edgeWaf.limits. Every value is checked here as
// Edge checks it (the same bounds), so what is saved is what Edge applies.
// Browser-safe and pure.

/** The heartbeat capability of an Edge that reads edgeWaf.limits. */
export const REQUEST_LIMITS_CAPABILITY = "edge.request_limits";

export const EDGE_LIMIT_KEYS = [
	"bodyBytes",
	"headerBytes",
	"headerCount",
	"queryLength",
	"params",
	"fieldBytes",
	"jsonDepth",
	"jsonElements",
	"multipartParts",
	"decompressRatio",
	"xmlEntities",
	"bodyTime",
] as const;
export type EdgeLimitKey = (typeof EDGE_LIMIT_KEYS)[number];

export const EDGE_LIMIT_MODES = ["off", "monitor", "block"] as const;
export type EdgeLimitMode = (typeof EDGE_LIMIT_MODES)[number];

export type EdgeLimit = { value: number; mode: EdgeLimitMode };
/** One route's limits; a key left out keeps the instance's file (or "*"). */
export type EdgeRouteLimits = Partial<Record<EdgeLimitKey, EdgeLimit>>;
/** By route name, "*" for every app route. */
export type EdgeLimits = Record<string, EdgeRouteLimits>;

export type EdgeLimitUnit = "bytes" | "count" | "ratio" | "seconds";

/** Edge's bounds (limitDefs in request_limits.go). */
export const EDGE_LIMIT_BOUNDS: Record<EdgeLimitKey, { min: number; max: number; unit: EdgeLimitUnit }> = {
	bodyBytes: { min: 1, max: 1 << 30, unit: "bytes" },
	headerBytes: { min: 256, max: 1 << 20, unit: "bytes" },
	headerCount: { min: 1, max: 1000, unit: "count" },
	queryLength: { min: 1, max: 1 << 16, unit: "bytes" },
	params: { min: 1, max: 10_000, unit: "count" },
	fieldBytes: { min: 1, max: 64 << 20, unit: "bytes" },
	jsonDepth: { min: 1, max: 10_000, unit: "count" },
	jsonElements: { min: 1, max: 10_000_000, unit: "count" },
	multipartParts: { min: 1, max: 10_000, unit: "count" },
	decompressRatio: { min: 1, max: 1000, unit: "ratio" },
	xmlEntities: { min: 0, max: 10_000, unit: "count" },
	bodyTime: { min: 1, max: 3600, unit: "seconds" },
};

const ROUTE = /^(\*|[a-z0-9][a-z0-9_-]{0,31})$/;
/** Route entries: every named route the settings may hold, and "*". */
export const MAX_EDGE_LIMIT_ROUTES = 65;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** One limit, or null when malformed. A limit off may carry any value Edge would accept on. */
export function parseLimit(key: EdgeLimitKey, v: unknown): EdgeLimit | null {
	if (!isObject(v)) return null;
	if (Object.keys(v).some((k) => k !== "value" && k !== "mode")) return null;
	if (!(EDGE_LIMIT_MODES as readonly unknown[]).includes(v.mode)) return null;
	const b = EDGE_LIMIT_BOUNDS[key];
	const value = v.value ?? (v.mode === "off" ? b.min : undefined);
	if (typeof value !== "number" || !Number.isInteger(value) || value < b.min || value > b.max) return null;
	return { value, mode: v.mode as EdgeLimitMode };
}

/** One route's limits; undefined when malformed, null when none is set. */
export function parseRouteLimits(v: unknown): EdgeRouteLimits | null | undefined {
	if (!isObject(v)) return undefined;
	const out: EdgeRouteLimits = {};
	for (const [key, raw] of Object.entries(v)) {
		if (!(EDGE_LIMIT_KEYS as readonly string[]).includes(key)) return undefined;
		if (raw === null || raw === undefined) continue;
		const l = parseLimit(key as EdgeLimitKey, raw);
		if (!l) return undefined;
		out[key as EdgeLimitKey] = l;
	}
	return Object.keys(out).length ? out : null;
}

/** Every route's limits; null when anything is malformed. Routes with none are dropped. */
export function parseEdgeLimits(v: unknown): EdgeLimits | null {
	if (!isObject(v) || Object.keys(v).length > MAX_EDGE_LIMIT_ROUTES) return null;
	const out: EdgeLimits = {};
	for (const [route, raw] of Object.entries(v)) {
		if (!ROUTE.test(route)) return null;
		const l = parseRouteLimits(raw);
		if (l === undefined) return null;
		if (l) out[route] = l;
	}
	return out;
}

/** A route's limits as the console sends them: "*" then the route's own, per limit (Edge lays the instance's file under both). */
export function effectiveRouteLimits(limits: EdgeLimits | undefined, route: string): EdgeRouteLimits {
	return { ...(limits?.["*"] ?? {}), ...(route === "*" ? {} : (limits?.[route] ?? {})) };
}

/** The limits with one route's entry replaced (an entry with nothing set is removed; undefined when none is left). */
export function withRouteLimits(limits: EdgeLimits | undefined, route: string, next: EdgeRouteLimits): EdgeLimits | undefined {
	const out: EdgeLimits = { ...(limits ?? {}) };
	if (Object.keys(next).length) out[route] = next;
	else delete out[route];
	return Object.keys(out).length ? out : undefined;
}

/** The edgeWaf.limits section, or undefined when no route has any. */
export function limitsForEdge(limits: EdgeLimits | undefined): EdgeLimits | undefined {
	if (!limits) return undefined;
	const out: EdgeLimits = {};
	for (const [route, l] of Object.entries(limits)) if (Object.keys(l).length) out[route] = l;
	return Object.keys(out).length ? out : undefined;
}

/**
 * Documented safe defaults for a route that sees ordinary API and form
 * traffic: used for limits virtual patching switches on (in monitor) when
 * Edge has not reported what the route really sees. Generous on purpose: a
 * monitor limit that fires on normal traffic only makes noise.
 */
export const EDGE_LIMIT_SAFE_DEFAULTS: Record<EdgeLimitKey, number> = {
	bodyBytes: 1 << 20,
	headerBytes: 64 << 10,
	headerCount: 100,
	queryLength: 8 << 10,
	params: 1000,
	fieldBytes: 64 << 10,
	jsonDepth: 64,
	jsonElements: 100_000,
	multipartParts: 100,
	decompressRatio: 100,
	xmlEntities: 0,
	bodyTime: 60,
};

/**
 * A body limit for a route from what Edge reported it sees: four times the
 * 99th percentile request body, rounded up to a power of two, never under
 * the safe default (1 MiB) and never over 64 MiB.
 */
export function bodyLimitFromP99(p99: number | null | undefined): number {
	const floor = EDGE_LIMIT_SAFE_DEFAULTS.bodyBytes;
	if (typeof p99 !== "number" || !Number.isFinite(p99) || p99 <= 0) return floor;
	let v = 1;
	while (v < p99 * 4 && v < 64 << 20) v *= 2;
	return Math.min(Math.max(v, floor), 64 << 20);
}
