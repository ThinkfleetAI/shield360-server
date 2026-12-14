// SHIELD: investigation template — one incident (Alerts → Incidents): the
// alerts it gathered, its escalation policy and its own timeline (triggered,
// alerts added, notified, escalated, acknowledged, resolved, notes). Pure and
// client-safe.

import getMessage from "@/constants/messages";
import type { IncidentDetailView } from "@/lib/incidents/shared";
import { blockAddressSteps, investigateActorStep, maintenanceWindowStep, onCallStep, openRelatedStep, resolveIncidentStep, tuneAlertRuleStep } from "../actions";
import type { EvidenceSet } from "../evidence";
import { alertDetailHref, type InvestigationBundle, type KeyFact } from "../shared";
import { uniqueEntities, uniqueSteps, type InvestigationTemplate, type NextStep } from "../template";
import { mergeTimelines, type TimelineCategory, type TimelineEntry } from "../timeline";
import type { BuiltInvestigation } from "./alert";
import { entitiesFromAttributes, firstOf, hardenFor, layerOfAlertKind, severityOfAlert } from "./common";

export type IncidentInvestigationInput = {
	incident: IncidentDetailView;
	/** The attributes of the incident's alerts, by alert id (read in the same organization and project). */
	attributes: Record<string, Record<string, unknown>>;
	audit: TimelineEntry[];
};

/** The incidents list with this incident open, where it is acknowledged, noted and resolved. */
export const incidentListHref = (id: string) => `/alerts/incidents?incident=${encodeURIComponent(id)}`;

const CATEGORY: Record<string, TimelineCategory> = {
	triggered: "automation",
	alert_added: "automation",
	severity_raised: "automation",
	notified: "notification",
	escalated: "notification",
	acknowledged: "status",
	resolved: "status",
	reopened: "status",
	note: "note",
	grouping_closed: "automation",
};

export function incidentStatus(incident: IncidentDetailView): InvestigationBundle["status"] {
	const S = getMessage().INVT_INCIDENT_STATUS;
	if (incident.status === "resolved") return { label: S.resolved, tone: "ok" };
	if (incident.status === "acknowledged") return { label: S.acknowledged, tone: "neutral" };
	return { label: S.triggered, tone: incident.severity === "critical" ? "danger" : "warn" };
}

export function buildIncidentTemplate(input: IncidentInvestigationInput): InvestigationTemplate {
	const m = getMessage();
	const { incident } = input;
	const kinds = Array.from(new Set(incident.alerts.map((a) => a.kind)));
	const layer = kinds.length ? layerOfAlertKind(kinds[0]) : "alert_rule";
	const entities = uniqueEntities([
		incident.service ? { kind: "service", value: incident.service } : null,
		...incident.alerts.flatMap((a) => entitiesFromAttributes(input.attributes[a.id])),
	]);
	const ip = firstOf(entities, "ip");
	const app = firstOf(entities, "app") ?? (incident.service || null);
	const why = [m.INVT_WHY_SEVERITY[severityOfAlert(incident.severity)], m.INVT_INCIDENT_WHY_ALERTS(incident.alertCount)];
	if (incident.escalationLevel > 0) why.push(m.INVT_INCIDENT_WHY_ESCALATED(incident.escalationLevel));
	if (incident.similar.length) why.push(m.INVT_INCIDENT_WHY_SIMILAR(incident.similar.length));

	const how = [m.INVT_HOW_LAYER(m.INVT_LAYER_LABELS[layer]), m.INVT_INCIDENT_HOW(incident.alertCount, kinds.join(", "), incident.policyName)];

	const expected: (NextStep | null)[] = [resolveIncidentStep(incidentListHref(incident.id)), tuneAlertRuleStep(), maintenanceWindowStep()];
	const notExpected: (NextStep | null)[] = [];
	if (incident.status !== "resolved") notExpected.push({ ...resolveIncidentStep(incidentListHref(incident.id)), key: "open_source", label: m.INVT_STEP_ACK_INCIDENT, detail: m.INVT_STEP_DETAIL_ACK_INCIDENT });
	if (ip) notExpected.push(...blockAddressSteps(ip, app), investigateActorStep("ip", ip));
	notExpected.push(onCallStep());
	const fix = incident.similar.find((s) => s.fixKind !== "false_positive");
	if (fix) notExpected.push(openRelatedStep(m.INVT_STEP_SIMILAR_FIX(m.INCIDENT_FIX_KINDS[fix.fixKind] ?? fix.fixKind), incidentDetailPath(fix.incidentId)));

	return {
		what: { text: m.INVT_INCIDENT_WHAT(incident.title, incident.alertCount, incident.service) },
		where: { entities },
		when: { firstSeen: incident.triggeredAt, lastSeen: incident.lastAlertAt },
		why: { text: why.join(" "), severity: severityOfAlert(incident.severity) },
		how: { layer, ruleId: incident.policyId, ruleName: incident.policyName, ruleHref: incident.policyId ? "/alerts/on-call" : null, text: how.join(" ") },
		next: { expected: uniqueSteps(expected), notExpected: uniqueSteps(notExpected) },
		harden: { items: hardenFor(layer, { app }) },
	};
}

const incidentDetailPath = (id: string) => `/alerts/incidents/${encodeURIComponent(id)}`;

/** One incident timeline entry in words, as the incidents list says it. */
export function incidentEventText(entry: IncidentDetailView["timeline"][number]): string {
	const m = getMessage();
	const who = entry.actorEmail || (entry.actorType === "system" ? m.INCIDENT_ACTOR_SYSTEM : entry.actorType === "link" ? m.INCIDENT_ACTOR_LINK : m.INCIDENT_ACTOR_SOMEONE);
	const d = entry.detail || {};
	switch (entry.type) {
		case "triggered":
			return m.INCIDENT_TIMELINE_TRIGGERED(String(d.kind || ""));
		case "alert_added":
			return m.INCIDENT_TIMELINE_ALERT_ADDED(String(d.kind || ""));
		case "severity_raised":
			return m.INCIDENT_TIMELINE_SEVERITY(String(d.to || ""));
		case "notified":
			return m.INCIDENT_TIMELINE_NOTIFIED(Number(d.channels || 0), Number(d.people || 0));
		case "escalated":
			return m.INCIDENT_TIMELINE_ESCALATED(Number(d.level || 0), Number(d.channels || 0), Number(d.people || 0));
		case "acknowledged":
			return m.INCIDENT_TIMELINE_ACKNOWLEDGED(who);
		case "resolved":
			return d.auto ? m.INCIDENT_TIMELINE_AUTO_RESOLVED : m.INCIDENT_TIMELINE_RESOLVED(who);
		case "note":
			return m.INCIDENT_TIMELINE_NOTE(who);
		case "grouping_closed":
			return m.INCIDENT_TIMELINE_GROUPING_CLOSED(Number(d.windowMinutes || 0));
		default:
			return entry.type;
	}
}

export function incidentTimeline(input: IncidentInvestigationInput): TimelineEntry[] {
	const m = getMessage();
	const out: TimelineEntry[] = input.incident.timeline.map((e) => ({
		id: `incident:${e.id}`,
		at: e.createdAt,
		category: CATEGORY[e.type] ?? "action",
		actor: { type: e.actorType === "system" ? "system" : "person", name: e.actorEmail },
		title: incidentEventText(e),
		detail: e.message,
	}));
	return mergeTimelines(out, input.audit);
}

export function incidentEvidence(incident: IncidentDetailView, attributes: Record<string, Record<string, unknown>>): EvidenceSet {
	const m = getMessage();
	const C = m.INVT_EVIDENCE_COLUMNS;
	const rows = incident.alerts.map((a) => {
		const attrs = attributes[a.id] ?? {};
		const pick = (k: string) => (typeof attrs[k] === "string" || typeof attrs[k] === "number" ? (attrs[k] as string | number) : null);
		return {
			id: a.id,
			values: { at: a.firedAt, resolvedAt: a.resolvedAt, kind: a.kind, severity: a.severity, status: a.status, title: a.title, app: pick("app") ?? pick("service"), rule: pick("rule") ?? pick("ruleId") },
			href: alertDetailHref(a.id),
			hrefLabel: m.INVT_EVIDENCE_OPEN_ALERT,
		};
	});
	return {
		columns: [
			{ key: "at", label: C.time, time: true },
			{ key: "title", label: C.title },
			{ key: "kind", label: C.kind, mono: true },
			{ key: "severity", label: C.severity },
			{ key: "status", label: C.status },
			{ key: "app", label: C.app },
			{ key: "rule", label: C.rule, mono: true, visible: false },
			{ key: "resolvedAt", label: C.resolvedAt, time: true, visible: false },
		],
		rows,
		truncated: incident.alerts.length < incident.alertCount,
		note: null,
	};
}

export function incidentFacts(incident: IncidentDetailView): KeyFact[] {
	const F = getMessage().INVT_FACTS;
	const facts: KeyFact[] = [
		{ key: "severity", label: F.severity, value: incident.severity, tone: incident.severity === "critical" ? "danger" : "warn" },
		{ key: "service", label: F.service, value: incident.service || "—" },
		{ key: "alerts", label: F.alerts, value: String(incident.alertCount) },
		{ key: "triggered", label: F.firstSeen, value: incident.triggeredAt, time: true },
		{ key: "lastAlert", label: F.lastSeen, value: incident.lastAlertAt, time: true },
	];
	if (incident.policyName) facts.push({ key: "policy", label: F.policy, value: incident.policyName, href: "/alerts/on-call" });
	if (incident.acknowledgedByEmail) facts.push({ key: "acknowledgedBy", label: F.acknowledgedBy, value: incident.acknowledgedByEmail });
	return facts;
}

export function buildIncidentInvestigation(input: IncidentInvestigationInput): BuiltInvestigation {
	return {
		title: input.incident.title,
		severity: severityOfAlert(input.incident.severity),
		status: incidentStatus(input.incident),
		facts: incidentFacts(input.incident),
		template: buildIncidentTemplate(input),
		timeline: incidentTimeline(input),
		evidence: incidentEvidence(input.incident, input.attributes),
		listHref: incidentListHref(input.incident.id),
	};
}
