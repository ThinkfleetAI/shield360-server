// SHIELD: investigation template — one alert (Alerts → Inbox). Filled from the
// alert's kind, severity, rule and attributes; the timeline from its own
// lifecycle (fired, repeats, notifications, acknowledgement, snooze,
// escalation, resolution) and the audit log; the evidence is the alert's
// occurrence with every attribute, linked to the record it came from.
// Pure and client-safe.

import getMessage from "@/constants/messages";
import type { AlertView } from "@/lib/alerts/shared";
import { isSecurityEventId, securityEventHref } from "@/lib/security/event-replay/shared";
import {
	blockAddressSteps,
	investigateActorStep,
	maintenanceWindowStep,
	openSourceStep,
	protectCveStep,
	raspBlockRuleStep,
	revokeAgentStep,
	silenceAlertStep,
	tuneAlertRuleStep,
	tuneDetectionRuleStep,
	tuneRaspStep,
	approveBehaviorStep,
	detectionRuleHref,
} from "../actions";
import { columnsFromValues, type EvidenceSet } from "../evidence";
import type { InvestigationBundle, KeyFact } from "../shared";
import { internalPath, uniqueEntities, uniqueSteps, type InvestigationTemplate, type NextStep } from "../template";
import { mergeTimelines, type TimelineEntry } from "../timeline";
import { entitiesFromAttributes, firstOf, hardenFor, layerOfAlertKind, severityOfAlert } from "./common";

export type BuiltInvestigation = Pick<InvestigationBundle, "title" | "severity" | "status" | "facts" | "template" | "timeline" | "evidence" | "listHref">;

export type AlertDeliveryView = { id: string; channelName: string | null; channelType: string | null; action: string; status: string; at: string };

export type AlertInvestigationInput = {
	alert: AlertView;
	kind: { description: string; source: "rule" | "event" } | null;
	deliveries: AlertDeliveryView[];
	/** Changes recorded in the audit log about this alert, already as timeline entries. */
	audit: TimelineEntry[];
	analystFindingId?: string | null;
};

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

export function alertStatus(alert: AlertView): InvestigationBundle["status"] {
	const S = getMessage().INVT_ALERT_STATUS;
	if (alert.status === "resolved") return { label: S.resolved, tone: "ok" };
	if (alert.acknowledgedAt) return { label: S.acknowledged, tone: "neutral" };
	return { label: S.firing, tone: alert.severity === "critical" ? "danger" : "warn" };
}

/** The rule an alert names: its alert rule, or the detection or RASP rule in its attributes. */
function ruleOf(alert: AlertView): { id: string | null; name: string | null; href: string | null } {
	const a = alert.attributes;
	if (alert.kind === "detection.match" && str(a.ruleId)) return { id: str(a.ruleId), name: null, href: detectionRuleHref(str(a.ruleId)) };
	if (str(a.rule)) return { id: str(a.rule), name: str(a.rule), href: null };
	if (alert.ruleId) return { id: alert.ruleId, name: null, href: "/alerts/rules" };
	return { id: null, name: null, href: null };
}

export function buildAlertTemplate(input: AlertInvestigationInput): InvestigationTemplate {
	const m = getMessage();
	const { alert } = input;
	const a = alert.attributes;
	const layer = layerOfAlertKind(alert.kind, input.kind?.source);
	const entities = uniqueEntities([...entitiesFromAttributes(a)]);
	const app = firstOf(entities, "app") ?? firstOf(entities, "service");
	const ip = firstOf(entities, "ip");
	const agent = firstOf(entities, "agent");
	const cve = str(a.cve) || str(a.advisory);
	const rule = ruleOf(alert);
	const kindText = input.kind?.description ?? alert.kind;

	const expected: (NextStep | null)[] = [];
	const notExpected: (NextStep | null)[] = [];
	if (alert.status === "firing") expected.push(silenceAlertStep());
	if (alert.kind === "detection.match" && rule.id) expected.push(tuneDetectionRuleStep(rule.id));
	if (alert.kind === "rasp.attack" && app) expected.push(tuneRaspStep(app));
	if (alert.kind === "behavior.finding" && app) expected.push(approveBehaviorStep(app));
	if (alert.ruleId) expected.push(tuneAlertRuleStep());
	expected.push(maintenanceWindowStep());

	if (ip) notExpected.push(...blockAddressSteps(ip, app));
	if (alert.kind === "rasp.attack" && app && str(a.decision) !== "blocked") notExpected.push(raspBlockRuleStep(app, { route: str(a.route), attack: str(a.attack) }));
	if (ip) notExpected.push(investigateActorStep("ip", ip));
	if (agent || layer === "agent_authorization") notExpected.push(revokeAgentStep(agent));
	if (cve || layer === "vulnerability") notExpected.push(protectCveStep(cve || null));
	notExpected.push(openSourceStep(internalPath(alert.link)));

	const why = [m.INVT_WHY_SEVERITY[severityOfAlert(alert.severity)]];
	if (alert.occurrences > 1) why.push(m.INVT_ALERT_WHY_REPEATS(alert.occurrences));
	if (alert.kind === "rasp.attack") why.push(str(a.decision) === "blocked" ? m.INVT_WHY_BLOCKED : m.INVT_WHY_NOT_BLOCKED);
	if (alert.escalatedAt) why.push(m.INVT_ALERT_WHY_ESCALATED);

	const how = [m.INVT_HOW_LAYER(m.INVT_LAYER_LABELS[layer]), m.INVT_ALERT_HOW_KIND(kindText, input.kind?.source === "rule")];
	if (alert.value !== null && alert.value !== undefined) how.push(m.INVT_ALERT_HOW_VALUE(alert.value, a.threshold === undefined ? null : Number(a.threshold)));
	if (str(a.signal)) how.push(m.INVT_ALERT_HOW_SIGNAL(str(a.signal), Number(a.windowMinutes) || null));

	return {
		what: { text: [alert.title, alert.body].filter(Boolean).join(". ").slice(0, 2000) },
		where: { entities },
		when: { firstSeen: alert.firedAt, lastSeen: alert.lastSeenAt },
		why: { text: why.join(" "), severity: severityOfAlert(alert.severity) },
		how: { layer, ruleId: rule.id, ruleName: rule.name, ruleHref: rule.href, text: how.join(" ") },
		next: { expected: uniqueSteps(expected), notExpected: uniqueSteps(notExpected) },
		harden: { items: hardenFor(layer, { app, agentId: agent }) },
	};
}

export function alertTimeline(input: AlertInvestigationInput): TimelineEntry[] {
	const m = getMessage();
	const T = m.INVT_TIMELINE;
	const { alert } = input;
	const out: TimelineEntry[] = [{ id: "alert:fired", at: alert.firedAt, category: "automation", actor: { type: "system", name: null }, title: T.alertFired(input.kind?.description ?? alert.kind) }];
	if (alert.occurrences > 1) out.push({ id: "alert:repeat", at: alert.lastSeenAt, category: "automation", actor: { type: "system", name: null }, title: T.alertRepeated(alert.occurrences) });
	if (alert.escalatedAt) out.push({ id: "alert:escalated", at: alert.escalatedAt, category: "notification", actor: { type: "system", name: null }, title: T.alertEscalated });
	if (alert.acknowledgedAt) out.push({ id: "alert:ack", at: alert.acknowledgedAt, category: "status", actor: { type: "person", name: alert.acknowledgedByEmail }, title: T.alertAcknowledged, detail: alert.acknowledgedUntil ? T.until(alert.acknowledgedUntil) : null });
	if (alert.resolvedAt) out.push({ id: "alert:resolved", at: alert.resolvedAt, category: "status", actor: { type: "system", name: null }, title: T.alertResolved });
	if (input.analystFindingId) out.push({ id: "alert:analyst", at: alert.lastSeenAt, category: "automation", actor: { type: "ai", name: null }, title: T.analystFinding, href: `/analyst/findings?finding=${encodeURIComponent(input.analystFindingId)}` });
	for (const d of input.deliveries) {
		out.push({
			id: `delivery:${d.id}`,
			at: d.at,
			category: "notification",
			actor: { type: "system", name: null },
			title: T.delivery(d.action, d.status),
			detail: [d.channelName, d.channelType].filter(Boolean).join(" · ") || null,
			href: "/alerts/channels",
		});
	}
	return mergeTimelines(out, input.audit);
}

export function alertEvidence(alert: AlertView): EvidenceSet {
	const m = getMessage();
	const C = m.INVT_EVIDENCE_COLUMNS;
	const a = alert.attributes;
	const eventId = str(a.eventId);
	const app = str(a.app);
	const href =
		eventId && isSecurityEventId(eventId) && alert.kind === "rasp.attack"
			? securityEventHref("rasp", eventId, { app, at: alert.lastSeenAt })
			: internalPath(alert.link);
	const values: Record<string, string | number | boolean | null> = {
		at: alert.firedAt,
		lastSeen: alert.lastSeenAt,
		kind: alert.kind,
		severity: alert.severity,
		occurrences: alert.occurrences,
		value: alert.value,
	};
	for (const [key, v] of Object.entries(a)) values[`attr.${key}`] = v as string | number | boolean;
	const rows = [{ id: alert.id, values, href, hrefLabel: href ? m.INVT_EVIDENCE_OPEN_SOURCE : null }];
	const leading = [
		{ key: "at", label: C.time, time: true },
		{ key: "lastSeen", label: C.lastSeen, time: true },
		{ key: "kind", label: C.kind, mono: true },
		{ key: "severity", label: C.severity },
		{ key: "occurrences", label: C.count },
		{ key: "value", label: C.value, visible: alert.value !== null },
	];
	return { columns: columnsFromValues(leading, rows, (key) => key.replace(/^attr\./, "")), rows, truncated: false, note: null };
}

export function alertFacts(alert: AlertView, kindDescription: string | null): KeyFact[] {
	const F = getMessage().INVT_FACTS;
	const facts: KeyFact[] = [
		{ key: "severity", label: F.severity, value: alert.severity, tone: alert.severity === "critical" ? "danger" : alert.severity === "warning" ? "warn" : "neutral" },
		{ key: "kind", label: F.kind, value: kindDescription ?? alert.kind },
		{ key: "fired", label: F.firstSeen, value: alert.firedAt, time: true },
		{ key: "lastSeen", label: F.lastSeen, value: alert.lastSeenAt, time: true },
		{ key: "occurrences", label: F.occurrences, value: String(alert.occurrences) },
	];
	if (alert.acknowledgedByEmail) facts.push({ key: "acknowledgedBy", label: F.acknowledgedBy, value: alert.acknowledgedByEmail });
	if (alert.snoozedUntil && Date.parse(alert.snoozedUntil) > Date.now()) facts.push({ key: "snoozedUntil", label: F.snoozedUntil, value: alert.snoozedUntil, time: true });
	return facts;
}

export function buildAlertInvestigation(input: AlertInvestigationInput): BuiltInvestigation {
	return {
		title: input.alert.title,
		severity: severityOfAlert(input.alert.severity),
		status: alertStatus(input.alert),
		facts: alertFacts(input.alert, input.kind?.description ?? null),
		template: buildAlertTemplate(input),
		timeline: alertTimeline(input),
		evidence: alertEvidence(input.alert),
		listHref: "/alerts",
	};
}
