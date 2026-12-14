/**
 * SHIELD: behavior drill-down — a behavior detection links to the data behind
 * it: a runtime protection spike to that attack type's events in that app, and
 * every finding to the app's requests and logs over the finding's window.
 */
import getMessage from "@/constants/messages";
import { behaviorDrill, behaviorRelated, fromBehavior } from "@/lib/detections/unified";
import type { BehaviorFindingView } from "@/lib/behavior/shared";

const m = getMessage();
const NOW = new Date("2026-12-02T13:00:00Z");
const finding = (over: Partial<BehaviorFindingView> = {}): BehaviorFindingView => ({
	id: "f1",
	databaseConfigId: "db",
	kind: "spike",
	category: "security",
	signal: "rasp_events",
	entity: "demo-saas",
	dimension: "ai_attack_agent",
	severity: "critical",
	status: "open",
	value: 50,
	evidence: { expected: 0 },
	occurrences: 122,
	firstSeenAt: "2026-12-02T12:10:00.000Z",
	lastSeenAt: "2026-12-02T12:43:00.000Z",
	statusChangedAt: null,
	...over,
} as BehaviorFindingView);

describe("behavior drill-down", () => {
	it("links a runtime protection spike to that attack type's events, then requests and logs", () => {
		const links = behaviorRelated(finding(), NOW);
		expect(links.map((l) => l.label)).toEqual([m.DETECTIONS_BEHAVIOR_SEE_ATTACKS, m.DETECTIONS_BEHAVIOR_TRACES, m.DETECTIONS_BEHAVIOR_LOGS]);
		const attacks = new URL(links[0].href, "https://x");
		expect(attacks.pathname).toBe("/security/rasp");
		expect(Object.fromEntries(attacks.searchParams)).toEqual({ app: "demo-saas", attack: "ai_attack_agent", window: "24h" });
		const traces = new URL(links[1].href, "https://x");
		expect(traces.searchParams.get("services")).toBe("demo-saas");
		expect(traces.searchParams.get("ts")).toBe("2026-12-02T11:10:00.000Z");
	});

	it("lists logs first for a log signal and never links attacks for an unknown attack type", () => {
		expect(behaviorRelated(finding({ signal: "log_volume", dimension: "" }), NOW).map((l) => l.label)).toEqual([m.DETECTIONS_BEHAVIOR_LOGS, m.DETECTIONS_BEHAVIOR_TRACES]);
		expect(behaviorRelated(finding({ dimension: "not_a_type" }), NOW).map((l) => l.label)).not.toContain(m.DETECTIONS_BEHAVIOR_SEE_ATTACKS);
	});

	it("carries the signal and the window the panel reads events over", () => {
		expect(behaviorDrill(finding(), NOW)).toEqual({ signal: "rasp_events", dimension: "ai_attack_agent", start: "2026-12-02T11:10:00.000Z", end: "2026-12-02T12:58:00.000Z" });
		const d = fromBehavior(finding(), true);
		expect(d.behavior?.signal).toBe("rasp_events");
		expect(d.related?.[0].label).toBe(m.DETECTIONS_BEHAVIOR_SEE_ATTACKS);
	});
});
