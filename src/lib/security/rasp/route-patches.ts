import { createHash } from "crypto";
import type { RaspRoutePatch } from "./types";

// SHIELD: RASP decision queue — virtual patches scoped to one route.
//
// A reviewer who cannot fix the code yet can patch the route: a virtual patch
// (sdk/rasp/README.md "Virtual patches") that matches the route's path and
// the methods it was attacked with, and, when markers are given, only
// requests holding one of them. The patch is data in the app's settings, so
// it reaches the SDKs in the signed config like every built-in patch; its
// `action` is block and the `virtual_patch` mode still caps it.
//
// Why a patch cannot block on its own: in every SDK a rule's `action` only
// lowers the attack type's mode, never raises it (sdk/rasp/README.md "Virtual
// patches": "`action`: the most the rule does; the `virtual_patch` mode caps
// it"; sdk/typescript/src/rasp/engine.ts handleFinding). So a route patch
// blocks only while the app's `virtual_patch` mode is block, and raising that
// mode makes the built-in advisory patches block too. The queue therefore
// raises it only when the reviewer opts in (`enforce`, off by default, with a
// warning), and undo lowers it only once no other decision relies on it.
//
// Pure: the settings reader (settings.ts) checks stored patches here, and the
// queue (queue.ts) builds new ones.

/** Route patches per app; the signed config stays small. */
export const MAX_ROUTE_PATCHES = 32;
/** Markers per patch, and the longest one. */
export const MAX_PATCH_MARKERS = 10;
export const MAX_PATCH_MARKER_LENGTH = 128;
/** Methods per patch (the queue offers those the route was attacked with). */
export const MAX_PATCH_METHODS = 4;

const PATCH_ID = /^vp\.route\.[a-f0-9]{12}$/;
const METHOD = /^[A-Z]{3,10}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
// Characters a regular expression gives a meaning; everything else in a route is literal.
const REGEX_META = /[\\^$.|?*+()[\]{}]/g;

/** Whether a route segment is a placeholder: `:id`, `{id}`, `[id]`, `[...slug]`, `*`, `*rest`. */
function segmentPattern(segment: string): string {
	if (/^\*/.test(segment) || /^\[\.\.\.[^\]]*\]$/.test(segment) || /^\[\[\.\.\.[^\]]*\]\]$/.test(segment)) return ".*";
	if (/^:[A-Za-z_]/.test(segment) || /^\{[^}]*\}$/.test(segment) || /^\[[^\]]+\]$/.test(segment)) return "[^/]+";
	return segment.replace(REGEX_META, "\\$&");
}

/**
 * The path regex of a route template, anchored: `/api/orders/:id` becomes
 * `^/api/orders/[^/]+/?$`. No backreferences or lookaround (the contract
 * refuses them), so every SDK's engine reads it the same way.
 */
export function routePathPattern(route: string): string {
	const path = route.split("?")[0].replace(/\/+$/, "") || "/";
	if (path === "/") return "^/$";
	const segments = path.split("/").slice(1).map(segmentPattern);
	return `^/${segments.join("/")}/?$`;
}

/**
 * A patch's id: stable for the app, route, methods and markers, so the same
 * patch twice adds nothing, and one with other markers is a patch of its own.
 */
export function routePatchId(app: string, route: string, methods: string[], markers: string[] = []): string {
	const digest = createHash("sha256").update(JSON.stringify([app, route, [...methods].sort(), [...markers].sort()])).digest("hex");
	return `vp.route.${digest.slice(0, 12)}`;
}

/** Checked markers, or null when one is not acceptable. */
export function patchMarkers(raw: unknown): string[] | null {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw) || raw.length > MAX_PATCH_MARKERS) return null;
	const out: string[] = [];
	for (const item of raw) {
		if (typeof item !== "string") return null;
		const value = item.trim();
		if (!value) continue;
		if (value.length > MAX_PATCH_MARKER_LENGTH || CONTROL.test(value)) return null;
		if (!out.includes(value)) out.push(value);
	}
	return out;
}

/** Checked methods (upper-cased), or null when one is not a method. */
export function patchMethods(raw: unknown): string[] | null {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw) || raw.length > MAX_PATCH_METHODS) return null;
	const out: string[] = [];
	for (const item of raw) {
		if (typeof item !== "string") return null;
		const value = item.trim().toUpperCase();
		if (!value) continue;
		if (!METHOD.test(value)) return null;
		if (!out.includes(value)) out.push(value);
	}
	return out;
}

export function buildRoutePatch(input: { app: string; route: string; methods: string[]; markers: string[]; title: string }): RaspRoutePatch {
	const match: RaspRoutePatch["match"] = [];
	if (input.methods.length) match.push({ target: "method", op: "equals", values: [...input.methods] });
	match.push({ target: "path", op: "regex", value: routePathPattern(input.route) });
	if (input.markers.length) match.push({ target: "request", op: "contains_any", values: [...input.markers], ignoreCase: true });
	return {
		id: routePatchId(input.app, input.route, input.methods, input.markers),
		title: input.title.slice(0, 200),
		cves: [],
		severity: "high",
		example: false,
		action: "block",
		match,
	};
}

/** Stored patches, each re-checked; anything malformed is dropped, never sent. */
export function storedRoutePatches(raw: unknown): RaspRoutePatch[] {
	if (!Array.isArray(raw)) return [];
	const out: RaspRoutePatch[] = [];
	for (const item of raw) {
		if (out.length >= MAX_ROUTE_PATCHES) break;
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const p = item as Record<string, unknown>;
		if (typeof p.id !== "string" || !PATCH_ID.test(p.id) || out.some((o) => o.id === p.id)) continue;
		if (!Array.isArray(p.match) || !p.match.length) continue;
		const match: RaspRoutePatch["match"] = [];
		let ok = true;
		for (const c of p.match as Record<string, unknown>[]) {
			if (c?.target === "method" && c.op === "equals") {
				const methods = patchMethods(c.values);
				if (!methods?.length) ok = false;
				else match.push({ target: "method", op: "equals", values: methods });
			} else if (c?.target === "path" && c.op === "regex" && typeof c.value === "string" && c.value.startsWith("^/") && c.value.length <= 1024) {
				match.push({ target: "path", op: "regex", value: c.value });
			} else if (c?.target === "request" && c.op === "contains_any") {
				const markers = patchMarkers(c.values);
				if (!markers?.length) ok = false;
				else match.push({ target: "request", op: "contains_any", values: markers, ignoreCase: true });
			} else {
				ok = false;
			}
		}
		if (!ok || !match.some((c) => c.target === "path")) continue;
		out.push({ id: p.id, title: typeof p.title === "string" ? p.title.slice(0, 200) : p.id, cves: [], severity: "high", example: false, action: "block", match });
	}
	return out;
}
