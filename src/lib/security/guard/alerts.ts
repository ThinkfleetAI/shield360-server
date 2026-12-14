import getMessage from "@/constants/messages";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { alertPlaceOfTenant, dedupePart } from "@/lib/alerts/place";
import { consoleLog } from "@/utils/log";

// Alerts for sensitive data that a guard found and let through.
//
// Guard decisions reach the platform two ways — coding agents over their
// machine's collector token, apps over the SDK's API key — and both are
// written by ingestCollectorEvents, which calls this once the rows are stored.
// Blocked and redacted decisions are not raised here: nothing reached a model,
// and the guard.blocked rule already watches their rate. A decision that
// passed (warn, or any action that is not a stop) is the kind
// guard.sensitive_data describes.
//
// What reaches the alert: the kinds of data, where, the event id and a keyed
// fingerprint. Never the findings' masked values or the subject.

/** Actions that stopped the data, or found nothing to report. */
const NOT_PASSED = new Set(["", "allow", "block", "deny", "redact", "off"]);

/** Groups raised from one ingest request, at most. */
const MAX_ALERTS_PER_BATCH = 20;

const EVENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const FINGERPRINT = /^[A-Za-z0-9_-]{8,128}$/;

type GuardRow = Record<string, string | number>;

const text = (value: unknown) => (typeof value === "string" ? value : "");

function kindsOf(row: GuardRow): string {
	return Array.from(new Set(text(row.kinds).split(",").map((k) => k.trim()).filter(Boolean)))
		.sort()
		.join(",");
}

/** Whether a stored guard row records sensitive data that was let through. */
export function passedSensitiveData(row: GuardRow): boolean {
	return !NOT_PASSED.has(text(row.action).toLowerCase()) && kindsOf(row) !== "";
}

/** project:source:kinds:client-or-tool — the same data leaking the same way is one alert per window. */
export function guardDedupeKey(projectId: string, row: GuardRow): string {
	return [
		"guard.sensitive_data",
		dedupePart(projectId),
		dedupePart(text(row.source)),
		dedupePart(kindsOf(row), 96),
		dedupePart(text(row.client) || text(row.tool)),
	].join(":");
}

/**
 * Raises guard.sensitive_data for stored guard rows that let data through.
 * Never throws: the rows are already stored and the reporter must hear so.
 */
export async function notifyGuardDecisions(tenantId: string, rows: GuardRow[]): Promise<void> {
	try {
		const passed = rows.filter(passedSensitiveData);
		if (!passed.length) return;
		const place = await alertPlaceOfTenant(tenantId);
		if (!place) return;

		const groups = new Map<string, GuardRow[]>();
		for (const row of passed) {
			const key = guardDedupeKey(place.projectId || place.databaseConfigId, row);
			const group = groups.get(key);
			if (group) group.push(row);
			else if (groups.size < MAX_ALERTS_PER_BATCH) groups.set(key, [row]);
		}

		const m = getMessage();
		for (const [dedupeKey, group] of Array.from(groups.entries())) {
			const first = group[0];
			const eventId = EVENT_ID.test(text(first.event_id)) ? text(first.event_id) : "";
			const fingerprint = text(first.fingerprints)
				.split(",")
				.map((f) => f.trim())
				.find((f) => FINGERPRINT.test(f));
			const source = text(first.source);
			const client = text(first.client).slice(0, 100);
			const tool = text(first.tool).slice(0, 100);
			await emitAlertEvent({
				...place,
				kind: "guard.sensitive_data",
				severity: "warning",
				title: m.GUARD_SENSITIVE_DATA_ALERT_TITLE(kindsOf(first), group.length),
				body: m.GUARD_SENSITIVE_DATA_ALERT_BODY(source, client, tool),
				link: eventId ? `/compliance/data-protection?event=${eventId}` : "/compliance/data-protection",
				dedupeKey,
				occurredAt: new Date(),
				attributes: {
					kinds: kindsOf(first),
					action: text(first.action),
					source,
					count: group.length,
					...(client ? { client } : {}),
					...(tool ? { tool } : {}),
					...(eventId ? { eventId } : {}),
					...(fingerprint ? { fingerprint } : {}),
				},
			});
		}
	} catch (err) {
		consoleLog(`Guard alert not emitted: ${err instanceof Error ? err.name : "error"}`);
	}
}
