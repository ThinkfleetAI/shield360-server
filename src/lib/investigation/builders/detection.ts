// SHIELD: investigation template — one detection event (Detections → event):
// a runtime protection (RASP), AI app security or Edge event, from what the
// event replay read. The timeline is what each layer did to the request, in
// order; the evidence is the request's steps, the client's other requests
// around it and the request's log lines, each opening its trace or logs.
// Pure and client-safe.

import getMessage from "@/constants/messages";
import { traceLogsHref } from "@/lib/platform/logs/links";
import { runtimeTraceHref } from "@/lib/security/runtime-events/shared";
import type { SecurityEventReplay } from "@/lib/security/event-replay/shared";
import { attackLabel, checkLabel, eventSummary, isEnforced, whereOf } from "@/lib/security/event-replay/view";
import { aiSecuritySettingsStep, approveBehaviorStep, blockAddressSteps, investigateActorStep, protectCveStep, raspBlockRuleStep, tuneRaspStep, wafExclusionStep } from "../actions";
import type { EvidenceRow, EvidenceSet } from "../evidence";
import type { KeyFact } from "../shared";
import { uniqueEntities, uniqueSteps, type DetectionLayer, type InvestigationTemplate, type NextStep } from "../template";
import type { TimelineCategory, TimelineEntry } from "../timeline";
import { sortTimeline } from "../timeline";
import type { BuiltInvestigation } from "./alert";
import { entityHref, hardenFor } from "./common";

const layerOf = (data: SecurityEventReplay): DetectionLayer => (data.event.waf ? "edge" : data.event.rasp ? "rasp" : "sdk");

/** The client the replay found: a full address only when the caller may see one. */
function clientOf(data: SecurityEventReplay): { value: string; byAddress: boolean } | null {
	if (data.event.waf?.row.clientIp && data.clientIps) return { value: data.event.waf.row.clientIp, byAddress: true };
	if (data.session && "client" in data.session) return { value: data.session.client, byAddress: data.session.by === "address" };
	if (data.event.waf?.row.clientNetwork) return { value: data.event.waf.row.clientNetwork, byAddress: false };
	return null;
}

/** The record id edits are kept under: the source and the event's id. */
export const detectionRecordId = (data: Pick<SecurityEventReplay, "event">) => `${data.event.source}:${data.event.eventId}`;

export function buildDetectionTemplate(data: SecurityEventReplay): InvestigationTemplate {
	const m = getMessage();
	const { event } = data;
	const layer = layerOf(data);
	const enforced = isEnforced(event);
	const client = clientOf(data);
	const app = event.app || "";
	const cve = event.rasp?.cve || "";
	const route = event.rasp?.route || event.waf?.row.route || "";
	const entities = uniqueEntities([
		app ? { kind: "app", value: app, href: entityHref("app", app) } : null,
		route ? { kind: "route", value: [event.rasp?.method || event.waf?.row.method, route].filter(Boolean).join(" ") } : null,
		event.waf?.row.host ? { kind: "host", value: event.waf.row.host } : null,
		client ? { kind: client.byAddress ? "ip" : "network", value: client.value, href: entityHref(client.byAddress ? "ip" : "network", client.value) } : null,
		cve ? { kind: "cve", value: cve } : null,
		event.ai?.tool ? { kind: "tool", value: event.ai.tool } : null,
		event.ai?.server ? { kind: "tool", value: event.ai.server } : null,
	]);

	const why = [enforced ? m.INVT_WHY_BLOCKED : m.INVT_WHY_NOT_BLOCKED];
	if (cve) why.push(m.INVT_DETECTION_WHY_CVE(cve));
	if (event.rasp?.count && event.rasp.count > 1) why.push(m.INVT_ALERT_WHY_REPEATS(event.rasp.count));
	const severity = enforced ? "medium" : "high";

	const how = [m.INVT_HOW_LAYER(m.INVT_LAYER_LABELS[layer])];
	if (event.rasp) how.push(m.INVT_DETECTION_HOW_RASP(attackLabel(event, m), event.rasp.sink, event.rasp.source, event.rasp.mode, event.rasp.decision));
	else if (event.ai) how.push(m.INVT_DETECTION_HOW_AI(checkLabel(event.ai.check, m), event.ai.mode, event.ai.action));
	else if (event.waf) how.push(m.INVT_DETECTION_HOW_WAF(attackLabel(event, m), event.waf.row.score, event.waf.row.threshold, event.waf.row.ruleIds.slice(0, 5).join(", ")));
	how.push(data.request.link === "exact" ? m.SECURITY_EVENT_LINK_EXACT : data.request.link === "best_effort" ? m.SECURITY_EVENT_LINK_BEST_EFFORT : m.SECURITY_EVENT_LINK_NONE);

	const expected: (NextStep | null)[] = [];
	if (event.rasp && app) expected.push(event.rasp.attack === "novel_behavior" ? approveBehaviorStep(app) : tuneRaspStep(app));
	if (event.waf) expected.push(wafExclusionStep());
	if (event.ai && app) expected.push(aiSecuritySettingsStep(app));

	const notExpected: (NextStep | null)[] = [];
	if (client?.byAddress) notExpected.push(...blockAddressSteps(client.value, null));
	if (event.rasp && app && !enforced) notExpected.push(raspBlockRuleStep(app, { route: event.rasp.route, attack: event.rasp.attack }));
	if (cve) notExpected.push(protectCveStep(cve));
	if (client) notExpected.push(investigateActorStep(client.byAddress ? "ip" : "network", client.value));

	const rule = event.rasp?.rule || event.waf?.row.blockingRule || event.waf?.row.rule || event.ai?.rules || null;
	return {
		what: { text: eventSummary(event, m) },
		where: { entities },
		when: { firstSeen: event.occurredAt, lastSeen: event.occurredAt },
		why: { text: why.join(" "), severity },
		how: { layer, ruleId: rule, ruleName: rule ? attackLabel(event, m) : null, ruleHref: null, text: how.join(" ") },
		next: { expected: uniqueSteps(expected), notExpected: uniqueSteps(notExpected) },
		harden: { items: hardenFor(layer, { app }) },
	};
}

const STEP_CATEGORY: Record<string, TimelineCategory> = { edge_request: "automation", edge_event: "action", edge_response: "automation", span: "automation", check: "action", outcome: "status" };

/** What each layer did, in order: Edge, the app's spans, the check and the outcome. */
export function detectionTimeline(data: SecurityEventReplay, audit: TimelineEntry[] = []): TimelineEntry[] {
	const m = getMessage();
	const steps: TimelineEntry[] = data.request.steps.map((s) => ({
		id: `step:${s.id}`,
		at: s.at,
		category: STEP_CATEGORY[s.kind] ?? "automation",
		actor: { type: "system", name: m.INVT_LAYER_LABELS[s.layer === "runtime" ? (data.event.ai ? "sdk" : "rasp") : s.layer === "edge" ? "edge" : "platform"] },
		title: m.INVT_DETECTION_STEP_LABELS[s.kind] ?? s.kind,
		detail: [s.name, s.method, s.route || s.path, s.status ? String(s.status) : "", s.decision, s.rule].filter(Boolean).join(" · ") || null,
		href: s.traceId && s.spanId ? runtimeTraceHref({ traceId: s.traceId, spanId: s.spanId }) : null,
	}));
	if (!steps.length) steps.push({ id: "step:event", at: data.event.occurredAt, category: "action", actor: { type: "system", name: m.INVT_LAYER_LABELS[layerOf(data)] }, title: eventSummary(data.event, m) });
	return sortTimeline([...steps, ...audit]);
}

export function detectionEvidence(data: SecurityEventReplay): EvidenceSet {
	const m = getMessage();
	const C = m.INVT_EVIDENCE_COLUMNS;
	const O = m.INVT_EVIDENCE_ORIGIN;
	const rows: EvidenceRow[] = [];
	for (const s of data.request.steps) {
		const href = s.traceId && s.spanId ? runtimeTraceHref({ traceId: s.traceId, spanId: s.spanId }) : null;
		rows.push({
			id: `step:${s.id}`,
			values: { at: s.at, origin: O.request, layer: s.layer, name: s.name, method: s.method ?? null, route: s.route || s.path || null, status: s.status ?? null, decision: s.decision ?? null, rule: s.rule ?? null, durationMs: s.durationMs ?? null, traceId: s.traceId ?? null, service: s.service ?? null },
			href,
			hrefLabel: href ? m.INVT_EVIDENCE_OPEN_TRACE : null,
		});
	}
	if (data.session && "requests" in data.session) {
		for (const r of data.session.requests) {
			const href = r.traceId ? traceLogsHref({ traceId: r.traceId, around: r.at }) : null;
			rows.push({
				id: `session:${r.traceId || r.at}:${r.path}`,
				values: { at: r.at, origin: O.session, layer: "edge", name: r.host, method: r.method, route: r.route || r.path, status: r.status, decision: r.decisions.join(", ") || null, rule: r.rules.join(", ") || null, durationMs: r.durationMs, traceId: r.traceId || null, service: null },
				href,
				hrefLabel: href ? m.INVT_EVIDENCE_OPEN_LOGS : null,
			});
		}
	}
	if (data.logs?.state === "ok") {
		for (const [i, l] of data.logs.lines.entries()) {
			const traceId = data.request.traceId || data.event.traceId;
			const href = traceId ? traceLogsHref({ traceId, spanId: l.spanId || null, around: l.at }) : null;
			rows.push({
				id: `log:${i}:${l.at}`,
				values: { at: l.at, origin: O.log, layer: "app", name: l.body.slice(0, 300), method: null, route: null, status: null, decision: l.severity, rule: null, durationMs: null, traceId: traceId || null, service: l.service },
				href,
				hrefLabel: href ? m.INVT_EVIDENCE_OPEN_LOGS : null,
			});
		}
	}
	const notes = [data.hidden.includes("edge") ? m.SECURITY_EVENT_HIDDEN_EDGE : "", data.hidden.includes("spans") ? m.SECURITY_EVENT_HIDDEN_SPANS : "", data.logs?.state === "hidden" ? m.INVT_EVIDENCE_LOGS_HIDDEN : ""].filter(Boolean);
	return {
		columns: [
			{ key: "at", label: C.time, time: true },
			{ key: "origin", label: C.origin },
			{ key: "layer", label: C.layer },
			{ key: "name", label: C.name },
			{ key: "method", label: C.method, mono: true },
			{ key: "route", label: C.route, mono: true },
			{ key: "status", label: C.status },
			{ key: "decision", label: C.decision },
			{ key: "rule", label: C.rule, mono: true, visible: false },
			{ key: "service", label: C.service, visible: false },
			{ key: "durationMs", label: C.durationMs, visible: false },
			{ key: "traceId", label: C.traceId, mono: true, visible: false },
		],
		rows,
		truncated: !!(data.session && "truncated" in data.session && data.session.truncated) || !!data.logs?.truncated,
		note: notes.join(" ") || null,
	};
}

export function detectionFacts(data: SecurityEventReplay): KeyFact[] {
	const m = getMessage();
	const F = m.INVT_FACTS;
	const { event } = data;
	const enforced = isEnforced(event);
	const facts: KeyFact[] = [
		{ key: "source", label: F.source, value: m.SECURITY_EVENT_SOURCE_LABELS[event.source] ?? event.source },
		{ key: "outcome", label: F.outcome, value: enforced ? m.INVT_OUTCOME.blocked : m.INVT_OUTCOME.allowed, tone: enforced ? "ok" : "danger" },
		{ key: "app", label: F.app, value: event.app || "—" },
		{ key: "where", label: F.where, value: whereOf(event) || "—", mono: true },
		{ key: "at", label: F.firstSeen, value: event.occurredAt, time: true },
		{ key: "eventId", label: F.eventId, value: event.eventId, mono: true },
	];
	return facts;
}

export function buildDetectionInvestigation(data: SecurityEventReplay, audit: TimelineEntry[] = []): BuiltInvestigation {
	const m = getMessage();
	const enforced = isEnforced(data.event);
	return {
		title: eventSummary(data.event, m),
		severity: enforced ? "medium" : "high",
		status: { label: enforced ? m.INVT_OUTCOME.blocked : m.INVT_OUTCOME.allowed, tone: enforced ? "ok" : "danger" },
		facts: detectionFacts(data),
		template: buildDetectionTemplate(data),
		timeline: detectionTimeline(data, audit),
		evidence: detectionEvidence(data),
		listHref: "/detections",
	};
}
