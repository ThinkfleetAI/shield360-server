// SHIELD: data lineage — the shapes, and the classification vocabulary.
//
// Lineage is derived, never collected: every flow is rebuilt at read time
// from records Shield360 already keeps for the environment (data gateway
// access records, MCP gateway tool calls, guard decisions from the browser
// extension, AI proxy, coding-agent hooks and SDK, and trace spans). A flow
// names where data came from, who used it and where it went, with the data
// classes and sensitive-data kinds involved, counts, first and last seen and
// what the controls did. It holds identifiers, classifications and counts —
// never a value, a prompt, an argument or a row.
//
// Kept free of server imports so the screens can use it too.

import { AI_GUARD_KINDS, type AiGuardKind } from "@/lib/platform/collector/ai-guard";
import { DATA_CLASSES, type DataClass } from "@/lib/platform/data-gateway/types";

/**
 * Where each flow was read from. SHIELD: dataset registry — "registry" flows
 * are declared by people (a registered dataset linked to an AI system), not
 * observed; they carry no events and are drawn as declared.
 */
export const LINEAGE_ORIGINS = ["data_gateway", "mcp_gateway", "guard", "traces", "registry"] as const;
/** The origins whose flows Shield360 observed. */
export const OBSERVED_ORIGINS = ["data_gateway", "mcp_gateway", "guard", "traces"] as const;
export type LineageOrigin = (typeof LINEAGE_ORIGINS)[number];

/** What a node stands for. The column it is drawn in follows from its role in a flow. */
export const NODE_TYPES = [
	// sources
	"dataset",
	// SHIELD: dataset registry — a dataset people registered (declared, not observed).
	"registered_dataset",
	"connected_system",
	"database",
	"channel",
	// consumers
	"agent",
	"app",
	"ai_tool",
	// SHIELD: dataset registry — an AI inventory asset a registered dataset feeds.
	"ai_system",
	// destinations
	"ai_service",
	"model",
	"mcp_tool",
	"output",
] as const;
export type LineageNodeType = (typeof NODE_TYPES)[number];

export const NODE_ROLES = ["source", "consumer", "destination"] as const;
export type LineageNodeRole = (typeof NODE_ROLES)[number];

export type LineageNodeRef = { type: LineageNodeType; name: string };

/** What the controls did with the data, in a reviewer's words. */
export const LINEAGE_OUTCOMES = ["allowed", "warned", "masked", "blocked", "error"] as const;
export type LineageOutcome = (typeof LINEAGE_OUTCOMES)[number];
export type OutcomeCounts = Record<LineageOutcome, number>;

export const emptyOutcomes = (): OutcomeCounts => ({ allowed: 0, warned: 0, masked: 0, blocked: 0, error: 0 });

export type LineageFlow = {
	/** Stable for the same origin, source, consumer and destination. */
	id: string;
	origin: LineageOrigin;
	/** Null where Shield360 does not observe where the data came from. */
	source: LineageNodeRef | null;
	consumer: LineageNodeRef;
	/** Null where Shield360 does not observe where the data went. */
	destination: LineageNodeRef | null;
	/** Data classes involved (data gateway fields, or the class of each kind found). */
	classes: DataClass[];
	/** Sensitive-data kinds a guard found, with how many events each was found in. */
	kinds: Record<string, number>;
	events: number;
	/** Rows returned to an agent (data gateway only). */
	rows: number;
	/** Distinct people behind the events (guard decisions only); a count, never names. */
	people: number;
	outcomes: OutcomeCounts;
	firstSeen: string;
	lastSeen: string;
	/** SHIELD: dataset registry — declared by people, not observed (registry flows only). */
	declared?: boolean;
	/** SHIELD: how the dataset feeds the system: trains, fine_tunes, evaluates, grounds or prompts. */
	usage?: string;
	/** SHIELD: lineage sources and dictionary tables (as node ids) the registered dataset corresponds to. */
	corresponds?: string[];
};

export type LineageNode = LineageNodeRef & {
	id: string;
	role: LineageNodeRole;
	events: number;
	flows: number;
	classes: DataClass[];
};

/** SHIELD: `declared` — every flow behind the line was declared in the dataset registry, none observed. */
export type LineageLink = { from: string; to: string; events: number; flows: number; sensitive: boolean; declared?: boolean };

export type LineageSummary = {
	flows: number;
	events: number;
	sources: number;
	consumers: number;
	destinations: number;
	outcomes: OutcomeCounts;
	/** Flows that carried at least one classified kind or a class other than public/internal. */
	sensitiveFlows: number;
	/** Events per classification (data class or sensitive-data kind). */
	byClassification: { key: string; family: "class" | "kind"; flows: number; events: number }[];
	byOrigin: Record<LineageOrigin, number>;
};

export type LineageFilters = {
	source?: string;
	consumer?: string;
	destination?: string;
	/** A data class, a sensitive-data kind, or "unclassified". */
	classification?: string;
	origin?: LineageOrigin;
};

export type LineageReport = {
	window: { start: string; end: string };
	filters: LineageFilters;
	flows: LineageFlow[];
	nodes: LineageNode[];
	links: LineageLink[];
	summary: LineageSummary;
	/** Every source, consumer and classification seen in the window, for the filter menus. */
	options: { sources: LineageNodeRef[]; consumers: LineageNodeRef[]; destinations: LineageNodeRef[]; classifications: string[] };
	/** More flows matched than the report holds; the busiest are kept. */
	truncated: boolean;
	/** Origins that could not be read; their flows are missing, not empty. */
	unavailable: LineageOrigin[];
};

export const LINEAGE_LIMITS = {
	/** Widest window a lineage read accepts. */
	maxWindowDays: 92,
	defaultWindowDays: 30,
	/** Aggregate rows read per origin. */
	rowsPerOrigin: 1000,
	/** Flows a report carries; the busiest are kept. */
	maxFlows: 500,
	/** Rows an export carries. */
	exportFlows: 5000,
	/** Access records read for one window. */
	accessRecords: 20_000,
	nameChars: 200,
	filterChars: 300,
} as const;

/** A sensitive-data kind as guards report it: lowercase words, nothing else. */
export const KIND_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
export const isKind = (value: unknown): value is string => typeof value === "string" && KIND_PATTERN.test(value);

/**
 * The data class each sensitive-data kind belongs to — the one vocabulary the
 * data dictionary and the guards share. A kind no rule names maps to no class
 * and is shown as itself.
 */
export const KIND_CLASS: Readonly<Record<AiGuardKind, DataClass>> = Object.freeze({
	api_key: "secret",
	private_key: "secret",
	password: "secret",
	connection_string: "secret",
	token: "secret",
	cloud_credential: "secret",
	ssn: "pii",
	email: "pii",
	phone: "pii",
	ip_address: "pii",
	payment_card: "financial",
	iban: "financial",
});

export function classOfKind(kind: string): DataClass | null {
	return (KIND_CLASS as Record<string, DataClass>)[kind] ?? null;
}

export const isGuardKind = (value: unknown): value is AiGuardKind =>
	typeof value === "string" && (AI_GUARD_KINDS as readonly string[]).includes(value);

const NOT_SENSITIVE: readonly DataClass[] = ["public", "internal"];

/** A flow is sensitive when it carried a kind, or a class beyond public and internal. */
export function isSensitive(flow: Pick<LineageFlow, "classes" | "kinds">): boolean {
	return Object.keys(flow.kinds).length > 0 || flow.classes.some((c) => !NOT_SENSITIVE.includes(c));
}

/** The id a node is drawn and filtered by. Built at run time, so it is never a literal. */
export function nodeId(ref: LineageNodeRef): string {
	return [ref.type, ref.name].join(":");
}

/** "type:name" back to a reference; null for anything malformed. */
export function parseNodeId(value: unknown): LineageNodeRef | null {
	if (typeof value !== "string" || value.length > LINEAGE_LIMITS.filterChars) return null;
	const at = value.indexOf(":");
	if (at < 1) return null;
	const type = value.slice(0, at);
	const name = value.slice(at + 1);
	if (!(NODE_TYPES as readonly string[]).includes(type) || !name) return null;
	return { type: type as LineageNodeType, name };
}

export const isDataClassKey = (value: unknown): value is DataClass =>
	typeof value === "string" && (DATA_CLASSES as readonly string[]).includes(value);

export const isOrigin = (value: unknown): value is LineageOrigin =>
	typeof value === "string" && (LINEAGE_ORIGINS as readonly string[]).includes(value);

/** Filters from query parameters, keeping only well-formed values. */
export function parseLineageFilters(params: URLSearchParams): LineageFilters {
	const out: LineageFilters = {};
	const source = parseNodeId(params.get("source"));
	if (source) out.source = nodeId(source);
	const consumer = parseNodeId(params.get("consumer"));
	if (consumer) out.consumer = nodeId(consumer);
	const destination = parseNodeId(params.get("destination"));
	if (destination) out.destination = nodeId(destination);
	const classification = params.get("classification");
	if (classification && (classification === "unclassified" || isDataClassKey(classification) || isKind(classification))) out.classification = classification;
	const origin = params.get("origin");
	if (isOrigin(origin)) out.origin = origin;
	return out;
}

export type LineageWindowResult = { ok: true; window: { start: Date; end: Date } } | { ok: false };

/**
 * The window from `period` (7d, 30d, 90d) or `from`/`to` (ISO dates), the
 * default when neither is given. Refuses a malformed or too-wide window
 * rather than quietly reading another one.
 */
export function parseLineageWindow(params: URLSearchParams, now: Date = new Date()): LineageWindowResult {
	const period = params.get("period");
	const from = params.get("from");
	const to = params.get("to");
	const day = 86_400_000;
	if (from || to) {
		if (!from || !to) return { ok: false };
		const start = new Date(from);
		const end = new Date(to);
		if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end) return { ok: false };
		if (end.getTime() - start.getTime() > LINEAGE_LIMITS.maxWindowDays * day) return { ok: false };
		return { ok: true, window: { start, end } };
	}
	if (period) {
		const m = /^(\d{1,2})d$/.exec(period);
		const days = m ? Number(m[1]) : NaN;
		if (!Number.isInteger(days) || days < 1 || days > LINEAGE_LIMITS.maxWindowDays) return { ok: false };
		return { ok: true, window: { start: new Date(now.getTime() - days * day), end: now } };
	}
	return { ok: true, window: { start: new Date(now.getTime() - LINEAGE_LIMITS.defaultWindowDays * day), end: now } };
}
