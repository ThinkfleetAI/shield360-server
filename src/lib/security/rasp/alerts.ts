import getMessage from "@/constants/messages";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { alertPlaceOfTenant, dedupePart } from "@/lib/alerts/place";
import { consoleLog } from "@/utils/log";
import { raspRowsToAlert } from "./custom-rules-store";

// SHIELD: runtime protection (RASP) — rasp.attack, raised once the attacks an
// app's SDK reported are stored (ingestCollectorEvents).
//
// One alert per app, attack type, rule and decision within the kind's dedupe
// window; repeats are counted on it. Blocked attacks are a warning (the SDK
// stopped them), monitored ones critical (the call went through), the
// pipeline's example rule info. The alert carries the app, attack, rule,
// sink, route template, decision and CVE: never an input or a snippet.

/** Groups raised from one ingest request, at most. */
const MAX_ALERTS_PER_BATCH = 20;
export const RASP_ALERT_KIND = "rasp.attack";
/** The pipeline test rule in default-rules.json: not a real advisory. */
const EXAMPLE_RULE = "vp.example-test-header";

type RaspRow = Record<string, string | number>;

const text = (value: unknown) => (typeof value === "string" ? value : "");

export function raspDedupeKey(projectId: string, row: RaspRow): string {
	return [
		RASP_ALERT_KIND,
		dedupePart(projectId),
		dedupePart(text(row.app), 128),
		dedupePart(text(row.attack)),
		dedupePart(text(row.rule)),
		dedupePart(text(row.decision)),
	].join(":");
}

export function raspAlertSeverity(row: RaspRow): "info" | "warning" | "critical" {
	if (text(row.rule) === EXAMPLE_RULE) return "info";
	// SHIELD: custom rules — an `alert` rule asked to be told, it did not see an attack get through.
	if (text(row.attack) === "custom_rule") return "warning";
	// SHIELD: behavior profiles — something the app never did is a lead to review, not a confirmed attack.
	if (text(row.attack) === "novel_behavior") return "warning";
	return text(row.decision) === "blocked" ? "warning" : "critical";
}

/** Raises rasp.attack for stored RASP rows. Never throws: the rows are already stored. */
export async function notifyRaspEvents(tenantId: string, allRows: RaspRow[]): Promise<void> {
	try {
		// SHIELD: custom rules — a `monitor` rule's matches are recorded without an alert.
		let rows = await raspRowsToAlert(tenantId, allRows);
		// SHIELD: behavior profiles — novel behavior of an app still learning or relearning raises nothing.
		if (rows.some((r) => r.attack === "novel_behavior")) rows = await (await import("./behavior-store")).behaviorRowsToAlert(tenantId, rows);
		if (!rows.length) return;
		const place = await alertPlaceOfTenant(tenantId);
		if (!place) return;

		const groups = new Map<string, RaspRow[]>();
		for (const row of rows) {
			if (!text(row.app) || !text(row.attack)) continue;
			const key = raspDedupeKey(place.projectId || place.databaseConfigId, row);
			const group = groups.get(key);
			if (group) group.push(row);
			else if (groups.size < MAX_ALERTS_PER_BATCH) groups.set(key, [row]);
		}

		const m = getMessage();
		for (const [dedupeKey, group] of Array.from(groups.entries())) {
			const first = group[0];
			const app = text(first.app);
			const attack = text(first.attack);
			const decision = text(first.decision);
			const count = group.reduce((sum, row) => sum + (Number(row.count) || 1), 0);
			const route = text(first.route).slice(0, 256);
			const sink = text(first.sink);
			const cve = text(first.cve);
			await emitAlertEvent({
				...place,
				kind: RASP_ALERT_KIND,
				severity: raspAlertSeverity(first),
				title: m.RASP_ALERT_TITLE(m.RASP_ATTACK_LABELS[attack] || attack, app, decision === "blocked", count),
				body: m.RASP_ALERT_BODY(text(first.rule), sink, route),
				link: "/agents",
				dedupeKey,
				occurredAt: new Date(),
				attributes: {
					app,
					attack,
					rule: text(first.rule),
					decision,
					count,
					...(sink ? { sink } : {}),
					...(route ? { route } : {}),
					...(cve ? { cve } : {}),
					...(text(first.event_id) ? { eventId: text(first.event_id) } : {}),
				},
			});
		}
	} catch (err) {
		consoleLog(`RASP alert not emitted: ${err instanceof Error ? err.name : "error"}`);
	}
}
