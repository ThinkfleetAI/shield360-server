import { isAlertSeverity, severityAtLeast } from "@/lib/alerts/kinds";
import {
	SECURITY_KIND_PREFIXES,
	SLO_BURN_KIND,
	type AutomationEvent,
	type RunSubject,
	type WorkflowConditions,
	type WorkflowTrigger,
} from "@/lib/automation/shared";

// SHIELD: automation workflows — whether an event matches a workflow, and the
// key that makes one run per workflow and event. Pure, so it is tested
// without a database.

export type TriggerEvent = {
	organisationId: string;
	projectId: string;
	/** The alert's rule, for maintenance windows that cover some rules; absent for a problem. */
	ruleId?: string | null;
	/** The environment the event belongs to; null for a project-wide alert. */
	databaseConfigId: string | null;
	event: AutomationEvent;
	subject: RunSubject;
	/** The alert's stored attributes (empty for a problem). Read, never copied into a run. */
	attributes: Record<string, unknown>;
};

const kindMatches = (pattern: string, kind: string) => (pattern.endsWith(".*") ? kind.startsWith(pattern.slice(0, -1)) : pattern === kind);

export const isSecurityKind = (kind: string) => SECURITY_KIND_PREFIXES.some((p) => (p.endsWith(".") ? kind.startsWith(p) : kind === p));

/** Whether the trigger's type, events and kinds take this event. */
export function triggerMatches(trigger: WorkflowTrigger, ev: Pick<TriggerEvent, "event" | "subject">): boolean {
	if (!trigger.events.includes(ev.event)) return false;
	const { type, kind } = ev.subject;
	switch (trigger.type) {
		case "problem":
			return type === "problem";
		case "slo_burn":
			return type === "alert" && kind === SLO_BURN_KIND;
		case "security":
			return type === "alert" && isSecurityKind(kind);
		case "alert":
			return type === "alert" && (!trigger.kinds.length || trigger.kinds.some((p) => kindMatches(p, kind)));
	}
}

const lower = (s: string) => s.trim().toLowerCase();

function attributeText(attributes: Record<string, unknown>, keys: string[]): string {
	for (const key of keys) {
		const v = attributes[key];
		if (typeof v === "string" && v.trim()) return v.trim();
	}
	return "";
}

/**
 * Whether the conditions hold. A condition the event cannot answer (a label
 * on a problem, an environment an alert does not name) does not hold: a
 * workflow narrowed to production never runs for an event of unknown place.
 */
export function conditionsMatch(cond: WorkflowConditions, ev: Pick<TriggerEvent, "subject" | "attributes">): boolean {
	const severity = isAlertSeverity(ev.subject.severity) ? ev.subject.severity : "info";
	if (!severityAtLeast(severity, cond.minSeverity)) return false;
	if (cond.services.length) {
		const service = lower(ev.subject.service);
		if (!service || !cond.services.some((s) => lower(s) === service)) return false;
	}
	if (cond.environments.length) {
		const env = lower(attributeText(ev.attributes, ["environment", "deployment.environment", "deploymentEnvironment", "env"]));
		if (!env || !cond.environments.some((e) => lower(e) === env)) return false;
	}
	for (const label of cond.labels) {
		const v = ev.attributes[label.key];
		if (v === undefined || v === null || String(v) !== label.value) return false;
	}
	return true;
}

/**
 * What makes a run unique for a workflow: the subject, the event and, for an
 * escalation, the severity it reached. A retried or re-raised trigger has the
 * same key, so it never runs twice; a second escalation to a new severity is
 * a new event.
 */
export function eventKeyOf(ev: Pick<TriggerEvent, "event" | "subject">): string {
	const base = `${ev.subject.type}:${ev.subject.id}:${ev.event}`;
	return ev.event === "escalated" ? `${base}:${ev.subject.severity}` : base;
}
