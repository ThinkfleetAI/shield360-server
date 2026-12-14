import type { MitreRef, StoryConfidence, StoryStage } from "@/lib/platform/analyst/case-investigation/attack-story/types";
import { isCaseId } from "@/lib/platform/cases/input";

// SHIELD: investigation — one screen to look at a possible incident: who or
// what it is about, one timeline across the layers Shield360 sees (Edge, the
// app, the OS and host, sign-ins, AI agents), the AI analyst's verdict, and a
// replay of the attack story. The shapes the route answers with and the page
// reads. Pure and client-safe.

export const INVESTIGATION_API = "/api/security/investigation";
export const INVESTIGATION_PATH = "/security/investigate";

/** What an investigation is about. One per investigation; the first present in this order wins. */
export const SUBJECT_KINDS = ["case", "ip", "network", "host", "user", "agent"] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];

export const LAYERS = ["edge", "app", "os", "identity", "agents"] as const;
export type Layer = (typeof LAYERS)[number];
export const isLayer = (v: unknown): v is Layer => typeof v === "string" && (LAYERS as readonly string[]).includes(v);

/** ok: read, with records; empty: read, nothing in the window; failed: the read failed; denied: the role may not see it; none: nothing in this subject reaches the layer. */
export type LayerState = "ok" | "empty" | "failed" | "denied" | "none";

export const INVESTIGATION_WINDOW = { defaultMs: 3_600_000, maxMs: 12 * 3_600_000, minMs: 60_000, caseHours: 2 } as const;

export const INVESTIGATION_LIMITS = {
	events: 500,
	rawFields: 24,
	rawValue: 300,
	appLogs: 100,
	systemLogs: 150,
	gateway: 100,
	replaySteps: 120,
} as const;

export type Subject = { kind: SubjectKind; value: string };
export type InvestigationWindow = { from: number; to: number; given: boolean };

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^[0-9a-fA-F:]{2,39}$/;
export const isIp = (v: string) => IPV4.test(v) || (v.includes(":") && IPV6.test(v));
export const isNetwork = (v: string) => {
	const [ip, bits, ...rest] = v.split("/");
	if (rest.length || bits === undefined || !/^\d{1,3}$/.test(bits) || !isIp(ip)) return false;
	return Number(bits) <= (ip.includes(":") ? 128 : 32);
};
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/;
const USER = /^[A-Za-z0-9._@+-]{1,128}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const VALID: Record<SubjectKind, (v: string) => boolean> = {
	case: (v) => isCaseId(v),
	ip: isIp,
	network: isNetwork,
	host: (v) => HOST.test(v),
	user: (v) => USER.test(v),
	agent: (v) => ID.test(v),
};

export type ParsedParams = { ok: true; subject: Subject; window: InvestigationWindow } | { ok: false; field: string };

const parseTime = (v: string | null): number | null | "invalid" => {
	if (v === null || v === "") return null;
	const t = /^\d{10,13}$/.test(v) ? Number(v.length === 10 ? Number(v) * 1000 : v) : Date.parse(v);
	return Number.isFinite(t) ? t : "invalid";
};

/**
 * The subject and window of a request. Exactly what is named: the first
 * subject present (case, ip, network, host, user, agent), each checked
 * against its shape; a window of at most 12 hours that does not end in the
 * future (the last hour when none is given).
 */
export function parseInvestigationParams(params: URLSearchParams, now: number): ParsedParams {
	const kind = SUBJECT_KINDS.find((k) => (params.get(k) ?? "").trim() !== "");
	if (!kind) return { ok: false, field: "subject" };
	const raw = (params.get(kind) ?? "").trim();
	const value = kind === "ip" || kind === "network" ? raw.toLowerCase() : raw;
	if (!VALID[kind](value)) return { ok: false, field: kind };
	const from = parseTime(params.get("from"));
	const to = parseTime(params.get("to"));
	if (from === "invalid") return { ok: false, field: "from" };
	if (to === "invalid") return { ok: false, field: "to" };
	const given = from !== null || to !== null;
	const end = Math.min(to ?? now, now);
	const start = from ?? end - INVESTIGATION_WINDOW.defaultMs;
	if (start >= end || end - start < INVESTIGATION_WINDOW.minMs) return { ok: false, field: "from" };
	if (end - start > INVESTIGATION_WINDOW.maxMs) return { ok: false, field: "window" };
	return { ok: true, subject: { kind, value }, window: { from: start, to: end, given } };
}

/** The Investigation screen for a subject, keeping the window when one is given. */
export function investigationHref(subject: Subject, window?: { from?: string | number; to?: string | number }): string {
	const p = new URLSearchParams({ [subject.kind]: subject.value });
	const iso = (v: string | number) => (typeof v === "number" ? new Date(v).toISOString() : v);
	if (window?.from !== undefined) p.set("from", iso(window.from));
	if (window?.to !== undefined) p.set("to", iso(window.to));
	return `${INVESTIGATION_PATH}?${p.toString()}`;
}

/** Where an old screen's link goes now: the actor view, the attack stream and the attack story open the Investigation screen. */
export function legacyInvestigationHref(path: "actor" | "attack-story" | "stream", params: Record<string, string | string[] | undefined>): string {
	const one = (k: string) => {
		const v = params[k];
		return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
	};
	const keep = new URLSearchParams();
	const carry = (k: string) => {
		const v = one(k);
		if (v) keep.set(k, v);
	};
	if (path === "actor") {
		const kind = one("kind");
		const value = one("value");
		if (value && (kind === "ip" || kind === "network" || kind === "agent")) keep.set(kind, value);
		else if (value) keep.set("network", value);
	} else if (path === "attack-story") {
		carry("case");
	}
	carry("from");
	carry("to");
	const q = keep.toString();
	return q ? `${INVESTIGATION_PATH}?${q}` : INVESTIGATION_PATH;
}

// ------------------------------------------------------------------ view

export type EventOutcome = "blocked" | "allowed" | "seen" | "failed";
export type EventSeverity = "high" | "medium" | "low" | "info";

/** Where the raw record opens. Logs and trace links point at the shared explorers: pass them through useWorkspaceHref. */
export type RecordHref = { kind: "trace" | "logs" | "event" | "response" | "host" | "case" | "agent"; href: string };

export type TimelineEvent = {
	id: string;
	/** The record's id as the attack story cites it, when it is one (`request:…`, `host:…`), else the event id. */
	ref: string;
	layer: Layer;
	at: string;
	title: string;
	/** Why it is on the timeline, in plain words. */
	why: string;
	outcome: EventOutcome;
	severity: EventSeverity;
	/** The attack story stage it sits in, if any. */
	stage: StoryStage | null;
	traceId: string | null;
	/** The raw record, field by field, masked (addresses to networks unless the viewer may see them; credentials never). */
	raw: Record<string, string | number | boolean>;
	link: RecordHref | null;
};

export type VerdictStep = {
	stage: StoryStage;
	title: string;
	narrative: string;
	at: string;
	tactic: MitreRef;
	technique: MitreRef;
	confidence: StoryConfidence;
	/** confirmed: a security record (WAF match, RASP hit, host detection, rule action, detection) shows it; suspected: inferred from traffic. */
	certainty: "confirmed" | "suspected";
	refs: string[];
};

export type Verdict = {
	/** "ai" when the AI analyst wrote it (a case's investigation or attack story); "records" when built from the records alone. */
	by: "ai" | "records";
	summary: string;
	/** malicious | suspicious | benign | unknown */
	call: "malicious" | "suspicious" | "benign" | "unknown";
	confidence: StoryConfidence | null;
	/** The furthest stage the records reach, and its ATT&CK tactic. */
	stage: StoryStage | null;
	tactic: MitreRef | null;
	steps: VerdictStep[];
	/** The AI finding behind it (a case's), when there is one. */
	findingId: string | null;
};

export type Blocked = { state: "blocked" | "partly" | "not_blocked" | "nothing"; stopped: number; through: number };

export type ReplayLayerResult = { layer: Layer; outcome: EventOutcome; label: string; eventId: string };

export type ReplayStep = {
	id: string;
	at: string;
	title: string;
	/** What each layer did with it, in order: Edge, the app, the OS. */
	layers: ReplayLayerResult[];
	/** The first layer that stopped it, or null. */
	caughtBy: Layer | null;
	/** Something flagged it but nothing stopped it. */
	missed: boolean;
	stage: StoryStage | null;
	eventIds: string[];
};

export type RecommendedAction =
	| { id: "block_everywhere"; target: string }
	| { id: "block_network"; target: string }
	| { id: "host_action"; kind: "kill" | "freeze" | "quarantine_pod"; hostAgentId: string; host: string; detectionId: string; pid: number; start: number; name: string; podUid: string }
	| { id: "contain_agent"; agentId: string; name: string }
	| { id: "open_case"; client: string }
	| { id: "build_story"; caseId: string }
	| { id: "investigate_case"; caseId: string }
	| { id: "close_case"; caseId: string };

export type InvestigationCan = { act: boolean; contain: boolean; cases: boolean; hosts: boolean; agents: boolean; clientIps: boolean };

export type InvestigationView = {
	subject: Subject;
	/** What the header names: the subject, masked where the viewer may not see it. */
	label: string;
	/** Where: the apps and hosts the timeline reaches. */
	where: { apps: string[]; hosts: string[] };
	window: { from: string; to: string };
	blocked: Blocked;
	verdict: Verdict;
	layers: Record<Layer, { state: LayerState; count: number }>;
	events: TimelineEvent[];
	replay: ReplayStep[];
	actions: RecommendedAction[];
	can: InvestigationCan;
	case: { id: string; title: string; status: string; severity: string } | null;
	truncated: boolean;
};
