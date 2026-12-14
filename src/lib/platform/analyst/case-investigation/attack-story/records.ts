import { isoOfClickHouse } from "@/lib/security/event-replay/shared";
import type { StoryRecordKind } from "./types";

// SHIELD: AI attack story — the records a story is built from, as read. Pure.
//
// Each record is metadata only: methods, route templates, the first path
// segment Edge reports, status codes, rule ids and attack categories, service
// and span names, database systems and operations, tool and model names,
// token counts and costs. Never a request value, a query, a prompt or a body:
// none of the reads select one.

type Row = Record<string, unknown>;
const str = (v: unknown, max = 200) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v)).slice(0, max);
const num = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
};
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => str(x, 120)) : []);
const ms = (durationNs: unknown) => Math.round(num(durationNs) / 1e4) / 100;
/** A trace or span id as stored: hex. Anything else is dropped. */
const hex = (v: unknown) => {
	const s = str(v, 64).toLowerCase();
	return /^[a-f0-9]{8,64}$/.test(s) ? s : "";
};
const EVENT_ID = /^[a-f0-9]{32}$/;

export type RequestRecord = {
	kind: "request";
	ref: string;
	at: string;
	traceId: string;
	spanId: string;
	service: string;
	method: string;
	route: string;
	path: string;
	status: number;
	durationMs: number;
	/** Edge answered it itself (blocked, challenged, rate limited): the app never saw it. */
	answered: boolean;
	clientKind: string;
	country: string;
	agentKey: boolean;
	edgeRules: string[];
	edgeDecisions: string[];
	attacks: string[];
	aiUsd: number;
	aiTokens: number;
};

export type SpanRecord = {
	kind: "span";
	ref: string;
	at: string;
	traceId: string;
	spanId: string;
	service: string;
	name: string;
	server: boolean;
	durationMs: number;
	error: boolean;
	dbSystem: string;
	dbOperation: string;
	aiOperation: string;
	tool: string;
	mcpMethod: string;
	mcpServer: string;
	agentName: string;
	agentKey: boolean;
	model: string;
	aiTokens: number;
	aiUsd: number;
};

export type RaspRecord = { kind: "rasp"; ref: string; at: string; traceId: string; app: string; attack: string; rule: string; decision: string; sink: string; route: string; method: string; count: number };

export type AiSecurityRecord = { kind: "ai_security"; ref: string; at: string; traceId: string; app: string; check: string; finding: string; action: string; tool: string; server: string; count: number };

export type ActionRecord = { kind: "response_action"; ref: string; at: string; outcome: string; intended: string; trigger: string; decidedBy: string; ruleName: string };

export type DetectionRecord = { kind: "detection"; ref: string; at: string; title: string; severity: string; count: number };

/**
 * SHIELD: investigation — one host agent detection (the OS layer): what the
 * host saw, on which host, by which process, and what the host did. Labels
 * only, as the agent sends them: never a command line or file contents. The
 * remote side is masked to its network before it is kept here.
 */
export type HostRecord = {
	kind: "host";
	ref: string;
	at: string;
	hostAgentId: string;
	host: string;
	/** The detection kind (shell_from_web, reverse_shell, …). */
	detection: string;
	severity: string;
	confidence: number;
	process: string;
	pid: number;
	start: number;
	podUid: string;
	/** The remote side's network (/24, /48), or "". */
	remote: string;
	remotePort: number;
	file: string;
	/** What the host did (kill, freeze, block_ip, none) and how it went. */
	action: string;
	actionStatus: string;
	/** How it was joined to the client: peer (it reached the host directly) or edge (Edge's request). */
	via: string;
	status: string;
};

export type StoryRecord = RequestRecord | SpanRecord | RaspRecord | AiSecurityRecord | ActionRecord | DetectionRecord | HostRecord;

/** The host detection row as read (prisma.hostDetection plus its host's name). */
export type HostDetectionRow = {
	id: string;
	hostAgentId: string;
	hostname?: string | null;
	kind: string;
	severity: string;
	confidence: number;
	at: Date | string;
	status?: string | null;
	process?: unknown;
	remote?: string | null;
	remotePort?: number | null;
	file?: string | null;
	action?: unknown;
	clientVia?: string | null;
};

const HOST_ID = /^[A-Za-z0-9_-]{1,64}$/;
const LABEL = /^[A-Za-z0-9 _.,:;@%+=/()\[\]#~-]*$/;
const label = (v: unknown, max: number) => {
	const s = str(v, max);
	return LABEL.test(s) ? s : "";
};

/** A host detection as a story record. `mask` turns the remote address into its network. */
export function toHostRecord(r: HostDetectionRow, mask: (address: string) => string): HostRecord | null {
	const at = r.at instanceof Date ? r.at.toISOString() : isoOfClickHouse(r.at) || (Number.isFinite(Date.parse(String(r.at))) ? new Date(String(r.at)).toISOString() : "");
	if (!HOST_ID.test(str(r.id, 64)) || !HOST_ID.test(str(r.hostAgentId, 64)) || !at) return null;
	const p = (r.process && typeof r.process === "object" && !Array.isArray(r.process) ? r.process : {}) as Record<string, unknown>;
	const a = (r.action && typeof r.action === "object" && !Array.isArray(r.action) ? r.action : {}) as Record<string, unknown>;
	return {
		kind: "host",
		ref: `host:${r.id}`,
		at,
		hostAgentId: r.hostAgentId,
		host: label(r.hostname, 120),
		detection: label(r.kind, 40),
		severity: label(r.severity, 10),
		confidence: Math.max(0, Math.min(1, num(r.confidence))),
		process: label(p.name, 64),
		pid: Math.max(0, Math.floor(num(p.pid))),
		start: Math.max(0, Math.floor(num(p.start))),
		podUid: label(p.podUid, 40),
		remote: r.remote ? mask(str(r.remote, 64)) : "",
		remotePort: Math.max(0, Math.floor(num(r.remotePort))),
		file: label(r.file, 200),
		action: label(a.kind, 20),
		actionStatus: label(a.status, 20),
		via: r.clientVia === "peer" || r.clientVia === "edge" ? r.clientVia : "",
		status: r.status === "resolved" ? "resolved" : "open",
	};
}

/** What a host did that stopped the activity: a process killed or frozen, an address blocked, a pod quarantined. */
export const hostStopped = (r: HostRecord) => r.actionStatus === "applied" && ["kill", "freeze", "block_ip", "quarantine_pod"].includes(r.action);

/** An Edge client as the clients read groups it. */
export type ClientRow = {
	/** The full address where Edge reported one, else the network. */
	client: string;
	network: string;
	byAddress: boolean;
	requests: number;
	notFound: number;
	authFailures: number;
	waf: number;
	edgeEvents: number;
	kind: string;
	country: string;
	score: number;
};

export function toClientRow(r: Row): ClientRow {
	const client = str(r.client, 64);
	const network = str(r.network, 64);
	const waf = num(r.waf);
	const edgeEvents = num(r.edge_events);
	const authFailures = num(r.auth_failures);
	const notFound = num(r.not_found);
	return {
		client,
		network,
		byAddress: !!client && client !== network && !client.includes("/"),
		requests: num(r.requests),
		notFound,
		authFailures,
		waf,
		edgeEvents,
		kind: str(r.kind, 32),
		country: str(r.country, 8),
		score: waf * 5 + edgeEvents * 2 + authFailures + num(r.paths_404),
	};
}

export function toRequestRecord(r: Row): RequestRecord | null {
	const traceId = hex(r.trace_id);
	const spanId = hex(r.span_id);
	const at = isoOfClickHouse(r.time);
	if (!traceId || !spanId || !at) return null;
	const attacks = Array.from(new Set(strings(r.edge_attacks).flatMap((a) => a.split(/[\s,]+/)).filter((a) => /^[a-z0-9_.-]{1,32}$/.test(a))));
	return {
		kind: "request",
		ref: `request:${traceId}:${spanId}`,
		at,
		traceId,
		spanId,
		service: str(r.service, 120),
		method: str(r.method, 10),
		route: str(r.route, 160),
		path: str(r.path, 80),
		status: num(r.status),
		durationMs: ms(r.duration),
		answered: str(r.answered) === "true",
		clientKind: str(r.client_kind, 32),
		country: str(r.country, 8),
		agentKey: str(r.agent_key, 64) !== "",
		edgeRules: strings(r.edge_rules).filter(Boolean),
		edgeDecisions: strings(r.edge_decisions),
		attacks,
		aiUsd: num(r.ai_cost),
		aiTokens: num(r.ai_tokens),
	};
}

export function toSpanRecord(r: Row): SpanRecord | null {
	const traceId = hex(r.trace_id);
	const spanId = hex(r.span_id);
	const at = isoOfClickHouse(r.time);
	if (!traceId || !spanId || !at) return null;
	const kind = str(r.span_kind, 32);
	const status = str(r.status_code, 32);
	return {
		kind: "span",
		ref: `span:${traceId}:${spanId}`,
		at,
		traceId,
		spanId,
		service: str(r.service, 120),
		name: str(r.name, 120),
		server: kind === "SPAN_KIND_SERVER" || kind === "Server",
		durationMs: ms(r.duration),
		error: status === "STATUS_CODE_ERROR" || status === "Error",
		dbSystem: str(r.db_system, 40),
		dbOperation: str(r.db_operation, 40),
		aiOperation: str(r.ai_operation, 40),
		tool: str(r.tool, 80),
		mcpMethod: str(r.mcp_method, 60),
		mcpServer: str(r.mcp_server, 80),
		agentName: str(r.agent_name, 80),
		agentKey: str(r.agent_key, 64) !== "",
		model: str(r.model, 80),
		aiTokens: num(r.input_tokens) + num(r.output_tokens),
		aiUsd: num(r.ai_cost),
	};
}

export function toRaspRecord(r: Row): RaspRecord | null {
	const id = str(r.event_id, 32);
	const at = isoOfClickHouse(r.occurred);
	if (!EVENT_ID.test(id) || !at) return null;
	return {
		kind: "rasp",
		ref: `rasp:${id}`,
		at,
		traceId: hex(r.trace_id),
		app: str(r.app, 120),
		attack: str(r.attack, 40),
		rule: str(r.rule, 80),
		decision: str(r.decision, 20),
		sink: str(r.sink, 64),
		route: str(r.route, 160),
		method: str(r.method, 10),
		count: Math.max(1, num(r.count)),
	};
}

export function toAiSecurityRecord(r: Row): AiSecurityRecord | null {
	const id = str(r.event_id, 32);
	const at = isoOfClickHouse(r.occurred);
	if (!EVENT_ID.test(id) || !at) return null;
	return {
		kind: "ai_security",
		ref: `ai_security:${id}`,
		at,
		traceId: hex(r.trace_id),
		app: str(r.app, 120),
		check: str(r.check_name, 40),
		finding: str(r.kind, 40),
		action: str(r.action, 20),
		tool: str(r.tool, 80),
		server: str(r.server, 80),
		count: Math.max(1, num(r.count)),
	};
}

/** Whether an AI security event is about sensitive data rather than injection or tools. */
export const isSensitiveFinding = (r: AiSecurityRecord) => /sensitive|pii|secret|credential|data|leak|output|rag/i.test(`${r.check} ${r.finding}`);

/** Edge rules that are about sensitive data in an AI app's traffic. */
export const SENSITIVE_EDGE_RULES = ["ai_app.sensitive_data"];

/** What a record is, in a short line of metadata. Never a value. */
export function recordLabel(r: StoryRecord): string {
	switch (r.kind) {
		case "request": {
			const where = [r.method, r.route || r.path].filter(Boolean).join(" ");
			const rules = r.edgeRules.length ? ` · ${Array.from(new Set(r.edgeRules)).slice(0, 3).join(", ")}` : "";
			return `${where || r.service}${r.status ? ` → ${r.status}` : ""}${rules}`.slice(0, 160);
		}
		case "span": {
			if (r.dbSystem) return `${r.service}: ${r.dbSystem}${r.dbOperation ? ` ${r.dbOperation}` : ""}`.slice(0, 160);
			if (r.tool || r.mcpMethod) return `${r.service}: ${r.tool || r.mcpMethod}${r.mcpServer ? ` (${r.mcpServer})` : ""}`.slice(0, 160);
			if (r.model) return `${r.service}: ${r.aiOperation || "model call"} ${r.model}`.slice(0, 160);
			return `${r.service}: ${r.name}`.slice(0, 160);
		}
		case "rasp":
			return `${r.app}: ${r.attack} ${r.rule} (${r.decision})${r.route ? ` ${[r.method, r.route].filter(Boolean).join(" ")}` : ""}`.slice(0, 160);
		case "ai_security":
			return `${r.app}: ${r.check}${r.finding ? ` ${r.finding}` : ""} (${r.action})${r.tool ? ` ${r.tool}` : ""}`.slice(0, 160);
		case "response_action":
			return `${r.ruleName}: ${r.outcome}`.slice(0, 160);
		case "detection":
			return `${r.title} (${r.severity})`.slice(0, 160);
		case "host":
			return `${r.host || "host"}: ${r.detection}${r.process ? ` (${r.process})` : ""}${r.action && r.action !== "none" ? ` → ${r.action} ${r.actionStatus}`.trimEnd() : ""}`.slice(0, 160);
	}
}

/** A record's kind from its ref. */
export const recordKind = (r: StoryRecord): StoryRecordKind => r.kind;
