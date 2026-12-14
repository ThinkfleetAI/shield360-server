/**
 * The live traffic map's shapes and constants, shared by the server module
 * (`organisation.ts`) and the page. Nothing here imports server code, so the
 * page can use it without pulling a database client into the browser.
 */

import type { TrafficTargetKind } from "./targets";

export const LIVE_WINDOWS = {
	"1m": 60,
	"5m": 300,
	"15m": 900,
	"1h": 3600,
	"6h": 21600,
	"24h": 86400,
	"7d": 604800,
} as const;
export type LiveWindow = keyof typeof LIVE_WINDOWS;

/**
 * How often the page refreshes each window. A week of traffic barely moves in
 * five seconds, and re-scanning it that often would load every project's
 * database for nothing.
 */
export const LIVE_POLL_MS: Record<LiveWindow, number> = {
	"1m": 5_000,
	"5m": 5_000,
	"15m": 5_000,
	"1h": 15_000,
	"6h": 30_000,
	"24h": 60_000,
	"7d": 300_000,
};

/** How long one project database may take to answer, by window. */
export function sourceTimeoutMs(windowSeconds: number): number {
	if (windowSeconds <= 3600) return 8_000;
	if (windowSeconds <= 86400) return 20_000;
	return 30_000;
}

export function isLiveWindow(value: unknown): value is LiveWindow {
	return typeof value === "string" && Object.prototype.hasOwnProperty.call(LIVE_WINDOWS, value);
}

/** Span targets, plus `service`: an AI app or site a computer used. */
export type LiveTargetKind = TrafficTargetKind | "service";
export const LIVE_TARGET_KINDS: LiveTargetKind[] = ["model", "tool", "database", "host", "service", "agent"];

/** The API host behind each provider key the collector's network observer reports. */
export const PROVIDER_API_HOSTS: Record<string, string> = {
	anthropic: "api.anthropic.com",
	openai: "api.openai.com",
	google: "generativelanguage.googleapis.com",
	xai: "api.x.ai",
	mistral: "api.mistral.ai",
	cohere: "api.cohere.com",
	groq: "api.groq.com",
	together: "api.together.xyz",
	deepseek: "api.deepseek.com",
	openrouter: "openrouter.ai",
};

// SHIELD: AI provider endpoints whose host name varies by account or region.
const AI_API_HOST_PATTERNS: Array<[RegExp, string]> = [
	[/\.openai\.azure\.com$/, "azure"],
	[/\.services\.ai\.azure\.com$/, "azure"],
	[/^bedrock-runtime(-fips)?\.[a-z0-9-]+\.amazonaws\.com$/, "bedrock"],
	[/^([a-z0-9-]+-)?aiplatform\.googleapis\.com$/, "vertex_ai"],
];

/**
 * The AI provider behind an API host, or "" when the host is not a known AI
 * provider's API. `api.openai.com` is an AI service, not just any host.
 */
export function aiProviderForHost(host: string): string {
	const h = (host || "").toLowerCase().trim();
	if (!h) return "";
	for (const [provider, apiHost] of Object.entries(PROVIDER_API_HOSTS)) if (apiHost === h) return provider;
	for (const [pattern, provider] of AI_API_HOST_PATTERNS) if (pattern.test(h)) return provider;
	return "";
}

/**
 * The kind a target is drawn and counted as. A call to a known AI provider's
 * API is an AI service, whether a span or the collector's network observer
 * saw it, so the map, its counters and its feed all agree.
 */
export function liveTargetKind(kind: LiveTargetKind, target: string): LiveTargetKind {
	return kind === "host" && aiProviderForHost(target) ? "service" : kind;
}

export type LiveOrigin = "agent" | "computer";

export interface LiveAgentNode {
	id: string;
	origin: LiveOrigin;
	/** Service name for an agent, host name for a computer. */
	service: string;
	environment: string;
	/** Computers only: the collector's enrolment id (empty when only a host name is known). */
	collectorId: string;
	/** Agents only: the key of its detail page. */
	agentKey: string;
	/** Computers only: `darwin`, `windows`, `linux` or empty when unknown. */
	os: string;
	userName: string;
	hostName: string;
	sourceId: string;
	projectId: string;
	projectName: string;
	isCurrentProject: boolean;
	calls: number;
	errors: number;
	cost: number;
	lastSeenMs: number;
}

export interface LiveTargetNode {
	id: string;
	kind: LiveTargetKind;
	target: string;
	provider: string;
	calls: number;
	errors: number;
	cost: number;
	lastSeenMs: number;
	folded?: number;
}

export interface LiveEdge {
	id: string;
	from: string;
	to: string;
	kind: LiveTargetKind;
	calls: number;
	errors: number;
	p50Ms: number;
	inputTokens: number;
	outputTokens: number;
	cost: number;
	/**
	 * Seconds of use, for browser time on an AI site. Browser time and network
	 * observations are not calls: their edges carry 0 calls, so the Calls
	 * counter, the map and the activity feed count the same calls.
	 */
	seconds: number;
	/** How the call was made: the coding tool, or the processes seen. */
	via: string[];
	lastSeenMs: number;
}

export interface LiveEvent {
	id: string;
	timestampMs: number;
	from: string;
	to: string;
	kind: LiveTargetKind;
	target: string;
	service: string;
	origin: LiveOrigin;
	projectName: string;
	spanName: string;
	error: boolean;
	isCurrentProject: boolean;
	spanId: string;
}

export interface OrganisationTraffic {
	generatedAt: string;
	window: LiveWindow;
	replay: boolean;
	includesComputers: boolean;
	/** `partial`: the map drew, but some of its detail (feed, fan-out, violations, computers) did not load in time. */
	sources: Array<{ id: string; projectName: string; environment: string; isCurrentProject: boolean; ok: boolean; partial: boolean }>;
	agents: LiveAgentNode[];
	targets: LiveTargetNode[];
	edges: LiveEdge[];
	events: LiveEvent[];
	/** More calls happened in the window than the replay carries. */
	eventsTruncated: boolean;
	/** Violations in the window, newest first, for the kinds the caller may see. */
	violations: LiveViolation[];
	/** Branches of the targets on the map, for fanning them out. */
	fanout: LiveFanoutNode[];
}

/** Which node of the live map to open, as the page names it. */
/** SHIELD: live drill-down — one counterpart an agent's or computer's calls are narrowed to ("Talks to" → Bash). */
export type LiveNodeVia = { kind: TrafficTargetKind; name: string };

export type LiveNodeRef =
	| { type: "agent"; sourceId: string; environment: string; service: string; via?: LiveNodeVia }
	| { type: "computer"; sourceId: string; collectorId: string; hostName: string; via?: LiveNodeVia }
	| { type: "target"; kind: LiveTargetKind; target: string };

export interface LiveNodeDetail {
	ref: LiveNodeRef;
	window: LiveWindow;
	bucketSeconds: number;
	summary: {
		calls: number;
		errors: number;
		traces: number;
		p50Ms: number;
		p95Ms: number;
		inputTokens: number;
		outputTokens: number;
		cost: number;
		firstSeenMs: number;
		lastSeenMs: number;
	};
	timeline: Array<{ t: number; calls: number; errors: number }>;
	/** What an agent or computer reached; or, for a target, who reached it. */
	counterparts: Array<{ kind: string; name: string; calls: number; errors: number; projectName: string }>;
	/** Calls by span name. */
	operations: Array<{ name: string; calls: number; errors: number; p50Ms: number }>;
	recent: Array<{
		timestampMs: number;
		name: string;
		counterpart: string;
		/** SHIELD: live drill-down — what the call acted on: a command, file, URL or route ("" when nothing says). */
		subject: string;
		durationMs: number;
		error: boolean;
		spanId: string;
		traceId: string;
		projectName: string;
		isCurrentProject: boolean;
	}>;
	/**
	 * The coding sessions behind an agent or computer in the window, newest
	 * first. Absent for a target, or for a role that can't view coding agents.
	 */
	sessions?: LiveNodeSession[];
	/** Some project database didn't answer for sessions, so the list may be short. */
	sessionsFailed?: boolean;
	/** Collector data, for a computer or an AI service/model it used. */
	collector?: {
		device?: { hostName: string; os: string; userName: string; collectorVersion: string; lastSeenMs: number };
		usage: Array<{ host: string; tool: string; model: string; calls: number; inputTokens: number; outputTokens: number }>;
		sites: Array<{ host: string; service: string; seconds: number }>;
		processes: Array<{ host: string; provider: string; processes: string[]; samples: number }>;
	};
	sources: Array<{ projectName: string; ok: boolean }>;
}

/** One coding session behind a node, as the Sessions tab lists it. */
export interface LiveNodeSession {
	sessionId: string;
	vendor: string;
	/** The person, only for a role that may view people; empty otherwise. */
	user: string;
	model: string;
	startedMs: number;
	lastSeenMs: number;
	durationMs: number;
	/** The session's latest outcome (`completed`, `abandoned_with_change`, …) or `unknown`. */
	outcome: string;
	cost: number;
	totalTokens: number;
	/** The span the Sessions tab opens for this session: its root, else its first span. */
	spanId: string;
	traceId: string;
	projectName: string;
	isCurrentProject: boolean;
}

/** Where a violation on the live map came from. */
export type LiveViolationSource = "sensitive_data" | "guard" | "injection" | "policy";

/**
 * One violation, drawn on the node (and connection) it happened on. Names and
 * categories only: never the value that matched.
 */
export interface LiveViolation {
	id: string;
	timestampMs: number;
	source: LiveViolationSource;
	/** What was found or broken: "credential", a policy's name, injection categories. */
	category: string;
	severity: string;
	/** What was done about it, when something was (block, redact, warn). */
	action: string;
	/** The agent or computer it happened on; empty when that cannot be told. */
	from: string;
	/** The connection it happened on, when known. */
	to: string;
	originName: string;
	projectName: string;
	isCurrentProject: boolean;
	spanId: string;
	/**
	 * SHIELD: live drill-down — the event a guard, injection or sequence-policy
	 * violation was recorded as, so it can be opened: "" for a finding on a span.
	 */
	eventId: string;
}

/**
 * A branch of a target: what inside it was used. Bash fans out into programs
 * and then commands, a file tool into folders and then files, a host into
 * routes, a database into operations and then tables.
 */
export interface LiveFanoutNode {
	id: string;
	parentId: string;
	/** 1 for a branch of a target, 2 for a branch of a branch. */
	level: 1 | 2;
	kind: LiveTargetKind;
	label: string;
	calls: number;
	errors: number;
}
