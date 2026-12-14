import getMessage from "@/constants/messages";
import { assembleStory, bucketRecords, maskAddress, maskAddressesIn } from "@/lib/platform/analyst/case-investigation/attack-story/assemble";
import { hostStopped, type ClientRow, type HostRecord, type RequestRecord, type SpanRecord, type StoryRecord } from "@/lib/platform/analyst/case-investigation/attack-story/records";
import { STORY_STAGES, type AttackStory, type StoryConfidence, type StoryStage } from "@/lib/platform/analyst/case-investigation/attack-story/types";
import { LOGS_PATH, logSpanHref, traceLogsHref } from "@/lib/platform/logs/links";
import { responseActionHref, maskCredentials } from "@/lib/security/drill/record-links";
import { isSecurityEventId, securityEventHref } from "@/lib/security/event-replay/shared";
import {
	INVESTIGATION_LIMITS,
	LAYERS,
	type Blocked,
	type EventOutcome,
	type EventSeverity,
	type InvestigationCan,
	type InvestigationView,
	type Layer,
	type LayerState,
	type RecommendedAction,
	type RecordHref,
	type ReplayStep,
	type Subject,
	type TimelineEvent,
	type Verdict,
	type VerdictStep,
} from "./shared";

// SHIELD: investigation — the timeline, verdict, replay and next steps, from
// the records read for one subject. Pure: the route reads (read.ts), this
// composes. The attack story's own assembly (attack-story/assemble.ts) sorts
// the records into stages and maps them to ATT&CK, so the Investigation
// screen and a case's Attack story tell the same story.
//
// What a viewer sees of a record is masked here: addresses to their network
// unless the viewer may see full addresses (and never on a case, whose
// subject stays a pseudonym), credentials always. Free text (a log line) is
// clipped.

/** One systemd journal, syslog or file line from a server (otel_logs, log.source = system | syslog | file). */
export type SystemLogRecord = { kind: "system_log"; ref: string; at: string; host: string; source: string; identifier: string; unit: string; severity: string; message: string };
/** One application log line in a trace the investigation follows. */
export type AppLogRecord = { kind: "app_log"; ref: string; at: string; service: string; severity: string; message: string; traceId: string; spanId: string };
/** One AI agent gateway call (agent authorization's gateway). */
export type GatewayRecord = { kind: "gateway"; ref: string; at: string; agentId: string; tool: string; action: string; status: string; reasons: string[]; resource: string };

export type InvestigationRecord = StoryRecord | SystemLogRecord | AppLogRecord | GatewayRecord;

/** Which layers were read, and how it went. A layer left out was not reachable from this subject. */
export type LayerReads = Partial<Record<Layer, "read" | "failed" | "denied">>;

export type InvestigationRaw = {
	subject: Subject;
	label: string;
	window: { start: Date; end: Date };
	client: ClientRow | null;
	isSubject: boolean;
	records: StoryRecord[];
	systemLogs: SystemLogRecord[];
	appLogs: AppLogRecord[];
	gateway: GatewayRecord[];
	reads: LayerReads;
	truncated: boolean;
	/** A case's own context, when the investigation is of a case. */
	case: { id: string; title: string; status: string; severity: string } | null;
	/** The AI analyst's own answer on the case (its investigation finding), when there is one. */
	aiFinding: { id: string; summary: string; confidence: StoryConfidence; severity: string } | null;
	/** The case's stored attack story, when one was built. */
	storedStory: AttackStory | null;
	/** The address a block may name (full), when the viewer may act on it; else null. */
	blockTarget: string | null;
	/** The agent's name, when the subject is an agent. */
	agentName: string | null;
	now: Date;
};

const AUTH_ROUTE = /(log-?in|sign-?in|auth|session|token|password|passwd|otp|mfa|2fa)/i;
const AUTH_IDENTIFIERS = new Set(["sshd", "sshd-session", "sudo", "su", "login", "systemd-logind", "passwd", "polkitd", "pkexec", "doas", "runuser"]);
const SIGNIN_FAILED = /(failed password|authentication failure|invalid user|failed publickey|incorrect password|maximum authentication attempts|not in sudoers|connection closed by authenticating user)/i;
const SIGNIN_OK = /(accepted (password|publickey|keyboard-interactive)|session opened)/i;
const SUDO = /\bCOMMAND=/;
const BLOCKED_DECISIONS = new Set(["blocked", "block", "denied", "deny", "challenge", "challenged", "refused"]);
const AI_STOPPED = new Set(["blocked", "denied", "redacted", "stripped", "dropped", "challenged"]);
const GATEWAY_STOPPED = new Set(["denied", "blocked", "rejected", "killed", "refused"]);

const clip = (v: string, max: number = INVESTIGATION_LIMITS.rawValue) => (v.length > max ? `${v.slice(0, max - 1)}…` : v);

/** Free text as a viewer may see it: credentials hidden, addresses masked unless allowed, clipped. */
export function maskText(text: string, showAddresses: boolean, max: number = INVESTIGATION_LIMITS.rawValue): string {
	const safe = maskCredentials(text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " "));
	return clip(showAddresses ? safe : maskAddressesIn(safe), max);
}

const isWaf = (r: RequestRecord) => r.edgeRules.some((x) => x.startsWith("waf.")) || r.attacks.length > 0;
const stopped = (r: RequestRecord) => r.answered && (r.edgeDecisions.some((d) => BLOCKED_DECISIONS.has(d)) || r.status === 403 || r.status === 429);
const isAuthRequest = (r: RequestRecord) => AUTH_ROUTE.test(r.route || r.path);
const isAgentSpan = (s: SpanRecord) => !!(s.tool || s.mcpMethod || s.agentName || s.agentKey || s.model);
const isAuthLog = (r: SystemLogRecord) => AUTH_IDENTIFIERS.has(r.identifier) || AUTH_IDENTIFIERS.has(r.unit.replace(/\.service$/, ""));

/** The layer a record belongs to. */
export function layerOf(r: InvestigationRecord): Layer {
	switch (r.kind) {
		case "request":
			return isAuthRequest(r) && (r.status === 401 || r.status === 403 || (r.status >= 200 && r.status < 400)) && !stopped(r) ? "identity" : "edge";
		case "response_action":
			return "edge";
		case "span":
			if (isAgentSpan(r)) return "agents";
			return r.server && AUTH_ROUTE.test(r.name) ? "identity" : "app";
		case "ai_security":
		case "gateway":
			return "agents";
		case "host":
			return "os";
		case "system_log":
			return isAuthLog(r) && (SIGNIN_FAILED.test(r.message) || SIGNIN_OK.test(r.message) || SUDO.test(r.message)) ? "identity" : "os";
		default:
			return "app";
	}
}

function outcomeOf(r: InvestigationRecord): EventOutcome {
	switch (r.kind) {
		case "request":
			return stopped(r) ? "blocked" : r.status >= 400 ? "failed" : "allowed";
		case "span":
			return r.error ? "failed" : "seen";
		case "rasp":
			return BLOCKED_DECISIONS.has(r.decision) ? "blocked" : "seen";
		case "ai_security":
			return AI_STOPPED.has(r.action) ? "blocked" : "seen";
		case "response_action":
			return ["blocked", "challenged"].includes(r.outcome) ? "blocked" : "seen";
		case "host":
			return hostStopped(r) ? "blocked" : "seen";
		case "system_log":
			return SIGNIN_FAILED.test(r.message) ? "failed" : "seen";
		case "gateway":
			return GATEWAY_STOPPED.has(r.status) ? "blocked" : "allowed";
		default:
			return "seen";
	}
}

function severityOf(r: InvestigationRecord): EventSeverity {
	switch (r.kind) {
		case "request":
			if (isWaf(r)) return "high";
			if (r.status === 401 || r.status === 403) return "medium";
			return r.status === 404 || r.clientKind === "scanner" ? "low" : "info";
		case "rasp":
			return "high";
		case "ai_security":
			return AI_STOPPED.has(r.action) ? "medium" : "high";
		case "host":
			return r.severity === "critical" || r.severity === "high" ? "high" : r.severity === "medium" ? "medium" : "low";
		case "detection":
			return r.severity === "critical" || r.severity === "high" ? "high" : "medium";
		case "response_action":
			return "medium";
		case "system_log":
			return SIGNIN_FAILED.test(r.message) ? "medium" : SUDO.test(r.message) ? "low" : /^(err|error|crit|fatal|alert|emerg)/i.test(r.severity) ? "low" : "info";
		case "app_log":
			return /^(error|fatal|crit)/i.test(r.severity) ? "low" : "info";
		case "gateway":
			return GATEWAY_STOPPED.has(r.status) ? "medium" : r.status === "pending" || r.status === "waiting" ? "low" : "info";
		case "span":
			return r.error ? "low" : "info";
	}
}

function titleOf(r: InvestigationRecord): string {
	const m = getMessage();
	switch (r.kind) {
		case "request":
			return `${[r.method, r.route || r.path].filter(Boolean).join(" ") || r.service}${r.status ? ` → ${r.status}` : ""}`;
		case "span":
			if (r.dbSystem) return `${r.service}: ${r.dbSystem}${r.dbOperation ? ` ${r.dbOperation}` : ""}`;
			if (r.tool || r.mcpMethod) return `${r.service}: ${r.tool || r.mcpMethod}`;
			if (r.model) return `${r.service}: ${r.model}`;
			return `${r.service}: ${r.name}`;
		case "rasp":
			return `${r.app}: ${r.attack} → ${r.sink || r.rule}`;
		case "ai_security":
			return `${r.app}: ${r.check}${r.finding ? ` ${r.finding}` : ""}`;
		case "response_action":
			return `${r.ruleName}: ${r.outcome}`;
		case "detection":
			return r.title;
		case "host":
			return `${r.host || m.INV_HOST}: ${m.HA_KIND_LABELS[r.detection] ?? r.detection}`;
		case "system_log":
			return `${r.host || m.INV_HOST}: ${r.identifier || r.unit || r.source}`;
		case "app_log":
			return `${r.service}: ${r.severity || m.INV_LOG}`;
		case "gateway":
			return `${r.tool || r.action}: ${r.status}`;
	}
}

/** Why a record is on the timeline, in plain words. */
export function whyOf(r: InvestigationRecord, showAddresses: boolean): string {
	const m = getMessage();
	switch (r.kind) {
		case "request": {
			if (stopped(r)) return m.INV_WHY_EDGE_STOPPED(Array.from(new Set(r.edgeDecisions.filter(Boolean))).join(", "), r.status);
			if (isWaf(r)) return m.INV_WHY_WAF_THROUGH(r.attacks.join(", ") || r.edgeRules.join(", "), r.status);
			if (isAuthRequest(r) && (r.status === 401 || r.status === 403)) return m.INV_WHY_SIGNIN_REFUSED(r.status);
			if (isAuthRequest(r) && r.status >= 200 && r.status < 400) return m.INV_WHY_SIGNIN_OK(r.status);
			if (r.status === 404) return m.INV_WHY_NOT_FOUND;
			return m.INV_WHY_REQUEST(r.status);
		}
		case "span":
			if (r.dbSystem) return m.INV_WHY_DB(r.dbSystem, r.dbOperation);
			if (r.tool || r.mcpMethod) return m.INV_WHY_TOOL(r.tool || r.mcpMethod, r.mcpServer);
			if (r.model) return m.INV_WHY_MODEL(r.model, r.aiTokens);
			return r.error ? m.INV_WHY_SPAN_ERROR(r.service) : m.INV_WHY_SPAN(r.service, r.name);
		case "rasp":
			return m.INV_WHY_RASP(r.attack, r.sink, r.rule, BLOCKED_DECISIONS.has(r.decision));
		case "ai_security":
			return m.INV_WHY_AI_SECURITY(r.check, r.finding, r.action);
		case "response_action":
			return m.INV_WHY_RESPONSE(r.ruleName, r.outcome, r.decidedBy);
		case "detection":
			return m.INV_WHY_DETECTION(r.title, r.count);
		case "host":
			return m.INV_WHY_HOST({
				host: r.host,
				what: m.HA_KIND_LABELS[r.detection] ?? r.detection,
				process: r.process,
				remote: r.remote,
				file: r.file,
				confidence: Math.round(r.confidence * 100),
				did: r.action && r.action !== "none" ? `${m.HA_ACTION_LABELS[r.action] ?? r.action} (${m.HA_ACTION_STATUS[r.actionStatus] ?? r.actionStatus})` : "",
			});
		case "system_log":
			if (SIGNIN_FAILED.test(r.message)) return m.INV_WHY_OS_SIGNIN_FAILED(r.identifier || r.unit, r.host);
			if (SIGNIN_OK.test(r.message)) return m.INV_WHY_OS_SIGNIN_OK(r.identifier || r.unit, r.host);
			if (SUDO.test(r.message)) return m.INV_WHY_OS_SUDO(r.host);
			return m.INV_WHY_SYSTEM_LOG(r.identifier || r.unit || r.source, r.host, maskText(r.message, showAddresses, 120));
		case "app_log":
			return m.INV_WHY_APP_LOG(r.service, r.severity);
		case "gateway":
			return m.INV_WHY_GATEWAY(r.tool || r.action, r.status, r.reasons.slice(0, 3).join(", "));
	}
}

/** The raw record, field by field, as the side panel shows it. */
export function rawOf(r: InvestigationRecord, showAddresses: boolean): Record<string, string | number | boolean> {
	const out: Record<string, string | number | boolean> = {};
	for (const [k, v] of Object.entries(r)) {
		if (Object.keys(out).length >= INVESTIGATION_LIMITS.rawFields) break;
		if (v === "" || v === null || v === undefined) continue;
		if (Array.isArray(v)) {
			const list = v.filter((x) => x !== "" && x !== null && x !== undefined).map(String);
			if (list.length) out[k] = maskText(Array.from(new Set(list)).join(", "), showAddresses);
		} else if (typeof v === "number" || typeof v === "boolean") out[k] = v;
		else if (typeof v === "string") out[k] = maskText(v, showAddresses);
	}
	return out;
}

const HEX = /^[0-9a-f]{16,32}$/i;

function linkOf(r: InvestigationRecord, caseId: string | null): RecordHref | null {
	switch (r.kind) {
		case "request":
			// SHIELD: security event page — a request an Edge rule matched opens that event's page (details, replay, logs, the client).
			if (r.edgeRules.length && isSecurityEventId(r.traceId)) return { kind: "event", href: securityEventHref("waf", r.traceId, { at: r.at }) };
			return HEX.test(r.traceId) && HEX.test(r.spanId) ? { kind: "trace", href: logSpanHref({ spanId: r.spanId, traceId: r.traceId }) } : null;
		case "span":
			return HEX.test(r.traceId) && HEX.test(r.spanId) ? { kind: "trace", href: logSpanHref({ spanId: r.spanId, traceId: r.traceId }) } : null;
		case "rasp":
		case "ai_security": {
			const id = r.ref.slice(r.ref.indexOf(":") + 1);
			return isSecurityEventId(id) ? { kind: "event", href: securityEventHref(r.kind, id, { app: r.app || undefined, at: r.at }) } : null;
		}
		case "response_action":
			return { kind: "response", href: responseActionHref(r.ref.slice(r.ref.indexOf(":") + 1)) };
		case "detection":
			return caseId ? { kind: "case", href: `/cases?case=${encodeURIComponent(caseId)}` } : null;
		case "host":
			return { kind: "host", href: "/security/hosts" };
		case "app_log":
			return HEX.test(r.traceId) ? { kind: "logs", href: traceLogsHref({ traceId: r.traceId, spanId: r.spanId || null, around: r.at }) } : null;
		case "system_log": {
			const t = Date.parse(r.at);
			if (!Number.isFinite(t)) return null;
			return { kind: "logs", href: `${LOGS_PATH}?${new URLSearchParams({ tr: "CUSTOM", ts: new Date(t - 60_000).toISOString(), te: new Date(t + 60_000).toISOString() }).toString()}` };
		}
		case "gateway":
			return null;
	}
}

const traceOf = (r: InvestigationRecord): string | null => ("traceId" in r && r.traceId && HEX.test(r.traceId) ? r.traceId : null);

/** The stage each record sits in, from the story's own sorting; the most telling stage wins when it sits in several. */
export function stageByRef(records: StoryRecord[]): Map<string, StoryStage> {
	const buckets = bucketRecords(records);
	const priority: StoryStage[] = ["exploit", "data", "reached", "agents", "recon", "outcome", "entry"];
	const out = new Map<string, StoryStage>();
	for (const stage of priority) for (const r of buckets[stage]) if (!out.has(r.ref)) out.set(r.ref, stage);
	return out;
}

/** Every record as one timeline event, oldest first, capped. */
export function toTimeline(records: InvestigationRecord[], options: { showAddresses: boolean; caseId: string | null; stages: Map<string, StoryStage> }): TimelineEvent[] {
	const seen = new Set<string>();
	const out: TimelineEvent[] = [];
	for (const r of [...records].sort((a, b) => a.at.localeCompare(b.at))) {
		if (seen.has(r.ref)) continue;
		seen.add(r.ref);
		out.push({
			id: r.ref,
			ref: r.ref,
			layer: layerOf(r),
			at: r.at,
			title: maskText(titleOf(r), options.showAddresses, 160),
			why: whyOf(r, options.showAddresses),
			outcome: outcomeOf(r),
			severity: severityOf(r),
			stage: options.stages.get(r.ref) ?? null,
			traceId: traceOf(r),
			raw: rawOf(r, options.showAddresses),
			link: linkOf(r, options.caseId),
		});
	}
	if (out.length <= INVESTIGATION_LIMITS.events) return out;
	// Keep every event that matters, then the rest by time.
	const flagged = out.filter((e) => e.severity !== "info" || e.outcome === "blocked");
	const rest = out.filter((e) => !(e.severity !== "info" || e.outcome === "blocked"));
	return [...flagged.slice(0, INVESTIGATION_LIMITS.events), ...rest.slice(0, Math.max(0, INVESTIGATION_LIMITS.events - flagged.length))].sort((a, b) => a.at.localeCompare(b.at));
}

const LAYER_ORDER = new Map(LAYERS.map((l, i) => [l, i]));
const flagged = (e: TimelineEvent) => e.severity === "high" || e.severity === "medium";

/**
 * The replay: each request as it happened, with what each layer did with it
 * (Edge, then the app's spans, runtime protection and logs under the same
 * trace), and each OS, sign-in and agent event on its own. Which layer caught
 * it, or that one flagged it and none stopped it (missed).
 */
export function replayOf(events: TimelineEvent[]): ReplayStep[] {
	const groups = new Map<string, TimelineEvent[]>();
	for (const e of events) {
		const key = e.traceId ? `trace:${e.traceId}` : e.id;
		groups.set(key, [...(groups.get(key) ?? []), e]);
	}
	const steps: ReplayStep[] = [];
	for (const [key, list] of groups) {
		const sorted = [...list].sort((a, b) => (LAYER_ORDER.get(a.layer) ?? 0) - (LAYER_ORDER.get(b.layer) ?? 0) || a.at.localeCompare(b.at));
		const head = sorted.find((e) => e.id.startsWith("request:")) ?? sorted[0];
		const caught = sorted.find((e) => e.outcome === "blocked");
		const stage = sorted.map((e) => e.stage).find((s) => s && s !== "entry" && s !== "outcome") ?? head.stage;
		steps.push({
			id: key,
			at: sorted.reduce((min, e) => (e.at < min ? e.at : min), head.at),
			title: head.title,
			layers: sorted.slice(0, 12).map((e) => ({ layer: e.layer, outcome: e.outcome, label: e.title, eventId: e.id })),
			caughtBy: caught?.layer ?? null,
			missed: !caught && sorted.some(flagged),
			stage: stage ?? null,
			eventIds: sorted.map((e) => e.id),
		});
	}
	steps.sort((a, b) => a.at.localeCompare(b.at));
	if (steps.length <= INVESTIGATION_LIMITS.replaySteps) return steps;
	const keep = steps.filter((s) => s.caughtBy || s.missed || s.layers.some((l) => l.outcome === "failed"));
	const fill = steps.filter((s) => !keep.includes(s));
	return [...keep.slice(0, INVESTIGATION_LIMITS.replaySteps), ...fill.slice(0, Math.max(0, INVESTIGATION_LIMITS.replaySteps - keep.length))].sort((a, b) => a.at.localeCompare(b.at));
}

/** Blocked or not: how many flagged steps were stopped by some layer, and how many got through. */
export function blockedOf(steps: ReplayStep[]): Blocked {
	const stoppedSteps = steps.filter((s) => s.caughtBy).length;
	const through = steps.filter((s) => s.missed).length;
	const state: Blocked["state"] = !stoppedSteps && !through ? "nothing" : !through ? "blocked" : stoppedSteps ? "partly" : "not_blocked";
	return { state, stopped: stoppedSteps, through };
}

const STRONG_KINDS = new Set(["rasp", "ai_security", "response_action", "detection", "host"]);
const STAGE_INDEX = new Map(STORY_STAGES.map((s, i) => [s, i]));

/** The verdict from the story's steps: what is confirmed by a security record, what is only suspected, how far it got. */
export function verdictOf(story: AttackStory, records: StoryRecord[], blocked: Blocked, ai: InvestigationRaw["aiFinding"], stored: AttackStory | null): Verdict {
	const m = getMessage();
	const byRef = new Map(records.map((r) => [r.ref, r]));
	const source = stored && stored.narratedBy === "ai" && stored.steps.length ? stored : story;
	const steps: VerdictStep[] = source.steps.map((s) => {
		const strong = s.evidence.some((e) => {
			const r = byRef.get(e.ref);
			return STRONG_KINDS.has(e.kind) || (r?.kind === "request" && (r.edgeRules.some((x) => x.startsWith("waf.")) || r.attacks.length > 0));
		});
		return {
			stage: s.stage,
			title: s.title,
			narrative: s.narrative,
			at: s.at,
			tactic: s.tactic,
			technique: s.technique,
			confidence: s.confidence,
			certainty: strong && s.confidence !== "low" ? "confirmed" : "suspected",
			refs: s.evidence.map((e) => e.ref),
		};
	});
	const attackSteps = steps.filter((s) => s.stage !== "entry" && s.stage !== "outcome");
	const furthest = attackSteps.reduce<VerdictStep | null>((best, s) => (!best || (STAGE_INDEX.get(s.stage) ?? 0) > (STAGE_INDEX.get(best.stage) ?? 0) ? s : best), null);
	const confirmed = attackSteps.some((s) => s.certainty === "confirmed");
	const call: Verdict["call"] = !records.length ? "unknown" : confirmed ? "malicious" : attackSteps.length ? "suspicious" : "benign";
	const rank: Record<StoryConfidence, number> = { low: 0, medium: 1, high: 2 };
	const best = attackSteps.reduce<StoryConfidence | null>((c, s) => (c === null || rank[s.confidence] > rank[c] ? s.confidence : c), null);
	if (ai) {
		return { by: "ai", summary: ai.summary, call: call === "unknown" ? "suspicious" : call, confidence: ai.confidence, stage: furthest?.stage ?? null, tactic: furthest?.tactic ?? null, steps, findingId: ai.id };
	}
	const summary = source.narratedBy === "ai" ? source.summary : m.INV_VERDICT_SUMMARY({ call, stage: furthest ? m.ATTACK_STORY_STAGE_LABELS[furthest.stage] : "", tactic: furthest?.tactic.name ?? "", stopped: blocked.stopped, through: blocked.through, confirmed: attackSteps.filter((s) => s.certainty === "confirmed").length, suspected: attackSteps.filter((s) => s.certainty === "suspected").length });
	return { by: source.narratedBy === "ai" ? "ai" : "records", summary, call, confidence: best, stage: furthest?.stage ?? null, tactic: furthest?.tactic ?? null, steps, findingId: null };
}

const isPublicIp = (v: string) => {
	if (v.includes(":")) return !/^(::1?$|fe80:|fc|fd)/i.test(v);
	const [a, b] = v.split(".").map(Number);
	return !(a === 10 || a === 127 || a === 0 || a >= 224 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127));
};

/** What a person may do next. Each is an existing, permission-checked action; nothing runs until someone presses it. */
export function actionsOf(raw: InvestigationRaw, can: InvestigationCan, events: TimelineEvent[]): RecommendedAction[] {
	const out: RecommendedAction[] = [];
	const { subject } = raw;
	const target = raw.blockTarget;
	if (target && can.act) {
		if (!target.includes("/") && isPublicIp(target)) out.push({ id: "block_everywhere", target });
		else if (target.includes("/")) out.push({ id: "block_network", target });
	}
	if (can.act && can.hosts) {
		const hosts = raw.records.filter((r): r is HostRecord => r.kind === "host" && r.status === "open" && !hostStopped(r)).slice(-5);
		for (const h of hosts) {
			if (h.pid >= 3) {
				out.push({ id: "host_action", kind: "freeze", hostAgentId: h.hostAgentId, host: h.host, detectionId: h.ref.slice(5), pid: h.pid, start: h.start, name: h.process, podUid: h.podUid });
				if (can.contain) out.push({ id: "host_action", kind: "kill", hostAgentId: h.hostAgentId, host: h.host, detectionId: h.ref.slice(5), pid: h.pid, start: h.start, name: h.process, podUid: h.podUid });
			}
			if (h.podUid && can.contain) out.push({ id: "host_action", kind: "quarantine_pod", hostAgentId: h.hostAgentId, host: h.host, detectionId: h.ref.slice(5), pid: h.pid, start: h.start, name: h.process, podUid: h.podUid });
		}
	}
	if (subject.kind === "agent" && can.contain) out.push({ id: "contain_agent", agentId: subject.value, name: raw.agentName ?? subject.value });
	if ((subject.kind === "ip" || subject.kind === "network") && can.cases && events.some(flagged)) out.push({ id: "open_case", client: subject.value });
	if (raw.case && can.cases) {
		out.push({ id: "investigate_case", caseId: raw.case.id });
		out.push({ id: "build_story", caseId: raw.case.id });
		if (!["resolved", "dismissed"].includes(raw.case.status)) out.push({ id: "close_case", caseId: raw.case.id });
	}
	return out;
}

function layerStates(reads: LayerReads, events: TimelineEvent[]): InvestigationView["layers"] {
	const out = {} as InvestigationView["layers"];
	for (const layer of LAYERS) {
		const count = events.filter((e) => e.layer === layer).length;
		const read = reads[layer];
		const state: LayerState = read === "failed" ? (count ? "ok" : "failed") : read === "denied" ? "denied" : count ? "ok" : read === "read" ? "empty" : "none";
		out[layer] = { state, count };
	}
	return out;
}

/** The subject as the header names it: a full address only for viewers who may see one. */
export function subjectLabel(subject: Subject, showAddresses: boolean, named: string | null): string {
	if (named) return named;
	if (subject.kind === "ip") return showAddresses ? subject.value : maskAddress(subject.value);
	return subject.value;
}

export function composeInvestigation(raw: InvestigationRaw, can: InvestigationCan): InvestigationView {
	// A case's subject stays a pseudonym: no full address on a case, whoever looks.
	const showAddresses = can.clientIps && !raw.case;
	const story = assembleStory({ client: raw.client, isSubject: raw.isSubject, records: raw.records, computeRate: null, window: raw.window, truncated: raw.truncated, now: raw.now });
	const all: InvestigationRecord[] = [...raw.records, ...raw.systemLogs, ...raw.appLogs, ...raw.gateway];
	const events = toTimeline(all, { showAddresses, caseId: raw.case?.id ?? null, stages: stageByRef(raw.records) });
	const replay = replayOf(events);
	const blocked = blockedOf(replay);
	const apps = new Set<string>();
	const hosts = new Set<string>();
	for (const r of all) {
		if ((r.kind === "span" || r.kind === "app_log") && r.service) apps.add(r.service);
		if ((r.kind === "rasp" || r.kind === "ai_security") && r.app) apps.add(r.app);
		if ((r.kind === "host" || r.kind === "system_log") && r.host) hosts.add(r.host);
	}
	return {
		subject: raw.subject,
		label: subjectLabel(raw.subject, showAddresses, raw.case ? raw.case.title : raw.agentName),
		where: { apps: Array.from(apps).slice(0, 10), hosts: Array.from(hosts).slice(0, 10) },
		window: { from: raw.window.start.toISOString(), to: raw.window.end.toISOString() },
		blocked,
		verdict: verdictOf(story, raw.records, blocked, raw.aiFinding, raw.storedStory),
		layers: layerStates(raw.reads, events),
		events,
		replay,
		actions: actionsOf(raw, can, events),
		can,
		case: raw.case,
		truncated: raw.truncated,
	};
}
