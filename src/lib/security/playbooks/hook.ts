import { consoleLog } from "@/utils/log";
import { currentPlaybookOrigin } from "./context";
import type { PlaybookEvent } from "./enqueue";
import type { PlaybookSeverity, RunSubject } from "./shared";

// SHIELD: SOAR playbooks — what the rest of the product calls when something
// a playbook may start on happens: an alert raised (a detection or a
// threat-intel match), a response rule acting, a case opening, an entity's
// risk score rising. Never throws and never delays its caller beyond one
// indexed read of the environment's enabled playbooks; matching runs are
// queued and worked out of band.

const errorText = (err: unknown) => (err instanceof Error ? err.message.slice(0, 200) : "error");
const asSeverity = (s: string): PlaybookSeverity => (s === "critical" || s === "warning" ? s : "info");
const attrsOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown, max = 200) => (typeof v === "string" && v ? v.slice(0, max) : undefined);

async function enqueue(ev: PlaybookEvent): Promise<void> {
	const { enqueuePlaybookRuns } = await import("./enqueue");
	const { liveEnqueueDeps, runSoon } = await import("./runner");
	const summary = await enqueuePlaybookRuns(ev, currentPlaybookOrigin(), liveEnqueueDeps, new Date());
	if (summary.queued) runSoon();
}

type AlertLike = { id: string; organisationId: string; projectId: string | null; databaseConfigId?: string | null; kind: string; severity: string; title: string; link?: string | null; attributes: unknown };

/** A new alert: a threat-intel match, or a security detection. Response rules start their playbooks themselves (playbooksOnResponseAction). */
export async function playbooksOnAlert(alert: AlertLike): Promise<void> {
	try {
		if (!alert.projectId || !alert.databaseConfigId) return;
		const { isSecurityKind } = await import("@/lib/security/risk/signals");
		const { THREAT_INTEL_ALERT_KIND } = await import("@/lib/security/threat-intel/shared");
		if (alert.kind.startsWith("response_rule.") || !isSecurityKind(alert.kind)) return;
		const a = attrsOf(alert.attributes);
		const ioc = alert.kind === THREAT_INTEL_ALERT_KIND;
		const link = alert.link && alert.link.startsWith("/") && !alert.link.startsWith("//") ? alert.link.slice(0, 500) : `/alerts?status=all#${alert.id}`;
		const subject: RunSubject = {
			type: "alert",
			id: alert.id,
			kind: alert.kind,
			title: alert.title.slice(0, 200),
			severity: asSeverity(alert.severity),
			link,
			...(str(a.clientIp, 64) ? { target: str(a.clientIp, 64) } : {}),
			...(str(a.agentId, 64) ? { agentId: str(a.agentId, 64) } : {}),
			...(ioc ? { indicator: str(a.indicator), confidence: typeof a.confidence === "number" ? a.confidence : 0 } : {}),
		};
		await enqueue({ organisationId: alert.organisationId, projectId: alert.projectId, databaseConfigId: alert.databaseConfigId, type: ioc ? "ioc_match" : "detection", key: `alert:${alert.id}`, subject });
	} catch (err) {
		consoleLog(`Playbooks for alert ${alert.id} not queued: ${errorText(err)}`);
	}
}

type ActionLike = { id: string; ruleName: string; targetKind: string; target: string; trigger: string; outcome: string };

/** A response rule acted (or would have, in monitor mode). */
export async function playbooksOnResponseAction(env: { organisationId: string; projectId: string; databaseConfigId: string }, action: ActionLike): Promise<void> {
	try {
		if (action.outcome === "skipped") return;
		const active = action.outcome === "blocked" || action.outcome === "challenged";
		const subject: RunSubject = {
			type: "response_action",
			id: action.id,
			kind: `response_rule.${action.trigger}`.slice(0, 64),
			title: action.ruleName.slice(0, 200),
			severity: active || action.outcome === "pending_approval" ? "critical" : "warning",
			link: "/security/response-rules",
			responseTrigger: action.trigger,
			...(action.targetKind === "client_ip" ? { target: action.target.slice(0, 64) } : {}),
			...(action.targetKind === "agent_key" ? { agentKeyId: action.target.slice(0, 64) } : {}),
		};
		await enqueue({ ...env, type: "response_rule", key: `response:${action.id}`, subject });
	} catch (err) {
		consoleLog(`Playbooks for response action ${action.id} not queued: ${errorText(err)}`);
	}
}

const CASE_SEVERITY: Record<string, PlaybookSeverity> = { critical: "critical", high: "critical", medium: "warning", low: "info" };

/** A case opened (by a person, a detection rule or anything else, but never by a playbook's own step). */
export async function playbooksOnCase(tenantId: string, view: { id: string; title: string; severity: string }): Promise<void> {
	try {
		const { environmentOf } = await import("@/lib/platform/response-rules/store");
		const env = await environmentOf(tenantId);
		if (!env) return;
		await enqueue({
			...env,
			type: "case_opened",
			key: `case:${view.id}`,
			subject: { type: "case", id: view.id, caseId: view.id, kind: "case.opened", title: view.title.slice(0, 200), severity: CASE_SEVERITY[view.severity] ?? "warning", link: `/cases?case=${encodeURIComponent(view.id)}` },
		});
	} catch (err) {
		consoleLog(`Playbooks for case ${view.id} not queued: ${errorText(err)}`);
	}
}

/** An entity's risk score rose; runs start for playbooks whose threshold it crossed (once a day per entity). */
export async function playbooksOnRisk(
	env: { organisationId: string; projectId: string; databaseConfigId: string },
	entity: { entityType: "client_network" | "person" | "agent" | "app"; entityKey: string; label: string; score: number },
	previous: number,
	now = new Date()
): Promise<void> {
	try {
		const day = Math.floor(now.getTime() / 86_400_000);
		await enqueue({
			...env,
			type: "risk_threshold",
			key: `risk:${entity.entityType}:${entity.entityKey}:${day}`.slice(0, 200),
			previousScore: previous,
			subject: {
				type: "risk",
				id: `${entity.entityType}:${entity.entityKey}`.slice(0, 200),
				kind: `risk.${entity.entityType}`,
				title: entity.label.slice(0, 200),
				severity: entity.score >= 85 ? "critical" : "warning",
				link: `/security/risk?type=${entity.entityType}`,
				entity: { type: entity.entityType, key: entity.entityKey.slice(0, 200), label: entity.label.slice(0, 200), score: entity.score },
				...(entity.entityType === "agent" ? { agentId: entity.entityKey.slice(0, 64) } : {}),
			},
		});
	} catch (err) {
		consoleLog(`Playbooks for risk not queued: ${errorText(err)}`);
	}
}
