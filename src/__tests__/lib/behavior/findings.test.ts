/**
 * @jest-environment node
 *
 * What a run does with its detections: create, refresh (severity only rises),
 * reopen, resolve when quiet (only for signals judged this run), and which
 * findings alert — the severity floor, the cooldown, escalation, acknowledged
 * findings and the per-run cap.
 */
import { ALL_OF, MAX_ALERTS_PER_RUN, QUIET_MS, STALE_MS, findingKey, judgedKey, planFindings, type Detection, type StoredFinding } from "@/lib/behavior/findings";

const NOW = Date.UTC(2026, 9, 30, 12, 0, 0);
const settings = { alertMinSeverity: "warning" as const, cooldownMinutes: 60 };
const judged = new Set([judgedKey("error_rate", "checkout", ""), judgedKey("error_rate", "search", ""), ALL_OF("log_pattern")]);

const detection = (patch: Partial<Detection> = {}): Detection => ({
	kind: "spike",
	category: "observability",
	signal: "error_rate",
	entity: "checkout",
	dimension: "",
	severity: "warning",
	value: 0.2,
	evidence: { expected: 0.01 },
	at: NOW - 10 * 60_000,
	...patch,
});

const stored = (d: Detection, patch: Partial<StoredFinding> = {}): StoredFinding => ({
	id: `f_${d.entity}_${d.kind}`,
	dedupeKey: findingKey(d),
	kind: d.kind,
	signal: d.signal,
	entity: d.entity,
	dimension: d.dimension,
	severity: d.severity,
	status: "open",
	lastSeenAt: new Date(NOW - 10 * 60_000),
	alertedAt: null,
	alertedSeverity: null,
	...patch,
});

describe("finding keys", () => {
	it("are stable, distinct per kind, app and dimension, and short", () => {
		expect(findingKey(detection())).toBe(findingKey(detection({ value: 1 })));
		expect(findingKey(detection())).not.toBe(findingKey(detection({ kind: "drop" })));
		expect(findingKey(detection())).not.toBe(findingKey(detection({ entity: "search" })));
		expect(findingKey(detection({ entity: "x".repeat(500), dimension: "y".repeat(500) })).length).toBeLessThan(200);
	});
});

describe("planFindings", () => {
	it("creates new findings and alerts at or above the floor", () => {
		const plan = planFindings([], [detection(), detection({ entity: "search", severity: "info" })], judged, settings, NOW);
		expect(plan.create).toHaveLength(2);
		expect(plan.alert.map((a) => a.detection.entity)).toEqual(["checkout"]);
	});

	it("never alerts when alerting is off", () => {
		expect(planFindings([], [detection({ severity: "critical" })], judged, { ...settings, alertMinSeverity: "off" }, NOW).alert).toEqual([]);
	});

	it("refreshes a repeat without alerting again, unless its severity rose", () => {
		const d = detection();
		const existing = stored(d, { alertedAt: new Date(NOW - 5 * 60_000), alertedSeverity: "warning" });
		let plan = planFindings([existing], [d], judged, settings, NOW);
		expect(plan.refresh).toHaveLength(1);
		expect(plan.alert).toEqual([]);

		plan = planFindings([existing], [{ ...d, severity: "critical" }], judged, settings, NOW);
		expect(plan.refresh[0].severity).toBe("critical");
		expect(plan.alert).toHaveLength(1);
	});

	it("keeps the worst severity while open", () => {
		const d = detection();
		const plan = planFindings([stored(d, { severity: "critical", alertedSeverity: "critical" })], [d], judged, settings, NOW);
		expect(plan.refresh[0].severity).toBe("critical");
	});

	it("alerts an acknowledged finding again only on reaching critical", () => {
		const d = detection();
		const ack = stored(d, { status: "acknowledged", alertedSeverity: null });
		expect(planFindings([ack], [d], judged, settings, NOW).alert).toEqual([]);
		expect(planFindings([ack], [{ ...d, severity: "critical" }], judged, settings, NOW).alert).toHaveLength(1);
	});

	it("reopens a resolved finding, alerting only after the cooldown", () => {
		const d = detection();
		const recent = stored(d, { status: "resolved", alertedAt: new Date(NOW - 20 * 60_000), alertedSeverity: "warning" });
		let plan = planFindings([recent], [d], judged, settings, NOW);
		expect(plan.reopen).toHaveLength(1);
		expect(plan.alert).toEqual([]);

		const old = stored(d, { status: "resolved", alertedAt: new Date(NOW - 61 * 60_000), alertedSeverity: "warning" });
		plan = planFindings([old], [d], judged, settings, NOW);
		expect(plan.alert).toHaveLength(1);
	});

	it("resolves a finding not seen for a day even when nothing measured it", () => {
		const stale = stored(detection({ entity: "gone" }), { lastSeenAt: new Date(NOW - STALE_MS) });
		const recent = stored(detection({ entity: "gone2" }), { lastSeenAt: new Date(NOW - STALE_MS + 60_000) });
		expect(planFindings([stale, recent], [], new Set(), settings, NOW).resolve).toEqual([stale.id]);
	});

	it("resolves a quiet finding, but never one whose own series was not judged this run", () => {
		const quiet = stored(detection(), { lastSeenAt: new Date(NOW - QUIET_MS.spike) });
		const notQuietYet = stored(detection({ entity: "search" }), { lastSeenAt: new Date(NOW - QUIET_MS.spike + 60_000) });
		const unread = stored(detection({ signal: "rasp_events", entity: "api" }), { lastSeenAt: new Date(NOW - 10 * QUIET_MS.spike) });
		// The same signal judged for another app is not this app's measurement.
		const otherApp = stored(detection({ entity: "billing" }), { lastSeenAt: new Date(NOW - 10 * QUIET_MS.spike) });
		const pattern = stored(detection({ kind: "new_pattern", signal: "log_pattern", entity: "api" }), { lastSeenAt: new Date(NOW - QUIET_MS.spike) });
		const plan = planFindings([quiet, notQuietYet, unread, otherApp, pattern], [], judged, settings, NOW);
		expect(plan.resolve).toEqual([quiet.id]);
	});

	it("alerts at most MAX_ALERTS_PER_RUN, worst first", () => {
		const many = Array.from({ length: MAX_ALERTS_PER_RUN + 5 }, (_, i) => detection({ entity: `app-${String(i).padStart(2, "0")}`, severity: i === 14 ? "critical" : "warning" }));
		const plan = planFindings([], many, judged, settings, NOW);
		expect(plan.create).toHaveLength(MAX_ALERTS_PER_RUN + 5);
		expect(plan.alert).toHaveLength(MAX_ALERTS_PER_RUN);
		expect(plan.alert[0].detection.entity).toBe("app-14");
	});

	it("treats a detection repeated in one run as one", () => {
		const plan = planFindings([], [detection(), detection({ value: 0.3 })], judged, settings, NOW);
		expect(plan.create).toHaveLength(1);
	});
});
