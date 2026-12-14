import getMessage from "@/constants/messages";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { alertPlaceOfTenant, dedupePart } from "@/lib/alerts/place";
import { consoleLog } from "@/utils/log";

// SHIELD: alerts for requests to a model or provider outside the approved
// list, as the AI proxy reports them (guard name `approved-models`).
//
// Called by ingestCollectorEvents once guard rows are stored, beside
// notifyGuardDecisions. Blocked and warned requests are both raised: a block
// means someone is trying to use a model the organisation has not approved,
// which the model's owner will want to hear about as much as a warning. One
// alert per model and action in each dedupe window, carrying counts, the
// model and the client — never the person, the machine or the prompt.

const GUARD_NAME = "approved-models";
const RAISED = new Set(["warn", "block", "deny"]);
const MAX_ALERTS_PER_BATCH = 20;
const EVENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

type GuardRow = Record<string, string | number>;

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Whether a stored guard row records a request outside the approved list. */
export function isUnapprovedModelDecision(row: GuardRow): boolean {
	return text(row.guard_name) === GUARD_NAME && RAISED.has(text(row.action).toLowerCase());
}

const blocked = (row: GuardRow) => text(row.action).toLowerCase() !== "warn";

/** project:model:blocked-or-warned — one alert per model and outcome in each window. */
export function unapprovedModelDedupeKey(projectId: string, row: GuardRow): string {
	return ["models.unapproved_use", dedupePart(projectId), dedupePart(text(row.model) || "unknown", 96), blocked(row) ? "blocked" : "warned"].join(":");
}

/** Raises models.unapproved_use for stored guard rows outside the approved list. Never throws. */
export async function notifyUnapprovedModels(tenantId: string, rows: GuardRow[]): Promise<void> {
	try {
		const hits = rows.filter(isUnapprovedModelDecision);
		if (!hits.length) return;
		const place = await alertPlaceOfTenant(tenantId);
		if (!place) return;

		const groups = new Map<string, GuardRow[]>();
		for (const row of hits) {
			const key = unapprovedModelDedupeKey(place.projectId || place.databaseConfigId, row);
			const group = groups.get(key);
			if (group) group.push(row);
			else if (groups.size < MAX_ALERTS_PER_BATCH) groups.set(key, [row]);
		}

		const m = getMessage();
		for (const [dedupeKey, group] of Array.from(groups.entries())) {
			const first = group[0];
			const model = text(first.model).slice(0, 128);
			const client = text(first.client).slice(0, 100);
			const eventId = EVENT_ID.test(text(first.event_id)) ? text(first.event_id) : "";
			const wasBlocked = blocked(first);
			await emitAlertEvent({
				...place,
				kind: "models.unapproved_use",
				severity: wasBlocked ? "info" : "warning",
				title: m.UNAPPROVED_MODEL_ALERT_TITLE(model, wasBlocked, group.length),
				body: m.UNAPPROVED_MODEL_ALERT_BODY(client),
				link: eventId
					? `/compliance/policies?tab=violations&category=unapproved_model&violation=guard:${eventId}`
					: "/compliance/policies?tab=violations&category=unapproved_model",
				dedupeKey,
				occurredAt: new Date(),
				attributes: {
					model,
					action: text(first.action),
					source: text(first.source),
					count: group.length,
					...(client ? { client } : {}),
					...(eventId ? { eventId } : {}),
				},
			});
		}
	} catch (err) {
		consoleLog(`Unapproved-model alert not emitted: ${err instanceof Error ? err.name : "error"}`);
	}
}
