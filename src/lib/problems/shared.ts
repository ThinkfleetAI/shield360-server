// SHIELD: problems — types and limits the screens share with the server.
// Nothing here reaches a database, the network or a secret: safe in the browser.
//
// A problem is the signals of one underlying fault in a time window, joined
// over the service map. Its root cause is chosen by a fixed rule (group.ts),
// never by a model; Rex only explains the result afterwards, on request.

import type { MapNodeKind } from "@/lib/apm/shared";

/**
 * What can be a signal. SHIELD: `slo_burn` comes from the SLO module, which
 * registers its source (lib/slo/problem-source.ts) and its signals group like
 * any other.
 */
export const PROBLEM_SIGNAL_TYPES = ["alert", "anomaly", "error_jump", "dependency_errors", "slo_burn", "uptime", "detection"] as const;
export type ProblemSignalType = (typeof PROBLEM_SIGNAL_TYPES)[number];

export type ProblemSeverity = "info" | "warning" | "critical";
export const SEVERITY_RANK: Record<ProblemSeverity, number> = { info: 0, warning: 1, critical: 2 };
export const severityOf = (v: unknown): ProblemSeverity => (v === "critical" || v === "info" ? v : "warning");

export const worstSeverity = (list: ProblemSeverity[]): ProblemSeverity => list.reduce<ProblemSeverity>((w, s) => (SEVERITY_RANK[s] > SEVERITY_RANK[w] ? s : w), "info");

export const PROBLEM_STATUSES = ["open", "closed"] as const;
export type ProblemStatus = (typeof PROBLEM_STATUSES)[number];
export type ProblemStatusFilter = ProblemStatus | "all";
export const isProblemStatusFilter = (v: unknown): v is ProblemStatusFilter => v === "open" || v === "closed" || v === "all";

/** One signal, placed on a node of the service map. */
export type ProblemSignal = {
	type: ProblemSignalType;
	/** The signal's own id in its source (an alert id, a finding id, a monitor id, a service name). */
	sourceId: string;
	/** The node it is about: `service:<name>`, `database:<system>`, ... */
	node: string;
	severity: ProblemSeverity;
	/** A short, non-secret label: an alert title, a signal name, a monitor name. */
	title: string;
	/** Epoch ms: when it started (fired, first seen, first bad minute). */
	startedAt: number;
	/** Epoch ms: when it was last seen. */
	lastAt: number;
	/** The measured value, when there is one (an error rate, an anomaly's value). */
	value?: number;
	/** Where it is worked (its own page). */
	link?: string;
};

export type SignalKey = string;
export const signalKey = (s: Pick<ProblemSignal, "type" | "sourceId">): SignalKey => `${s.type}:${s.sourceId}`;

/** A change that may explain the root's start: a release or a flag/setting change. */
export type ProblemChange = { kind: "deploy" | "flag" | "config"; label: string; at: string; minutesBefore: number; sameEntity: boolean };

export type ProblemErrorGroup = { operation: string; type: string; message: string | null; count: number; traceId: string; spanId: string };

export type RootCause = {
	node: string;
	label: string;
	kind: MapNodeKind;
	/** Which rule picked it, as a key the page explains. */
	rule: "deepest_first" | "only_node" | "cycle_first";
	/** Epoch ms: when its degradation started (its earliest signal). */
	startedAt: number;
	/** The node's numbers in the window, when traced. */
	metrics: { requests: number | null; errorRate: number | null; p95: number | null };
	/** Its signals' types, for the card. */
	signalTypes: ProblemSignalType[];
	/** Other nodes that could have been the root, and why they were not. */
	alternatives: { node: string; label: string; startedAt: number; reason: "calls_affected" | "started_later" | "tie_break" }[];
	topErrors: ProblemErrorGroup[];
	change: ProblemChange | null;
	/** An app page key for a service root. */
	agentKey?: string;
};

export type BlastNode = { node: string; label: string; kind: MapNodeKind; affected: boolean; requests: number | null; errorRate: number | null; depth: number; agentKey?: string };

export type BlastRadius = {
	/** Everything that calls the root, directly or through others (bounded). */
	nodes: BlastNode[];
	/** Calls into the root in the window, and how many of them failed. */
	requests: number;
	failedRequests: number;
};

export type ProblemGraph = {
	nodes: { id: string; label: string; kind: MapNodeKind; affected: boolean; root: boolean }[];
	edges: { source: string; target: string; requests: number; errorRate: number }[];
};

export type ProblemView = {
	id: string;
	status: ProblemStatus;
	title: string;
	severity: ProblemSeverity;
	rootNode: string;
	rootLabel: string;
	signalCount: number;
	/** The nodes its signals are on (capped), for the map's outlines. */
	affectedNodes: string[];
	affectedServices: number;
	failedRequests: number;
	incidentId: string | null;
	startedAt: string;
	lastSignalAt: string;
	closedAt: string | null;
	acknowledgedAt: string | null;
	acknowledgedByEmail: string | null;
};

export type ProblemDetailView = ProblemView & {
	rootCause: RootCause | null;
	blastRadius: BlastRadius;
	signals: ProblemSignal[];
	graph: ProblemGraph;
	/** The incident, when one gathered its alerts. */
	incident: { id: string; title: string; status: string } | null;
	summary: { text: string; model: string | null; at: string } | null;
	canManage: boolean;
};

export type ProblemList = { items: ProblemView[]; counts: { open: number; critical: number; acknowledged: number; closed: number } };

export const PROBLEM_LIMITS = {
	/** Signals considered: started at most this long ago (or still firing). */
	lookbackMs: 60 * 60_000,
	/** Two neighbouring nodes join when their degradations started at most this far apart. */
	joinGapMs: 15 * 60_000,
	/** A problem closes once no signal of it has been seen for this long. */
	closeAfterMs: 15 * 60_000,
	/** Signals kept on one problem. */
	maxSignals: 100,
	/** Nodes kept in a problem's mini map and blast radius. */
	maxGraphNodes: 40,
	/** Callers followed from the root. */
	maxBlastDepth: 6,
	/** Projects grouped per scheduled tick. */
	maxProjectsPerTick: 25,
	/** Signals read per source per project. */
	maxSignalsPerSource: 200,
	/** An error rate counts as a jump at this rate or above, at least this many times the baseline. */
	errorJumpMinRate: 0.05,
	errorJumpFactor: 2,
	errorJumpMinRequests: 20,
	/** A dependency (database, host, AI provider, MCP server) with this error rate over at least this many calls is a signal. */
	dependencyMinRate: 0.05,
	dependencyMinCalls: 20,
	/** The list page reads at most this many problems. */
	maxList: 200,
} as const;

export const PROBLEM_ID = /^[A-Za-z0-9_-]{1,64}$/;
