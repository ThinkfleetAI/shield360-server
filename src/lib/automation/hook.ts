import { consoleLog } from "@/utils/log";
import { currentRunOrigin } from "@/lib/automation/context";
import type { AutomationEvent, RunSubject } from "@/lib/automation/shared";
import type { TriggerEvent } from "@/lib/automation/match";

// SHIELD: automation workflows — what the alert store (an alert raised, made
// worse or resolved) and the problems job (a problem opened, made worse or
// closed) call. Never throws and never delays its caller beyond one indexed
// read of the project's enabled workflows: matching runs are queued and
// worked out of band.

type AlertLike = {
	id: string;
	organisationId: string;
	projectId: string | null;
	databaseConfigId?: string | null;
	ruleId?: string | null;
	kind: string;
	severity: string;
	title: string;
	link?: string | null;
	attributes: unknown;
};

type ProblemLike = { id: string; title: string; severity: string; rootLabel: string };

const errorText = (err: unknown) => (err instanceof Error ? err.message.slice(0, 200) : "error");
const asSeverity = (s: string): RunSubject["severity"] => (s === "critical" || s === "warning" ? s : "info");
const attributesOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

async function enqueue(ev: TriggerEvent): Promise<void> {
	const origin = currentRunOrigin();
	const { enqueueWorkflowRuns } = await import("@/lib/automation/enqueue");
	const { liveEnqueueDeps, runSoon } = await import("@/lib/automation/runner");
	const summary = await enqueueWorkflowRuns(ev, origin, liveEnqueueDeps, new Date());
	if (summary.queued) runSoon();
}

export async function workflowsOnAlert(alert: AlertLike, event: AutomationEvent): Promise<void> {
	try {
		if (!alert.projectId) return;
		const { serviceOf } = await import("@/lib/incidents/policy");
		const link = alert.link && alert.link.startsWith("/") && !alert.link.startsWith("//") ? alert.link.slice(0, 500) : `/alerts?status=all#${alert.id}`;
		await enqueue({
			organisationId: alert.organisationId,
			projectId: alert.projectId,
			databaseConfigId: alert.databaseConfigId ?? null,
			ruleId: alert.ruleId ?? null,
			event,
			subject: { type: "alert", id: alert.id, kind: alert.kind, title: alert.title.slice(0, 200), severity: asSeverity(alert.severity), service: serviceOf(alert), link },
			attributes: attributesOf(alert.attributes),
		});
	} catch (err) {
		consoleLog(`Automation workflows for alert ${alert.id} not queued: ${errorText(err)}`);
	}
}

export async function workflowsOnProblem(
	tenant: { organisationId: string; projectId: string; databaseConfigId: string },
	problem: ProblemLike,
	event: AutomationEvent
): Promise<void> {
	try {
		await enqueue({
			...tenant,
			event,
			subject: {
				type: "problem",
				id: problem.id,
				kind: "problem",
				title: problem.title.slice(0, 200),
				severity: asSeverity(problem.severity),
				service: problem.rootLabel.slice(0, 200),
				link: `/telemetry/problems/${encodeURIComponent(problem.id)}`,
			},
			attributes: {},
		});
	} catch (err) {
		consoleLog(`Automation workflows for problem ${problem.id} not queued: ${errorText(err)}`);
	}
}
