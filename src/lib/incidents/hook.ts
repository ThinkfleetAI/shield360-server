import { consoleLog } from "@/utils/log";

// SHIELD: incidents — what the alert store calls as alerts are raised,
// escalated and resolved (lib/alerts/store.ts). Never throws: an alert is
// recorded and its notifications queued whether or not an incident could be
// opened or resolved.

type AlertLike = {
	id: string;
	organisationId: string;
	projectId: string | null;
	databaseConfigId?: string | null;
	kind: string;
	severity: string;
	title: string;
	dedupeKey: string;
	attributes: unknown;
	firedAt: Date;
	/** SHIELD: alert grouping — grouping by signature uses the rule. */
	ruleId?: string | null;
};

const errorText = (err: unknown) => (err instanceof Error ? err.message.slice(0, 200) : "error");

export async function incidentsOnAlertRaised(alert: AlertLike, created: boolean, escalated: boolean): Promise<void> {
	try {
		const engine = await import("@/lib/incidents/engine");
		// Escalation delays count from when the alert fired.
		if (created) await engine.incidentForAlert(alert, alert.firedAt);
		else if (escalated) await engine.alertSeverityRaised(alert);
	} catch (err) {
		consoleLog(`Incident for alert ${alert.id} not updated: ${errorText(err)}`);
	}
}

export async function incidentsOnAlertResolved(alert: { id: string; organisationId: string }, at: Date): Promise<void> {
	try {
		const { alertResolved } = await import("@/lib/incidents/engine");
		await alertResolved(alert, at);
	} catch (err) {
		consoleLog(`Incident for resolved alert ${alert.id} not updated: ${errorText(err)}`);
	}
}
