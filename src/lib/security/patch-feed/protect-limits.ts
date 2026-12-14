import { EDGE_LIMIT_BOUNDS, EDGE_LIMIT_KEYS, EDGE_LIMIT_MODES, effectiveRouteLimits, type EdgeLimit, type EdgeLimitKey, type EdgeLimits } from "@/lib/platform/edge/request-limits";
import { limitsModeOn, type LayerMode } from "./exposure";
import type { Plan } from "./protect";

// SHIELD: per-route request limits — the edge_limits layer of "Protect"
// (protect.ts says what the other layers do), planned without touching
// anything; protect-store.ts writes the plan to the Edge settings' limits,
// retire.ts puts it back. Pure.
//
// For an exposed denial-of-service CVE (generic.ts LIMIT_MAPPINGS) on an app
// served by Edge, each of the advisory's limits that is off on one of the
// app's Edge routes is switched on there: in monitor (automatic protection
// never asks for more), at the value someone set on the route if any, else at
// a value fitted to the route (edge-limits.ts suggestedLimit: the observed p99
// body, documented safe defaults for the rest). A limit already on is never
// lowered or changed; "block" (a person, with confirmBlock) only raises a
// monitor limit. Promotion never raises these (promote.ts promotes rule packs
// only). What each record changed is kept, so switching it off puts back
// exactly what was there, and only while the setting is still what it wrote.

/**
 * Per route and limit, what this record found (`before`: the route's own
 * setting, null when it had none) and what it wrote.
 */
export type LimitsPrevious = { routes: Record<string, Partial<Record<EdgeLimitKey, { before: EdgeLimit | null; wrote: EdgeLimit }>>> };

type Held = { before: EdgeLimit | null; wrote: EdgeLimit };

const isLimit = (v: unknown): v is EdgeLimit =>
	!!v && typeof v === "object" && typeof (v as EdgeLimit).value === "number" && (EDGE_LIMIT_MODES as readonly unknown[]).includes((v as EdgeLimit).mode);

export function limitsPreviousOf(raw: unknown): LimitsPrevious {
	const out: LimitsPrevious = { routes: {} };
	const routes = raw && typeof raw === "object" ? (raw as { routes?: unknown }).routes : null;
	if (!routes || typeof routes !== "object" || Array.isArray(routes)) return out;
	for (const [route, entry] of Object.entries(routes as Record<string, unknown>)) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		for (const [key, v] of Object.entries(entry as Record<string, unknown>)) {
			if (!(EDGE_LIMIT_KEYS as readonly string[]).includes(key) || !v || typeof v !== "object") continue;
			const { before, wrote } = v as { before?: unknown; wrote?: unknown };
			if (!isLimit(wrote)) continue;
			(out.routes[route] ??= {})[key as EdgeLimitKey] = { before: isLimit(before) ? { value: before.value, mode: before.mode } : null, wrote: { value: wrote.value, mode: wrote.mode } };
		}
	}
	return out;
}

const pairKey = (route: string, key: string) => `${route}\u0000${key}`;

function heldBy(raw: unknown): Map<string, Held> {
	const held = new Map<string, Held>();
	for (const [route, entry] of Object.entries(limitsPreviousOf(raw).routes)) for (const [key, v] of Object.entries(entry)) if (v) held.set(pairKey(route, key), v);
	return held;
}

/** The "route\0key" pairs the given records hold. */
export function limitsHeld(records: { previous: unknown }[]): Set<string> {
	const out = new Set<string>();
	for (const r of records) heldBy(r.previous).forEach((_, k) => out.add(k));
	return out;
}

export type LimitsState = {
	/** The advisory's limits (generic.ts LIMIT_MAPPINGS). */
	keys: EdgeLimitKey[];
	/** The app's Edge routes. */
	routes: string[];
	/** The settings' limits now (by route, "*" for every route). */
	limits: EdgeLimits;
	/** The value to set for a limit on a route that has none. */
	suggested: (route: string, key: EdgeLimitKey) => number;
	/** This screen's record for this advisory and app, while in force. */
	record: { mode: "monitor" | "block"; previous: unknown } | null;
	/** Other edge_limits records in force (any app: two apps may share a route). */
	others: { previous: unknown }[];
};

export type LimitsWrite = { limits: EdgeLimits };

const copyLimits = (l: EdgeLimits): EdgeLimits => Object.fromEntries(Object.entries(l).map(([r, v]) => [r, { ...v }]));
const sameLimit = (a: EdgeLimit | undefined | null, b: EdgeLimit | undefined | null) => !!a && !!b && a.value === b.value && a.mode === b.mode;

/** What the app's limits do: the weakest of the advisory's limits on any of its routes. */
export const limitsModeOf = (keys: EdgeLimitKey[], routes: string[], limits: EdgeLimits): LayerMode => limitsModeOn(keys, routes, (route) => effectiveRouteLimits(limits, route));

/** The limits to write for an app, or why not (see the top of this file). */
export function planEdgeLimits(state: LimitsState, mode: LayerMode, confirmBlock: boolean): Plan<LimitsWrite> {
	if (!state.keys.length) return { kind: "refuse", reason: "no_class" };
	if (mode === "off") return planEdgeLimitsOff(state, new Set());
	if (!state.routes.length) return { kind: "refuse", reason: "not_behind_edge" };
	const want: "monitor" | "block" = mode === "block" ? "block" : "monitor";
	const mine = limitsPreviousOf(state.record?.previous);
	const held = new Map<string, Held>();
	for (const o of state.others) heldBy(o.previous).forEach((v, k) => held.has(k) || held.set(k, v));
	const next = copyLimits(state.limits);
	const previous: LimitsPrevious = { routes: Object.fromEntries(Object.entries(mine.routes).map(([r, v]) => [r, { ...v }])) };
	let writes = false;
	let joined = false;
	for (const route of state.routes) {
		for (const key of state.keys) {
			const eff = effectiveRouteLimits(next, route)[key];
			const own = next[route]?.[key] ?? null;
			const ours = mine.routes[route]?.[key];
			const other = held.get(pairKey(route, key));
			if (eff && eff.mode !== "off") {
				// On already: left alone, unless block raises a monitor limit or this record steps its own block back.
				const raise = want === "block" && eff.mode === "monitor";
				const lowerOwn = !!ours && want === "monitor" && eff.mode === "block" && sameLimit(own, ours.wrote);
				if (!raise && !lowerOwn) {
					if (!ours && other) {
						(previous.routes[route] ??= {})[key] = other;
						joined = true;
					}
					continue;
				}
				const wrote: EdgeLimit = { value: eff.value, mode: want };
				(next[route] ??= {})[key] = wrote;
				(previous.routes[route] ??= {})[key] = { before: ours ? ours.before : (other?.before ?? own), wrote };
				writes = true;
				continue;
			}
			const b = EDGE_LIMIT_BOUNDS[key];
			const value = Math.min(Math.max(own?.value ?? state.suggested(route, key), b.min), b.max);
			const wrote: EdgeLimit = { value, mode: want };
			(next[route] ??= {})[key] = wrote;
			(previous.routes[route] ??= {})[key] = { before: ours ? ours.before : own, wrote };
			writes = true;
		}
	}
	if (!writes) {
		const now = limitsModeOf(state.keys, state.routes, state.limits);
		const recordChanges = !state.record || state.record.mode !== want || JSON.stringify(previous) !== JSON.stringify(mine);
		if (!joined || !recordChanges) return { kind: "none", mode: now };
		// Nothing to write in the settings; only the record (limitsWriteChanges is false).
		return { kind: "write", write: { limits: copyLimits(state.limits) }, mode: now, record: { mode: want, previous } };
	}
	if (want === "block" && !confirmBlock) return { kind: "refuse", reason: "confirm_block" };
	return { kind: "write", write: { limits: next }, mode: limitsModeOf(state.keys, state.routes, next), record: { mode: want, previous } };
}

/** Whether a limits write changes the settings (a record joining limits another record set writes none). */
export const limitsWriteChanges = (limits: EdgeLimits, write: LimitsWrite) => JSON.stringify(limits) !== JSON.stringify(write.limits);

/**
 * Limits off (by hand or on retire): each limit this record set goes back to
 * the route's own setting before (none: removed), only while it is still what
 * the record wrote, and not while another record in force (`others`) or
 * `stillNeeded` ("route\0key") holds it.
 */
export function planEdgeLimitsOff(state: Pick<LimitsState, "keys" | "routes" | "limits" | "record" | "others">, stillNeeded: Set<string>): Plan<LimitsWrite> {
	if (!state.record) return { kind: "refuse", reason: "not_flow_enabled" };
	const prev = limitsPreviousOf(state.record.previous);
	const othersHold = limitsHeld(state.others);
	const next = copyLimits(state.limits);
	let changed = false;
	for (const [route, entry] of Object.entries(prev.routes)) {
		for (const [key, v] of Object.entries(entry) as [EdgeLimitKey, Held][]) {
			const k = pairKey(route, key);
			if (stillNeeded.has(k) || othersHold.has(k)) continue;
			if (!sameLimit(next[route]?.[key], v.wrote)) continue;
			if (v.before) next[route][key] = v.before;
			else {
				delete next[route][key];
				if (!Object.keys(next[route]).length) delete next[route];
			}
			changed = true;
		}
	}
	const mode = limitsModeOf(state.keys, state.routes, next);
	if (!changed) return { kind: "none", mode };
	return { kind: "write", write: { limits: next }, mode, record: "retire" };
}

/** A record's changes for the audit log: "route:key=value/mode,…" (sizes and modes only). */
export function describeLimits(previous: unknown): string {
	return Object.entries(limitsPreviousOf(previous).routes)
		.flatMap(([route, entry]) => Object.entries(entry).map(([key, v]) => `${route}:${key}=${v!.wrote.value}/${v!.wrote.mode}`))
		.join(",")
		.slice(0, 1000);
}
