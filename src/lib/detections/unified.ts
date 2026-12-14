// SHIELD: All detections — every source of the Detections hub as one list.
//
// The page reads each source from the route its own tab uses, so each keeps
// its permission, module gate, environment scope and access log; this file
// only turns their answers into one shape and filters it. Pure and
// client-safe: types are imported, never the stores.
//
//   analyst        AI analyst findings          open: new, acknowledged
//   behavior       behavior engine findings     open: open, acknowledged
//   violation      Policies → Violations feed   a logged event, no workflow
//   rasp_decision  monitor-mode RASP reports    open until a decision is in force
//   vulnerability  passive IAST findings        open: open, or seen since fixed
//   sandbox        OpenShell sandbox decisions  a logged event, no workflow
//   waf            Edge web application firewall a logged event, no workflow
//   tetragon       Tetragon policy matches      a logged event, no workflow
//
// SHIELD: security consolidation — Detections is one list; every tab it had is
// a source here (links.ts has the addresses):
//
//   missed_threat     what people miss (AI Defense detectors)   open while the detector still finds it
//   email_threat      reported and flagged emails               open: open, reported, quarantined
//   data_protection   the feed's sensitive-data decisions       a logged event (Data protection)
//   prompt_injection  the feed's prompt-injection decisions     a logged event (Prompt injection)
//
// Data protection and prompt injection are the violations feed's own rows
// (its sensitive_data and prompt_injection categories), split out so each has
// its chip: one read, nothing counted twice.

import { appMatchOf, ownAliases, type AppAliases } from "@/lib/security/app-aliases";
import { raspGroupHref } from "@/lib/security/rasp/group-links";
import { isSecurityEventId, securityEventHref } from "@/lib/security/event-replay/shared";
import getMessage from "@/constants/messages";
import { analystSummaryPreview, tidyAnalystSummary } from "@/lib/platform/analyst/summary-format";
import { findingSummary, findingTitle } from "@/lib/behavior/describe";
import { findingLinks, findingWindow } from "@/lib/behavior/links";
import { isRaspAttackType } from "@/lib/security/rasp/types";
import type { BehaviorFindingView } from "@/lib/behavior/shared";
import type { FeedRow } from "@/lib/platform/compliance/violations-feed";
import type { OpenShellDecisionRow } from "@/lib/platform/openshell/queries";
import type { QueueSource, RaspQueueItem } from "@/lib/security/rasp/queue";
import type { RaspVulnerability } from "@/lib/security/rasp/vulnerability-types";
import { runtimeEventsHref, runtimeTraceHref, tetragonLogsHref, windowCovering, type TetragonEventRow, type WafEventRow } from "@/lib/security/runtime-events/shared";
import type { MissedFinding } from "@/lib/security/missed-threats/types";
import type { ThreatRowView } from "@/lib/security/email-safety/threats";
import { detectionViewHref } from "./links";
import { vulnerabilitiesHref } from "@/lib/security/vulnerabilities/links";

export const DETECTION_SOURCES = ["analyst", "behavior", "missed_threat", "email_threat", "violation", "data_protection", "prompt_injection", "rasp_decision", "vulnerability", "sandbox", "waf", "tetragon"] as const;
export type DetectionSource = (typeof DETECTION_SOURCES)[number];

export type DetectionSeverity = "critical" | "warning" | "info";
/** open: waits for someone; resolved: decided; logged: an event with no workflow of its own. */
export type DetectionStatus = "open" | "resolved" | "logged";

/** A quick action the side panel offers, through the source's own route. */
export type DetectionAction =
	| { kind: "resolve_analyst"; id: string }
	| { kind: "resolve_behavior"; id: string }
	| { kind: "fix_vulnerability"; fingerprint: string };

/**
 * SHIELD: Application security — what enforcement this detection can lead to,
 * through controls that already exist (edge-block-button, edge-rule-actions).
 * Each checks its own permission on the server.
 */
export type DetectionResponse =
	| { kind: "edge"; event: WafEventRow; client: string }
	| { kind: "attack"; app: string; attack: string; rule: string; route: string; source: QueueSource; decisionId: string | null };

export type Detection = {
	/** Unique across sources: `<source>:<id>`. */
	id: string;
	source: DetectionSource;
	severity: DetectionSeverity;
	status: DetectionStatus;
	title: string;
	summary: string;
	/** SHIELD: AI analyst summaries, readable — a report the panel renders as markdown, where there is one. */
	markdown?: string;
	/** The app, tool or sandbox involved; "" when none. */
	app: string;
	/** SHIELD: Application security — every app it applies to, where there can be several. */
	apps?: string[];
	/** SHIELD: app identity — the Edge route it came through, which says which app it is about better than Edge's app name. */
	edgeRoute?: string;
	/** ISO 8601: when it happened, or was last seen. */
	at: string;
	/** Where it is worked: its own tab, focused on it where that tab can be. */
	link: string;
	/** Label and value pairs for the side panel. Never a raw value: each source already masks. */
	facts: [string, string][];
	/** Evidence a case can carry; a source without one opens a case from the title. */
	caseEvidence: { kind: "violation"; ref: string } | null;
	action: DetectionAction | null;
	/** More places to look: the request's trace, the workload's logs. */
	related?: { label: string; href: string }[];
	response?: DetectionResponse;
	/** SHIELD: behavior drill-down — what the panel reads to list the events behind a behavior finding. */
	behavior?: BehaviorDrill;
};

/** SHIELD: behavior drill-down — a behavior finding's signal and the window its events are read over. */
export type BehaviorDrill = { signal: string; dimension: string; start: string; end: string };

export type AnalystFindingLike = { id: string; kind: string; title: string; summary: string; severity: string; confidence: string; status: string; createdAt: string };

const severityOf = (value: string): DetectionSeverity => (value === "critical" || value === "info" ? value : "warning");

export function fromAnalyst(f: AnalystFindingLike, canManage: boolean): Detection {
	const m = getMessage();
	const open = f.status === "new" || f.status === "acknowledged";
	return {
		id: `analyst:${f.id}`,
		source: "analyst",
		severity: severityOf(f.severity),
		status: open ? "open" : "resolved",
		title: f.title || m.DETECTIONS_UNTITLED,
		// SHIELD: AI analyst summaries, readable — a plain line in the list, the report in the panel.
		summary: analystSummaryPreview(f.summary),
		markdown: tidyAnalystSummary(f.summary),
		app: "",
		at: f.createdAt,
		link: detectionViewHref("analyst", { finding: f.id }),
		facts: [
			[m.DETECTIONS_FACT_KIND, (m.ANALYST_KIND_LABELS as Record<string, string>)[f.kind] ?? f.kind],
			[m.DETECTIONS_FACT_CONFIDENCE, f.confidence],
			[m.DETECTIONS_FACT_STATUS, f.status],
		],
		caseEvidence: null,
		action: open && canManage ? { kind: "resolve_analyst", id: f.id } : null,
	};
}

export function fromBehavior(f: BehaviorFindingView, canManage: boolean): Detection {
	const m = getMessage();
	const open = f.status !== "resolved";
	return {
		id: `behavior:${f.id}`,
		source: "behavior",
		severity: severityOf(f.severity),
		status: open ? "open" : "resolved",
		title: findingTitle(f),
		summary: findingSummary(f),
		app: f.entity,
		at: f.lastSeenAt,
		link: `/telemetry/behavior?finding=${encodeURIComponent(f.id)}`,
		facts: [
			[m.DETECTIONS_FACT_OCCURRENCES, f.occurrences.toLocaleString()],
			[m.DETECTIONS_FACT_FIRST_SEEN, f.firstSeenAt],
			[m.DETECTIONS_FACT_STATUS, f.status],
		],
		caseEvidence: null,
		action: open && canManage ? { kind: "resolve_behavior", id: f.id } : null,
		related: behaviorRelated(f),
		behavior: behaviorDrill(f),
	};
}

/** SHIELD: behavior drill-down — the window a finding's events are read over (an hour before it began to just after it was last seen). */
export function behaviorDrill(f: Pick<BehaviorFindingView, "signal" | "dimension" | "firstSeenAt" | "lastSeenAt">, now?: Date): BehaviorDrill {
	const { start, end } = findingWindow(f, now);
	return { signal: f.signal, dimension: f.dimension, start: start.toISOString(), end: end.toISOString() };
}

/**
 * SHIELD: behavior drill-down — where the data behind a behavior finding is:
 * for runtime protection events, the attacks of that type in that app; for
 * every finding, the app's requests and logs over the finding's window
 * (request signals list requests first, log signals logs first).
 */
export function behaviorRelated(f: Pick<BehaviorFindingView, "id" | "signal" | "entity" | "dimension" | "firstSeenAt" | "lastSeenAt">, now?: Date): { label: string; href: string }[] {
	const m = getMessage();
	const out: { label: string; href: string }[] = [];
	if (f.signal === "rasp_events" && f.entity && isRaspAttackType(f.dimension)) {
		const q = new URLSearchParams({ app: f.entity, attack: f.dimension, window: windowCovering(f.firstSeenAt, now?.getTime()) });
		out.push({ label: m.DETECTIONS_BEHAVIOR_SEE_ATTACKS, href: `/security/rasp?${q.toString()}` });
	}
	const links = findingLinks(f, now);
	const traces = { label: m.DETECTIONS_BEHAVIOR_TRACES, href: links.traces };
	const logs = { label: m.DETECTIONS_BEHAVIOR_LOGS, href: links.logs };
	out.push(...(links.primary === "logs" ? [logs, traces] : [traces, logs]));
	return out;
}

/** SHIELD: security consolidation — the source a violations feed row is listed under. */
export const violationSourceOf = (row: Pick<FeedRow, "category">): DetectionSource => (row.category === "sensitive_data" ? "data_protection" : row.category === "prompt_injection" ? "prompt_injection" : "violation");

export function fromViolation(row: FeedRow): Detection {
	const m = getMessage();
	const category = m.UNIFIED_VIOLATIONS_CATEGORY_LABELS[row.category] ?? row.category;
	const outcome = m.UNIFIED_VIOLATIONS_OUTCOME_LABELS[row.outcome] ?? row.outcome;
	const source = violationSourceOf(row);
	return {
		id: `${source}:${row.id}`,
		source,
		severity: severityOf(row.severity),
		status: "logged",
		title: m.DETECTIONS_VIOLATION_TITLE(category, outcome),
		summary: row.summary,
		app: row.tool || row.agent,
		at: row.occurredAt,
		// SHIELD: security drill-down — the violation itself (#19), not the list.
		// SHIELD: security consolidation — a sensitive-data decision opens in the Data protection report (that event);
		// the rest in the violations feed (that violation). Either way the other is a related link.
		link: source === "data_protection" && row.eventId ? detectionViewHref("data_protection", { event: row.eventId }) : detectionViewHref("violation", { violation: row.id }),
		related:
			source === "data_protection" && row.eventId
				? [{ label: m.DETECTIONS_ACTION_OPEN(m.DETECTIONS_SOURCE_LABELS.violation), href: detectionViewHref("violation", { violation: row.id }) }]
				: source === "prompt_injection"
					? [{ label: m.DETECTIONS_OPEN_REPORT(m.DETECTIONS_SOURCE_LABELS.prompt_injection), href: detectionViewHref("prompt_injection") }]
					: [],
		facts: [
			[m.DETECTIONS_FACT_CHANNEL, row.channel],
			[m.DETECTIONS_FACT_KINDS, row.kinds.join(", ") || "—"],
			[m.DETECTIONS_FACT_POLICY, row.policyName || "—"],
		],
		caseEvidence: { kind: "violation", ref: row.id },
		action: null,
	};
}

export function fromRaspDecision(item: RaspQueueItem, canManage = false): Detection {
	const m = getMessage();
	const attack = m.RASP_ATTACK_LABELS[item.attack] ?? item.attack;
	const decided = Boolean(item.decision);
	return {
		id: `rasp_decision:${item.key}`,
		source: "rasp_decision",
		// Monitored attacks went through; one still reported after a decision is as urgent.
		severity: decided && !item.stillReported ? "info" : "critical",
		status: decided && !item.stillReported ? "resolved" : "open",
		title: m.DETECTIONS_RASP_TITLE(attack, item.route || "—"),
		summary: m.DETECTIONS_RASP_SUMMARY(item.events, item.methods.join(", ") || "—"),
		app: item.app,
		at: item.lastSeen,
		link: raspGroupHref(item),
		// SHIELD: security drill-down — the group's latest event, down to its request.
		related: isSecurityEventId(item.example.eventId) ? [{ label: m.SECDRILL_OPEN_LATEST_EVENT, href: securityEventHref("rasp", item.example.eventId, { app: item.app, at: item.lastSeen }) }] : [],
		facts: [
			[m.DETECTIONS_FACT_RULE, item.rule],
			[m.DETECTIONS_FACT_SINK, item.example.sink || "—"],
			[m.DETECTIONS_FACT_INPUT, item.example.inputKey || "—"],
			[m.DETECTIONS_FACT_FIRST_SEEN, item.firstSeen],
		],
		caseEvidence: null,
		action: null,
		// A patch or dismissal in force is changed in the queue; a block here can be undone here.
		...(canManage && item.canBlock && (!item.decision || item.decision.action === "block")
			? { response: { kind: "attack" as const, app: item.app, attack: item.attack, rule: item.rule, route: item.route, source: item.source, decisionId: item.decision?.id ?? null } }
			: {}),
	};
}

export function fromVulnerability(v: RaspVulnerability, canManage: boolean): Detection {
	const m = getMessage();
	const open = v.status === "open" || v.seenSinceFixed;
	return {
		id: `vulnerability:${v.fingerprint}`,
		source: "vulnerability",
		severity: v.seenSinceFixed ? "critical" : open ? "warning" : "info",
		status: open ? "open" : "resolved",
		title: m.DETECTIONS_VULN_TITLE(m.RASP_VULN_RULE_LABEL[v.rule] ?? v.rule, `${v.method} ${v.route}`.trim()),
		summary: m.DETECTIONS_VULN_SUMMARY(v.inputKey, v.sink),
		app: v.apps[0] ?? "",
		apps: v.apps,
		at: v.lastSeen,
		// SHIELD: security drill-down — the finding itself (#19), by its fingerprint.
		link: vulnerabilitiesHref("code", { fingerprint: v.fingerprint }, "runtime"),
		facts: [
			[m.DETECTIONS_FACT_LOCATION, v.location || "—"],
			[m.DETECTIONS_FACT_OCCURRENCES, v.count.toLocaleString()],
			[m.DETECTIONS_FACT_STATUS, m.RASP_VULN_STATUS_LABEL[v.status] ?? v.status],
		],
		caseEvidence: null,
		action: open && canManage ? { kind: "fix_vulnerability", fingerprint: v.fingerprint } : null,
	};
}

/** SHIELD: security drill-down — the decisions page narrowed to one decision: its sandbox, decision and destination, and its time. */
export function sandboxDecisionHref(row: Pick<OpenShellDecisionRow, "sandboxId" | "decision" | "destinationHost" | "time">): string {
	const q = new URLSearchParams();
	if (row.sandboxId) q.set("sandbox", row.sandboxId);
	if (row.decision) q.set("decision", row.decision);
	if (row.destinationHost) q.set("destination", row.destinationHost);
	if (row.time) q.set("at", row.time);
	const query = q.toString();
	return `${detectionViewHref("sandbox")}${query ? `?${query}` : ""}`;
}

export function fromSandbox(row: OpenShellDecisionRow, index: number): Detection {
	const m = getMessage();
	const target = row.destinationHost || row.executable || row.spanName;
	return {
		// Decisions carry no id: their time, sandbox and position in the answer.
		id: `sandbox:${row.time}:${row.sandboxId}:${index}`,
		source: "sandbox",
		severity: row.decision === "deny" ? "warning" : "info",
		status: "logged",
		title: m.DETECTIONS_SANDBOX_TITLE(m.OPENSHELL_DECISION_LABELS[row.decision] ?? row.decision, target || "—"),
		summary: row.reason,
		app: row.sandboxName || row.agent,
		at: row.time,
		// SHIELD: security drill-down — decisions carry no id: the sandbox, decision and destination, with the row's time marked (#19).
		link: sandboxDecisionHref(row),
		facts: [
			[m.DETECTIONS_FACT_POLICY, row.policyRule || "—"],
			[m.DETECTIONS_FACT_AGENT, row.agent || "—"],
		],
		caseEvidence: null,
		action: null,
	};
}

export function fromWafEvent(row: WafEventRow, index: number): Detection {
	const m = getMessage();
	const attacks = row.attacks.map((a) => m.RUNTIME_WAF_ATTACK_LABELS[a] ?? a).join(", ");
	const trace = runtimeTraceHref(row);
	return {
		// Events carry no id: their time, span and position in the answer.
		id: `waf:${row.time}:${row.spanId}:${index}`,
		source: "waf",
		// Monitored attacks went through; a failed check let the request through unchecked.
		severity: row.decision === "monitored" ? "critical" : "warning",
		status: "logged",
		title: m.DETECTIONS_WAF_TITLE(m.RUNTIME_WAF_DECISION_LABELS[row.decision] ?? row.decision, attacks || m.RUNTIME_WAF_NO_CATEGORY, row.route || "—"),
		summary: row.ruleIds.length ? m.DETECTIONS_WAF_SUMMARY(row.ruleIds.length, row.method) : m.RUNTIME_WAF_FAILED_SUMMARY,
		app: row.app,
		...(row.route ? { edgeRoute: row.route } : {}),
		at: row.time,
		link: runtimeEventsHref("waf", { route: row.route, decision: row.decision, window: windowCovering(row.time) }),
		facts: [
			[m.DETECTIONS_FACT_RULE, row.blockingRule || row.ruleIds.join(", ") || "—"],
			[m.RUNTIME_FACT_MODE, m.RUNTIME_WAF_MODE_LABELS[row.mode] ?? (row.mode || "—")],
			[m.RUNTIME_FACT_HOST, [row.namespace, row.pod].filter(Boolean).join("/") || row.host || "—"],
		],
		caseEvidence: null,
		action: null,
		related: trace ? [{ label: m.RUNTIME_OPEN_TRACE, href: trace }] : [],
		response: { kind: "edge", event: row, client: row.clientIp || row.clientNetwork },
	};
}

export function fromTetragonEvent(row: TetragonEventRow, index: number): Detection {
	const m = getMessage();
	const workload = row.workload || row.pod;
	return {
		id: `tetragon:${row.time}:${row.node}:${row.pid}:${index}`,
		source: "tetragon",
		severity: /privilege/i.test(row.policy) ? "critical" : "warning",
		status: "logged",
		title: m.DETECTIONS_TETRAGON_TITLE(row.policy || row.hook || row.event, row.binary || "—"),
		summary: row.filePath ? m.DETECTIONS_TETRAGON_FILE(row.filePath) : row.hook,
		app: workload || row.node,
		at: row.time,
		link: runtimeEventsHref("tetragon", { policy: row.policy, pod: row.pod, window: windowCovering(row.time) }),
		facts: [
			[m.RUNTIME_FACT_ACTION, m.RUNTIME_TETRAGON_ACTION_LABELS[row.action] ?? row.action],
			[m.RUNTIME_FACT_HOOK, row.hook || "—"],
			[m.RUNTIME_FACT_POD, [row.namespace, row.pod].filter(Boolean).join("/") || "—"],
			[m.RUNTIME_FACT_NODE, row.node || "—"],
		],
		caseEvidence: null,
		action: null,
		related: [{ label: m.RUNTIME_OPEN_LOGS, href: tetragonLogsHref(row) }],
	};
}

/** SHIELD: security consolidation — a missed-threats finding: open while the detector still finds it. */
export function fromMissedThreat(f: MissedFinding): Detection {
	const m = getMessage();
	return {
		id: `missed_threat:${f.fingerprint}`,
		source: "missed_threat",
		severity: f.severity,
		status: "open",
		title: f.headline,
		summary: f.why,
		app: f.app,
		at: f.window.end,
		link: detectionViewHref("missed_threat"),
		facts: [
			[m.DETECTIONS_FACT_KIND, (m.MISSED_DETECTOR_LABELS as Record<string, string>)[f.detector] ?? f.detector],
			[m.DETECTIONS_FACT_SUBJECT, f.subject || "—"],
			[m.DETECTIONS_FACT_NEXT_STEP, f.nextStep],
			...f.evidence.slice(0, 4).map((e) => [e.label, e.value.toLocaleString()] as [string, string]),
		],
		caseEvidence: null,
		action: null,
		related: f.evidenceHref ? [{ label: m.DETECTIONS_OPEN_EVIDENCE, href: f.evidenceHref }] : [],
	};
}

const EMAIL_OPEN = new Set(["open", "reported", "quarantined"]);

/** SHIELD: security consolidation — a reported or flagged email (pseudonyms only, as the email screen shows them). */
export function fromEmailThreat(t: ThreatRowView): Detection {
	const m = getMessage();
	return {
		id: `email_threat:${t.id}`,
		source: "email_threat",
		severity: t.verdict === "likely_social_engineering" ? "critical" : t.verdict === "suspicious" ? "warning" : "info",
		status: EMAIL_OPEN.has(t.status) ? "open" : "resolved",
		title: t.headline || m.DETECTIONS_UNTITLED,
		summary: t.reasons[0]?.text ?? "",
		app: "",
		at: t.createdAt,
		link: detectionViewHref("email_threat", { id: t.id, days: "30" }),
		facts: [
			[m.DETECTIONS_FACT_VERDICT, m.EMT_VERDICTS[t.verdict] ?? t.verdict],
			[m.DETECTIONS_FACT_STATUS, m.EMT_STATUSES[t.status] ?? t.status],
			[m.DETECTIONS_FACT_SENDER, t.sender ?? "—"],
			[m.DETECTIONS_FACT_RECIPIENT, t.recipient ?? "—"],
			...(t.campaign ? [[m.DETECTIONS_FACT_CAMPAIGN, t.campaign] as [string, string]] : []),
		],
		caseEvidence: null,
		action: null,
		...(t.caseId ? { related: [{ label: m.DETECTIONS_OPEN_EXISTING_CASE, href: `/cases?case=${encodeURIComponent(t.caseId)}` }] } : {}),
	};
}

const appKey = (app: string) => app.trim().toLowerCase();

/**
 * SHIELD: app identity — how a detection relates to an app: its own, shared
 * (it names only an Edge app or route the app shares with others), or null.
 */
export function detectionMatch(d: Detection, app: string | AppAliases): "own" | "shared" | null {
	const aliases = typeof app === "string" ? ownAliases(app) : app;
	return appMatchOf(aliases, { apps: d.apps?.length ? d.apps : [d.app], ...(d.edgeRoute ? { edgeRoute: d.edgeRoute } : {}) });
}

/** SHIELD: Application security — one app's detections, under any name or Edge route it goes by. */
export function detectionsForApp(items: Detection[], app: string | AppAliases): Detection[] {
	return items.filter((d) => detectionMatch(d, app) !== null);
}

/** SHIELD: Application security — open detections per app, by the same rule as detectionsForApp. Read with openDetectionCount. */
export function openDetectionsByApp(items: Detection[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const d of items) {
		if (d.status !== "open") continue;
		for (const a of d.apps?.length ? d.apps : [d.app]) {
			if (a) counts.set(appKey(a), (counts.get(appKey(a)) ?? 0) + 1);
		}
	}
	return counts;
}
/** SHIELD: app identity — with an app's aliases, the open detections under each of its own names. */
export const openDetectionCount = (counts: Map<string, number>, app: string | AppAliases) =>
	(typeof app === "string" ? [app] : Array.from(new Set(app.names.map(appKey)))).reduce((sum, name) => sum + (counts.get(appKey(name)) ?? 0), 0);

export type DetectionStatusView = "all" | DetectionStatus;
export const DETECTION_STATUS_VIEWS: readonly DetectionStatusView[] = ["open", "all", "resolved", "logged"];

export type DetectionFilters = {
	status: DetectionStatusView;
	sources: ReadonlySet<DetectionSource>;
	severity: "all" | "warning" | "critical";
	query: string;
};

const RANK: Record<DetectionSeverity, number> = { info: 0, warning: 1, critical: 2 };

export function filterDetections(items: Detection[], f: DetectionFilters): Detection[] {
	const q = f.query.trim().toLowerCase();
	return items.filter(
		(d) =>
			(f.status === "all" || d.status === f.status) &&
			f.sources.has(d.source) &&
			(f.severity === "all" || RANK[d.severity] >= RANK[f.severity]) &&
			(!q || `${d.title} ${d.summary} ${d.app}`.toLowerCase().includes(q))
	);
}

/** Open work first, then by severity, newest first. */
export function sortDetections(items: Detection[]): Detection[] {
	const order = (d: Detection) => (d.status === "open" ? 0 : d.status === "logged" ? 1 : 2);
	return [...items].sort((a, b) => order(a) - order(b) || RANK[b.severity] - RANK[a.severity] || b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

export function statusCounts(items: Detection[], f: Omit<DetectionFilters, "status">): Record<DetectionStatusView, number> {
	return Object.fromEntries(DETECTION_STATUS_VIEWS.map((s) => [s, filterDetections(items, { ...f, status: s }).length])) as Record<DetectionStatusView, number>;
}
