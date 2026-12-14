/**
 * @jest-environment node
 */
// SHIELD: runtime protection (RASP) — the security baseline (sdk/rasp/README.md
// "Security baseline"): its events are accepted at ingest, can only ever be
// monitored, and the attack type can never be set to block.

jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { checkRaspEvent } from "@/lib/security/rasp/events";
import { parseRaspSettingsInput } from "@/lib/security/rasp/settings";
import { NEVER_BLOCKS, RASP_ATTACK_TYPES } from "@/lib/security/rasp/types";

const event = (over: Record<string, string> = {}) => ({
	"shield360.rasp.app": "orders-api",
	"shield360.rasp.attack": "baseline",
	"shield360.rasp.rule": "baseline.running_as_root",
	"shield360.rasp.decision": "monitored",
	"shield360.rasp.mode": "monitor",
	"shield360.rasp.sink": "startup",
	"shield360.rasp.event_id": "0123456789abcdef0123456789abcdef",
	...over,
});

describe("security baseline", () => {
	it("is a known attack type that never blocks", () => {
		expect(RASP_ATTACK_TYPES).toContain("baseline");
		expect(NEVER_BLOCKS.has("baseline")).toBe(true);
	});

	it("accepts a monitored baseline event at ingest", () => {
		const checked = checkRaspEvent(event(), {});
		expect(checked.ok ? null : checked.reason).toBeNull();
	});

	it("refuses a blocked baseline event and a rule from another attack type", () => {
		expect(checkRaspEvent(event({ "shield360.rasp.decision": "blocked", "shield360.rasp.mode": "block" }), {})).toMatchObject({ ok: false, reason: "decision" });
		expect(checkRaspEvent(event({ "shield360.rasp.rule": "sqli.userinput" }), {})).toMatchObject({ ok: false, reason: "rule" });
	});

	it("cannot be set to block in an app's settings", () => {
		expect(parseRaspSettingsInput({ app: "orders-api", attacks: { baseline: "block" } }).ok).toBe(false);
		expect(parseRaspSettingsInput({ app: "orders-api", attacks: { baseline: "off" } }).ok).toBe(true);
	});
});
