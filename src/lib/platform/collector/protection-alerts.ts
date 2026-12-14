import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { emitAlertEvent } from "@/lib/alerts/emit";
import type { ReportedEvent } from "@/lib/platform/collector/ingest";
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";
import { VIOLATIONS_PATH } from "@/lib/platform/collector/policy-links";
import { getProtection } from "@/lib/platform/collector/protection-store";

// SHIELD: collector protection — the alerts guard decisions from devices raise.
//
// - A decoy credential read or sent (guard name "canary"): always
//   canary.triggered, critical, naming the agent (the decision's client) and
//   the process (from its subject). A decoy is never touched by accident.
// - A collector rule (guard name "collector-rule"): collector.rule when it
//   blocked, or when the rule's action is alert. The rules are read once per
//   batch; when they cannot be read every match alerts, rather than none.
//
// Never throws: ingest has already stored the decisions.

export const CANARY_GUARD_NAME = "canary";
export const COLLECTOR_RULE_GUARD_NAME = "collector-rule";

type Place = { organisationId: string; projectId?: string };

async function placeOf(tenantId: string): Promise<Place | null> {
	const config = await prisma.databaseConfig
		.findUnique({ where: { id: tenantId }, select: { projectId: true, project: { select: { organisationId: true } } } })
		.catch(() => null);
	return config?.project?.organisationId ? { organisationId: config.project.organisationId, projectId: config.projectId || undefined } : null;
}

const SUBJECT_FIELD = /(?:^|\s)(agent|process)=([^\s]{1,80})/g;

/** `canary:<location> agent=<a> process=<p>` → its parts. */
export function canarySubject(subject: string): { location: string; agent: string; process: string } {
	const location = subject.startsWith("canary:") ? subject.slice(7).split(/\s/)[0] || "" : "";
	const out = { location: location.slice(0, 64), agent: "", process: "" };
	for (const m of Array.from(subject.matchAll(SUBJECT_FIELD))) out[m[1] as "agent" | "process"] = m[2];
	return out;
}

/** `rule:<id>…` → the rule id. */
export function ruleIdOfSubject(subject: string): string {
	const m = subject.match(/^rule:([a-z0-9][a-z0-9_-]{0,47})/);
	return m ? m[1] : "";
}

const blockedAction = (a: string) => a === "block" || a === "blocked" || a === "deny";

export async function notifyProtectionDecisions(tenantId: string, collectorId: string, events: ReportedEvent[]): Promise<void> {
	try {
		const decisions = events
			.filter((e) => e?.name === COLLECTOR_EVENTS.guardDecision && e.attrs && typeof e.attrs === "object" && !Array.isArray(e.attrs))
			.map((e) => {
				const a = e.attrs as Record<string, unknown>;
				const s = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : "");
				return {
					name: s("shield360.guard.name"),
					subject: s("shield360.guard.subject"),
					client: s("shield360.guard.client"),
					action: s("shield360.guard.action"),
					session: s("shield360.session.id"),
					tool: s("shield360.guard.tool"),
				};
			})
			.filter((d) => d.name === CANARY_GUARD_NAME || d.name === COLLECTOR_RULE_GUARD_NAME);
		if (!decisions.length) return;
		const place = await placeOf(tenantId);
		if (!place) return;
		const m = getMessage();
		let alertRules: Set<string> | null | undefined;
		for (const d of decisions) {
			if (d.name === CANARY_GUARD_NAME) {
				const sub = canarySubject(d.subject);
				const agent = sub.agent || d.client || m.CANARY_ALERT_UNKNOWN;
				const proc = sub.process || m.CANARY_ALERT_UNKNOWN;
				await emitAlertEvent({
					organisationId: place.organisationId,
					projectId: place.projectId,
					databaseConfigId: tenantId,
					kind: "canary.triggered",
					severity: "critical",
					title: m.CANARY_ALERT_TITLE(agent),
					body: m.CANARY_ALERT_BODY(agent, proc, sub.location || d.tool),
					link: VIOLATIONS_PATH,
					dedupeKey: `canary:${tenantId}:${collectorId}:${d.session || d.subject}`.slice(0, 250),
					attributes: { agent: agent.slice(0, 80), process: proc.slice(0, 80), location: sub.location, client: d.client },
				});
				continue;
			}
			const ruleId = ruleIdOfSubject(d.subject);
			const blocked = blockedAction(d.action);
			if (!blocked) {
				if (alertRules === undefined) {
					alertRules = await getProtection(tenantId)
						.then((p) => new Set(p.rules.filter((r) => r.action === "alert").map((r) => r.id)))
						.catch(() => null);
				}
				// Rules unreadable (null): alert rather than stay quiet.
				if (alertRules && !alertRules.has(ruleId)) continue;
			}
			await emitAlertEvent({
				organisationId: place.organisationId,
				projectId: place.projectId,
				databaseConfigId: tenantId,
				kind: "collector.rule",
				severity: blocked ? "critical" : "warning",
				title: m.COLLECTOR_RULE_ALERT_TITLE(ruleId || d.subject.slice(0, 60), blocked),
				body: m.COLLECTOR_RULE_ALERT_BODY(d.client, d.tool),
				link: VIOLATIONS_PATH,
				dedupeKey: `collector-rule:${tenantId}:${ruleId}:${d.session || collectorId}`.slice(0, 250),
				attributes: { rule: ruleId, action: blocked ? "block" : "alert", client: d.client },
			});
		}
	} catch {
		// Never throws.
	}
}
