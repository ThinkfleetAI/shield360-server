// SHIELD: saved views — what a saved view may hold. Pure and client-safe.
//
// A view keeps the explorer's own filters and its range, nothing else: the
// page's locked scope (an app's service names and version) is the page's, so
// a view applies the same on the Telemetry hub and on any app's tab. Every
// value is checked and bounded on save; the list routes check them again on
// use, as they do for filters typed by hand.

// SHIELD: shared filter bar — a view keeps the bar's clauses, checked as strictly as a route does.
import { parseFilterClauses } from "@/lib/platform/filter-query/model";

export const SAVED_VIEW_SIGNALS = ["logs", "traces"] as const;
export type SavedViewSignal = (typeof SAVED_VIEW_SIGNALS)[number];
export const isSavedViewSignal = (v: unknown): v is SavedViewSignal => typeof v === "string" && (SAVED_VIEW_SIGNALS as readonly string[]).includes(v);

export const MAX_SAVED_VIEW_NAME = 80;
export const MAX_SAVED_VIEWS_PER_PERSON = 50;

const RANGES = ["24H", "7D", "1M", "3M", "CUSTOM"] as const;
const LIST_KEYS = [
	"providers", "models", "traceTypes", "applicationNames", "spanNames", "environments", "services", "severities",
	"metricNames", "metricTypes", "traceIds", "spanIds", "logSources", "statuses", "generationHealth",
] as const;
const ATTRIBUTE_TYPES = ["SpanAttributes", "ResourceAttributes", "LogAttributes", "ScopeAttributes", "Attributes", "Field"];
const MAX_LIST = 50;
const MAX_TEXT = 256;
const MAX_VALUE = 1024;
const MAX_CUSTOM = 20;

export type SavedViewFilters = {
	selectedConfig: Record<string, unknown>;
	timeLimit: { type: (typeof RANGES)[number]; start?: string; end?: string };
};

export type SavedView = { id: string; name: string; shared: boolean; mine: boolean; filters: SavedViewFilters; updatedAt: string };

const text = (v: unknown, max = MAX_TEXT): v is string => typeof v === "string" && v.length <= max;

/** The filters to keep, or null when anything in them is not a filter. */
export function sanitizeSavedViewFilters(raw: unknown): SavedViewFilters | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const { selectedConfig = {}, timeLimit } = raw as Record<string, unknown>;
	if (!selectedConfig || typeof selectedConfig !== "object" || Array.isArray(selectedConfig)) return null;
	const cfg = selectedConfig as Record<string, unknown>;
	const out: Record<string, unknown> = {};
	for (const key of LIST_KEYS) {
		const v = cfg[key];
		if (v === undefined) continue;
		if (!Array.isArray(v) || v.length > MAX_LIST || !v.every((x) => text(x))) return null;
		if (v.length) out[key] = v;
	}
	if (cfg.search !== undefined && cfg.search !== "") {
		if (!text(cfg.search)) return null;
		out.search = cfg.search;
	}
	if (cfg.customFilters !== undefined) {
		const list = cfg.customFilters;
		if (!Array.isArray(list) || list.length > MAX_CUSTOM) return null;
		for (const f of list) {
			if (!f || typeof f !== "object" || !ATTRIBUTE_TYPES.includes((f as any).attributeType) || !text((f as any).key) || !(f as any).key || !text((f as any).value, MAX_VALUE)) return null;
		}
		if (list.length) out.customFilters = list.map((f: any) => ({ attributeType: f.attributeType, key: f.key, value: f.value }));
	}
	if (cfg.filterClauses !== undefined) {
		const parsed = parseFilterClauses(cfg.filterClauses);
		if (!parsed.ok) return null;
		if (parsed.clauses.length) out.filterClauses = parsed.clauses;
	}
	if (cfg.agentLoop !== undefined) {
		if (typeof cfg.agentLoop !== "boolean") return null;
		if (cfg.agentLoop) out.agentLoop = true;
	}
	if (cfg.maxCost !== undefined) {
		if (typeof cfg.maxCost !== "number" || !Number.isFinite(cfg.maxCost) || cfg.maxCost < 0) return null;
		out.maxCost = cfg.maxCost;
	}
	if (cfg.durationMs !== undefined) {
		const d = cfg.durationMs as Record<string, unknown>;
		if (!d || typeof d !== "object") return null;
		const bound: Record<string, number> = {};
		for (const k of ["minMs", "maxMs"]) {
			if (d[k] === undefined) continue;
			if (typeof d[k] !== "number" || !Number.isFinite(d[k] as number) || (d[k] as number) < 0) return null;
			bound[k] = d[k] as number;
		}
		if (Object.keys(bound).length) out.durationMs = bound;
	}

	const t = (timeLimit || {}) as Record<string, unknown>;
	if (!RANGES.includes(t.type as never)) return null;
	const range: SavedViewFilters["timeLimit"] = { type: t.type as SavedViewFilters["timeLimit"]["type"] };
	if (range.type === "CUSTOM") {
		const start = new Date(String(t.start ?? ""));
		const end = new Date(String(t.end ?? ""));
		if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end) return null;
		range.start = start.toISOString();
		range.end = end.toISOString();
	}
	return { selectedConfig: out, timeLimit: range };
}

/** A view's name, trimmed, or null when it is empty or too long. */
export function savedViewName(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const name = raw.trim().replace(/\s+/g, " ");
	return name && name.length <= MAX_SAVED_VIEW_NAME ? name : null;
}

/** Keys of the page's locked scope, kept when a view is applied. */
export const PAGE_SCOPE_KEYS = ["serviceNames", "versionFilter"] as const;
