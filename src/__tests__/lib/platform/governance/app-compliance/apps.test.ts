/**
 * @jest-environment node
 *
 * SHIELD: compliance per app — an app is an application or agent the AI
 * inventory lists because it sends traces; coding agents, models, vendors and
 * keys are not apps, and a key of any other shape is refused.
 */
import { appRows, appScopeOf, isApp, isAppKey, serviceNameOf } from "@/lib/platform/governance/app-compliance/apps";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";

const asset = (patch: Partial<InventoryAsset>): InventoryAsset =>
	({
		key: "otel:abc123",
		type: "application",
		name: "Checkout API",
		vendor: "openai",
		active: true,
		firstSeen: null,
		lastSeen: "2026-10-28T00:00:00.000Z",
		usage: { responses: 0, tokens: 0, seconds: 0, samples: 0, requests: 10, calls: 0 },
		people: ["ana@example.com"],
		machines: ["host-1"],
		reportedUsers: 0,
		evidence: [{ source: "traces", name: "checkout-api", count: 10, unit: "requests", first: null, last: null }],
		approval: "approved",
		approvalReason: "inside",
		outside: [],
		status: "approved",
		decisionExpired: false,
		record: null,
		findings: {},
		related: [],
		...patch,
	}) as InventoryAsset;

describe("apps", () => {
	it("accepts only otel keys", () => {
		expect(isAppKey("otel:abc123")).toBe(true);
		for (const bad of ["tool:claude-code", "otel:", "abc", "", "otel:a\u0000b", 42, null]) expect(isAppKey(bad)).toBe(false);
	});

	it("is an application or agent with traces", () => {
		expect(isApp(asset({}))).toBe(true);
		expect(isApp(asset({ type: "agent" }))).toBe(true);
		expect(isApp(asset({ type: "tool", key: "tool:cursor" }))).toBe(false);
		expect(isApp(asset({ evidence: [] }))).toBe(false);
		expect(isApp(asset({ key: "application:hand-registered" }))).toBe(false);
	});

	it("takes the service name from the traces evidence", () => {
		expect(serviceNameOf(asset({}))).toBe("checkout-api");
		expect(appScopeOf(asset({}))).toEqual({ kind: "app", assetKey: "otel:abc123", serviceName: "checkout-api", name: "Checkout API" });
	});

	it("lists apps, active first, without people or machines", () => {
		const rows = appRows([
			asset({ key: "otel:b", name: "Billing", active: false }),
			asset({ key: "otel:a", name: "Assistant", record: { owner: "Ana", riskRating: "high" } as InventoryAsset["record"] }),
			asset({ key: "tool:cursor", type: "tool" }),
		]);
		expect(rows.map((r) => r.key)).toEqual(["otel:a", "otel:b"]);
		expect(rows[0]).toEqual(expect.objectContaining({ owner: "Ana", riskRating: "high", serviceName: "checkout-api" }));
		expect(JSON.stringify(rows)).not.toContain("ana@example.com");
		expect(JSON.stringify(rows)).not.toContain("host-1");
	});
});
