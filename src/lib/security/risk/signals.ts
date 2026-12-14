import { SECURITY_KIND_PREFIXES } from "@/lib/automation/shared";
import { THREAT_INTEL_ALERT_KIND } from "@/lib/security/threat-intel/shared";
import { alertDetailHref, caseDetailHref } from "@/lib/investigation/shared";
import { isSecurityEventId, securityEventHref } from "@/lib/security/event-replay/shared";
import { responseRuleHref } from "@/lib/security/rules/view";
import { clientNetworkOf, type RiskCategory, type RiskSignal, type Severity } from "./score";

// SHIELD: risk scoring — turning the records Shield360 already keeps into
// signals about entities. Pure: the store reads the rows (bounded), this maps
// them. People are only ever the keyed pseudonym a case already keeps; an
// address becomes its network, so a score never names one client among many.
//
//   security alerts   detections (by severity), threat-intel matches (by
//                     confidence), anomalies (behavior findings), policy
//                     violations; about the client network, agent or app the
//                     alert's attributes name
//   response actions  auth-failure bursts and other rule actions on a client
//   cases             open cases about a person (pseudonym) by severity

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 200) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const asSeverity = (s: string): Severity => (s === "critical" || s === "warning" ? s : "info");

export const isSecurityKind = (kind: string) => kind === THREAT_INTEL_ALERT_KIND || SECURITY_KIND_PREFIXES.some((p) => (p.endsWith(".") ? kind.startsWith(p) : kind === p || kind.startsWith(`${p}.`)));

/** The prefixes an alert kind must start with to be read at all (the store's query). */
export const RISK_ALERT_PREFIXES = [...SECURITY_KIND_PREFIXES, THREAT_INTEL_ALERT_KIND, "response_rule."];

function categoryOf(kind: string): RiskCategory {
	if (kind === THREAT_INTEL_ALERT_KIND) return "ioc_match";
	if (kind.startsWith("behavior.")) return "anomaly";
	if (kind.startsWith("policy.") || kind.startsWith("guard.") || kind === "models.unapproved_use") return "policy_violation";
	return "detection";
}

export type AlertSignalRow = { id?: string; title?: string; kind: string; severity: string; firedAt: Date; attributes: unknown };

/** The entities an alert is about, from its attributes. */
export function entitiesOfAlert(attributes: unknown): { entityType: RiskSignal["entityType"]; entityKey: string; label: string }[] {
	const a = isObject(attributes) ? attributes : {};
	const out: { entityType: RiskSignal["entityType"]; entityKey: string; label: string }[] = [];
	const address = str(a.clientIp) ?? str(a.client) ?? str(a.address) ?? str(a.sourceIp);
	const network = str(a.clientNetwork) ?? (address ? clientNetworkOf(address) : null);
	const net = network ? (clientNetworkOf(network.split("/")[0]) ?? network) : null;
	if (net) out.push({ entityType: "client_network", entityKey: net, label: net });
	const agent = str(a.agentId, 64) ?? str(a.agent, 80);
	if (agent) out.push({ entityType: "agent", entityKey: agent, label: str(a.agentName, 80) ?? agent });
	const app = str(a.app, 120) ?? str(a.service, 120) ?? str(a["service.name"], 120);
	if (app) out.push({ entityType: "app", entityKey: app, label: app });
	return out;
}

/** SHIELD: risk drill-down — the raw security event an alert names (event replay), as the item view links it. */
function alertEventHref(r: AlertSignalRow, a: Record<string, unknown>): { eventHref?: string } {
	const eventId = typeof a.eventId === "string" ? a.eventId.toLowerCase() : "";
	if (!isSecurityEventId(eventId)) return {};
	const source = r.kind.startsWith("ai_security.") ? "ai_security" : "rasp";
	return { eventHref: securityEventHref(source, eventId, { app: typeof a.app === "string" ? a.app : undefined, at: r.firedAt.toISOString() }) };
}

export function alertSignals(rows: readonly AlertSignalRow[]): RiskSignal[] {
	const out: RiskSignal[] = [];
	for (const r of rows) {
		if (r.kind.startsWith("response_rule.") || !isSecurityKind(r.kind)) continue;
		const a = isObject(r.attributes) ? r.attributes : {};
		const category = categoryOf(r.kind);
		const confidence = typeof a.confidence === "number" ? a.confidence : undefined;
		const ref = r.id ? { ref: { source: "alert" as const, id: r.id, kind: r.kind, title: (r.title ?? r.kind).slice(0, 200), href: alertDetailHref(r.id), ...alertEventHref(r, a) } } : {};
		for (const e of entitiesOfAlert(r.attributes)) out.push({ ...e, category, severity: asSeverity(r.severity), confidence, at: r.firedAt, ...ref });
	}
	return out;
}

export type ResponseSignalRow = { id?: string; ruleId?: string; ruleName?: string; targetKind: string; target: string; trigger: string; outcome: string; createdAt: Date };

export function responseSignals(rows: readonly ResponseSignalRow[]): RiskSignal[] {
	const out: RiskSignal[] = [];
	for (const r of rows) {
		if (r.targetKind !== "client_ip" || r.outcome === "skipped" || r.outcome === "rejected") continue;
		const net = clientNetworkOf(r.target);
		if (!net) continue;
		const category: RiskCategory = r.trigger === "auth_failures" ? "auth_failure" : "containment";
		const ref = r.id ? { ref: { source: "response_action" as const, id: r.id, kind: r.trigger, title: (r.ruleName || r.trigger).slice(0, 200), ...(r.ruleId ? { href: responseRuleHref(r.ruleId) } : {}) } } : {};
		out.push({ entityType: "client_network", entityKey: net, label: net, category, at: r.createdAt, ...ref });
	}
	return out;
}

export type CaseSignalRow = { id?: string; subjectType: string | null; subjectHash: string | null; severity: string; createdAt: Date; updatedAt: Date };

const CASE_SEVERITY: Record<string, Severity> = { critical: "critical", high: "critical", medium: "warning", low: "info" };

/** Open cases about a person: their pseudonym, never a name. */
export function caseSignals(rows: readonly CaseSignalRow[], personLabel: (hash: string) => string): RiskSignal[] {
	const out: RiskSignal[] = [];
	for (const r of rows) {
		if (r.subjectType !== "person" || !r.subjectHash || !/^[0-9a-f]{16,64}$/.test(r.subjectHash)) continue;
		// The case's own title stays on the case (it may name the person); the risk view says only "a case".
		const ref = r.id ? { ref: { source: "case" as const, id: r.id, kind: "case", title: "", href: caseDetailHref(r.id) } } : {};
		out.push({ entityType: "person", entityKey: r.subjectHash, label: personLabel(r.subjectHash), category: "case", severity: CASE_SEVERITY[r.severity] ?? "info", at: r.updatedAt > r.createdAt ? r.updatedAt : r.createdAt, ...ref });
	}
	return out;
}
