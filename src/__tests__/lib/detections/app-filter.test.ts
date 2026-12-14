/** @jest-environment node */

// SHIELD: Application security — one app's detections and the open count per
// app follow one rule, and a detection carries the existing control it leads
// to, only where that control can apply.

import { detectionsForApp, fromRaspDecision, fromVulnerability, fromWafEvent, openDetectionCount, openDetectionsByApp, type Detection } from "@/lib/detections/unified";
import type { RaspQueueItem } from "@/lib/security/rasp/queue";
import type { RaspVulnerability } from "@/lib/security/rasp/vulnerability-types";
import type { WafEventRow } from "@/lib/security/runtime-events/shared";

const detection = (over: Partial<Detection>) => ({ id: "x", source: "behavior", severity: "warning", status: "open", title: "t", summary: "", app: "", at: "", link: "", facts: [], caseEvidence: null, action: null, ...over }) as Detection;

const vulnerability = (apps: string[]) => ({ fingerprint: "f", rule: "r", method: "GET", route: "/a", inputKey: "query.id", sink: "sql", location: "", count: 1, apps, environments: [], status: "open", seenSinceFixed: false, firstSeen: "", lastSeen: "" }) as unknown as RaspVulnerability;

const queueItem = (over: Partial<RaspQueueItem> = {}) =>
	({ key: "k", app: "orders", attack: "sqli", rule: "sqli-1", route: "/a", source: "app", canBlock: true, decision: null, stillReported: false, events: 1, methods: ["GET"], firstSeen: "", lastSeen: "", example: { sink: "", inputKey: "" }, ...over }) as unknown as RaspQueueItem;

const wafRow = (over: Partial<WafEventRow> = {}) => ({ time: "t", spanId: "s", traceId: "", decision: "monitored", attacks: [], ruleIds: [], route: "shop", app: "shop", method: "GET", clientIp: "", clientNetwork: "", ...over }) as unknown as WafEventRow;

describe("one app's detections", () => {
	const items = [detection({ id: "a", app: " Orders " }), detection({ id: "b", app: "billing" }), detection({ id: "c", app: "billing", apps: ["billing", "orders"] }), detection({ id: "d", app: "" })];

	it("matches the name without regard to case or spaces, and any app a detection applies to", () => {
		expect(detectionsForApp(items, "orders").map((d) => d.id)).toEqual(["a", "c"]);
	});

	it("files a vulnerability under every app it was seen in", () => {
		const found = fromVulnerability(vulnerability(["orders", "billing"]), true);
		expect(detectionsForApp([found], "billing")).toHaveLength(1);
	});

	it("counts only open work, by the same rule", () => {
		const counts = openDetectionsByApp([...items, detection({ id: "e", app: "orders", status: "logged" }), detection({ id: "f", app: "orders", status: "resolved" })]);
		expect(openDetectionCount(counts, "ORDERS")).toBe(2);
		expect(openDetectionCount(counts, "billing")).toBe(2);
		expect(openDetectionCount(counts, "nothing")).toBe(0);
		expect(counts.has("")).toBe(false);
	});
});

describe("the control a detection leads to", () => {
	it("offers a client block with the address the viewer may see", () => {
		expect(fromWafEvent(wafRow({ clientIp: "203.0.113.9", clientNetwork: "203.0.113.0/24" }), 0).response).toMatchObject({ kind: "edge", client: "203.0.113.9" });
		expect(fromWafEvent(wafRow({ clientNetwork: "203.0.113.0/24" }), 0).response).toMatchObject({ client: "203.0.113.0/24" });
		expect(fromWafEvent(wafRow(), 0).response).toMatchObject({ client: "" });
	});

	it("offers blocking an attack only to someone who may, and only where it can be blocked", () => {
		expect(fromRaspDecision(queueItem(), true).response).toEqual({ kind: "attack", app: "orders", attack: "sqli", rule: "sqli-1", route: "/a", source: "app", decisionId: null });
		expect(fromRaspDecision(queueItem()).response).toBeUndefined();
		expect(fromRaspDecision(queueItem({ canBlock: false }), true).response).toBeUndefined();
	});

	it("offers undo for a block in force, and leaves any other decision to the queue", () => {
		expect(fromRaspDecision(queueItem({ decision: { id: "d1", action: "block" } as never }), true).response).toMatchObject({ decisionId: "d1" });
		expect(fromRaspDecision(queueItem({ decision: { id: "d2", action: "patch" } as never }), true).response).toBeUndefined();
	});
});
