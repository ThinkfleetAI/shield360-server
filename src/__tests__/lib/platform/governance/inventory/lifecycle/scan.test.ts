/**
 * @jest-environment node
 */
// Inventory lifecycle — the scan step: the first run baselines without
// alerting; later runs raise inventory.changed and inventory.vanished once per
// transition, capped per run; an asset whose collector went silent is unknown,
// never vanished; and each run writes the day's snapshot, its delta against
// the day before, and prunes history past the organisation's retention.
const { createLifecycleDb } = require("../../../../../fixtures/inventory-lifecycle-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { MAX_ALERTS_PER_RUN, runLifecycle } from "@/lib/platform/governance/inventory/lifecycle/scan";
import { listHistory, readHistoryDay, readSnapshotAsOf } from "@/lib/platform/governance/inventory/lifecycle/store";
import { scanTenant } from "@/lib/platform/governance/inventory/scan";
import type { InventoryAsset, InventoryReport } from "@/lib/platform/governance/inventory/types";

const TENANT = { databaseConfigId: "cfg_a", projectId: "proj_a", organisationId: "org_a" };
const DAY = 86_400_000;
const T0 = new Date("2026-10-16T10:00:00Z");
const at = (days: number) => new Date(T0.getTime() + days * DAY);

const asset = (key: string, patch: Partial<InventoryAsset> = {}): InventoryAsset => ({
	key,
	type: "mcp_server",
	name: key.split(":")[1],
	vendor: "",
	active: true,
	firstSeen: null,
	lastSeen: null,
	usage: { responses: 0, tokens: 0, seconds: 0, samples: 0, requests: 0, calls: 0 },
	people: [],
	machines: [],
	reportedUsers: 0,
	evidence: [{ source: "gateway", name: key, count: 1, unit: "tools", first: null, last: null }],
	approval: "not_covered",
	approvalReason: "policy_off",
	outside: [],
	status: "not_covered",
	decisionExpired: false,
	record: { reviewedAt: "2026-10-01T00:00:00.000Z" } as never,
	findings: {},
	related: [],
	attributes: { kind: ["mcp_server"], enabled: ["yes"], tools: ["search"] },
	...patch,
});

/** A tool seen through one machine's collector, last on `last`. */
const onMachine = (key: string, last: Date, patch: Partial<InventoryAsset> = {}) =>
	asset(key, {
		type: "tool",
		lastSeen: last.toISOString(),
		machines: ["ana-mac"],
		evidence: [{ source: "app_activity", name: key, count: 60, unit: "seconds", first: null, last: last.toISOString() }],
		attributes: { vendor: ["openai"] },
		...patch,
	});

const report = (assets: InventoryAsset[], unavailable: string[] = []): Pick<InventoryReport, "assets" | "unavailable"> => ({ assets, unavailable });

let emit: jest.Mock;
const deps = () => ({ emit, devices: async () => mockHolder.db.collectorDevice.rows.filter((d: any) => d.databaseConfigId === "cfg_a") });
const kinds = () => emit.mock.calls.map(([e]) => e.kind);

beforeEach(() => {
	emit = jest.fn(async () => undefined);
	mockHolder.db = createLifecycleDb({
		configs: [
			{ id: "cfg_a", projectId: "proj_a", organisationId: "org_a" },
			{ id: "cfg_b", projectId: "proj_b", organisationId: "org_b" },
		],
		devices: [{ id: "dev1", databaseConfigId: "cfg_a", hostname: "ana-mac", lastSeenAt: T0, enrolledAt: at(-100), revokedAt: null }],
	});
});

describe("runLifecycle", () => {
	it("baselines everything on the first run without an alert, then raises a change once", async () => {
		const first = await runLifecycle(TENANT, report([asset("mcp:r1"), asset("mcp:r2"), asset("mcp:r3", { record: null })]), T0, deps());
		expect(first).toEqual(expect.objectContaining({ baseline: true, tracked: 3, alerts: 0 }));
		expect(emit).not.toHaveBeenCalled();
		const states = Object.fromEntries(mockHolder.db.aiInventoryObservation.rows.map((r: any) => [r.assetKey, r.state]));
		expect(states).toEqual({ "mcp:r1": "unchanged", "mcp:r2": "unchanged", "mcp:r3": "new" });

		const moved = [asset("mcp:r1", { attributes: { kind: ["mcp_server"], enabled: ["yes"], tools: ["search", "delete_all"] } }), asset("mcp:r2"), asset("mcp:r3", { record: null, attributes: { tools: ["x"] } })];
		const second = await runLifecycle(TENANT, report(moved), at(0.1), deps());
		expect(second).toEqual(expect.objectContaining({ baseline: false, changed: 1, alerts: 1 }));
		expect(emit).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "inventory.changed",
				severity: "warning",
				databaseConfigId: "cfg_a",
				organisationId: "org_a",
				dedupeKey: expect.stringMatching(/^inventory:changed:mcp:r1:[0-9a-f]{16}$/),
				link: "/compliance/ai-inventory/asset?key=mcp%3Ar1",
			})
		);
		// Field names only, never the values (an endpoint or a key name).
		expect(JSON.stringify(emit.mock.calls)).not.toContain("delete_all");
		// A pending asset's change is not news: its baseline follows it.
		expect(kinds()).toEqual(["inventory.changed"]);

		await runLifecycle(TENANT, report(moved), at(0.2), deps());
		expect(emit).toHaveBeenCalledTimes(1);
	});

	it("calls an asset vanished after the grace period only while its collector reports, and unknown when it is silent", async () => {
		await runLifecycle(TENANT, report([onMachine("tool:a", T0), onMachine("tool:b", T0)]), T0, deps());
		// Eight days on, neither tool is seen again. The machine still reports.
		mockHolder.db.collectorDevice.rows[0].lastSeenAt = at(8);
		const healthy = await runLifecycle(TENANT, report([onMachine("tool:a", T0)]), at(8), deps());
		expect(healthy.vanished).toBe(2);
		expect(kinds()).toEqual(["inventory.vanished", "inventory.vanished"]);
		expect(emit.mock.calls[0][0]).toEqual(expect.objectContaining({ severity: "info", body: expect.stringContaining("7 days") }));

		// Another environment, whose only machine went silent.
		emit.mockClear();
		mockHolder.db = createLifecycleDb({
			configs: [{ id: "cfg_a", projectId: "proj_a", organisationId: "org_a" }],
			devices: [{ id: "dev1", databaseConfigId: "cfg_a", hostname: "ana-mac", lastSeenAt: T0, enrolledAt: at(-100), revokedAt: null }],
		});
		await runLifecycle(TENANT, report([onMachine("tool:a", T0)]), T0, deps());
		const silent = await runLifecycle(TENANT, report([]), at(8), deps());
		expect(silent).toEqual(expect.objectContaining({ vanished: 0, unknown: 1, alerts: 0 }));
		expect(mockHolder.db.aiInventoryObservation.rows[0].state).toBe("unknown");

		// A source that could not be read this run is unhealthy too.
		mockHolder.db.collectorDevice.rows[0].lastSeenAt = at(8);
		const unreadable = await runLifecycle(TENANT, report([], ["apps"]), at(8.1), deps());
		expect(unreadable.unknown).toBe(1);
		// Once it reads again, the asset vanishes.
		expect((await runLifecycle(TENANT, report([]), at(8.2), deps())).vanished).toBe(1);
	});

	it("uses the organization's grace period", async () => {
		mockHolder.db.aiInventoryLifecycleSettings.rows.push({ organisationId: "org_a", vanishGraceDays: 30, historyRetentionDays: 400 });
		await runLifecycle(TENANT, report([onMachine("tool:a", T0)]), T0, deps());
		mockHolder.db.collectorDevice.rows[0].lastSeenAt = at(10);
		expect((await runLifecycle(TENANT, report([]), at(10), deps())).vanished).toBe(0);
		expect(mockHolder.db.aiInventoryObservation.rows[0].state).toBe("unchanged");
	});

	it("raises at most MAX_ALERTS_PER_RUN of each kind and sums the rest in one more", async () => {
		const many = Array.from({ length: MAX_ALERTS_PER_RUN + 5 }, (_, i) => asset(`mcp:r${i}`));
		await runLifecycle(TENANT, report(many), T0, deps());
		const changed = many.map((a) => ({ ...a, attributes: { ...a.attributes, tools: ["search", "fetch"] } }));
		await runLifecycle(TENANT, report(changed), at(0.1), deps());
		expect(emit).toHaveBeenCalledTimes(MAX_ALERTS_PER_RUN + 1);
		expect(emit.mock.calls[MAX_ALERTS_PER_RUN][0]).toEqual(expect.objectContaining({ kind: "inventory.changed", attributes: { count: 5 }, link: "/compliance/ai-inventory?lifecycle=changed" }));
	});

	it("writes a snapshot a day with the delta against the day before, and prunes past the retention", async () => {
		await runLifecycle(TENANT, report([asset("mcp:r1"), asset("mcp:r2")]), T0, deps());
		// Same day again: replaced, still the baseline.
		await runLifecycle(TENANT, report([asset("mcp:r1"), asset("mcp:r2")]), at(0.2), deps());
		expect(mockHolder.db.aiInventorySnapshot.rows).toHaveLength(1);
		expect(mockHolder.db.aiInventorySnapshot.rows[0]).toEqual(expect.objectContaining({ baseline: true, assetCount: 2 }));

		const next = [asset("mcp:r1", { attributes: { tools: ["other"] } }), asset("mcp:r2"), asset("mcp:r3", { record: null })];
		const result = await runLifecycle(TENANT, report(next), at(1), deps());
		expect(result.snapshot).toEqual(expect.objectContaining({ day: "2026-10-17", added: 1, changed: 1, removed: 0 }));
		const day = await readHistoryDay("cfg_a", new Date("2026-10-17T00:00:00Z"));
		expect(day?.changes.map((c) => [c.assetKey, c.kind])).toEqual([
			["mcp:r3", "added"],
			["mcp:r1", "changed"],
		]);
		expect((await listHistory("cfg_a")).map((e) => e.day)).toEqual(["2026-10-17", "2026-10-16"]);
		// The inventory as it stood on a day, or the newest snapshot before it.
		expect((await readSnapshotAsOf("cfg_a", new Date("2026-10-16T00:00:00Z")))?.entries.map((e) => e.k)).toEqual(["mcp:r1", "mcp:r2"]);
		expect((await readSnapshotAsOf("cfg_a", new Date("2026-12-01T00:00:00Z")))?.day).toBe("2026-10-17");
		expect(await readSnapshotAsOf("cfg_a", new Date("2026-01-01T00:00:00Z"))).toBeNull();
		// No other environment's history is touched or read.
		expect(await listHistory("cfg_b")).toEqual([]);

		// Retention: 30 days on, with a 30-day retention, the first two days go.
		mockHolder.db.aiInventoryLifecycleSettings.rows.push({ organisationId: "org_a", vanishGraceDays: 7, historyRetentionDays: 30 });
		const pruned = await runLifecycle(TENANT, report(next), at(31), deps());
		expect(pruned.pruned).toBe(1);
		expect((await listHistory("cfg_a")).map((e) => e.day)).toEqual(["2026-11-16", "2026-10-17"]);
	});
});

describe("the inventory scan runs the lifecycle on its own report", () => {
	it("and a lifecycle failure never stops the new-asset scan", async () => {
		const inventory = async () => ({ assets: [asset("mcp:r1")], unavailable: [] }) as unknown as InventoryReport;
		const failing = jest.fn(async () => {
			throw new Error("lifecycle tables missing");
		});
		const result = await scanTenant(TENANT, T0, { inventory, emit, lifecycle: failing });
		expect(result).toEqual(expect.objectContaining({ baseline: true, lifecycle: { error: "lifecycle tables missing" } }));
		expect(failing).toHaveBeenCalledWith(TENANT, expect.objectContaining({ assets: expect.any(Array) }), T0, { emit });

		const ok = await scanTenant(TENANT, at(0.1), { inventory, emit, lifecycle: runLifecycle });
		expect(ok.lifecycle).toEqual(expect.objectContaining({ baseline: true, tracked: 1 }));
	});
});

describe("wiring", () => {
	it("raises kinds the alerts registry knows, each with its own severity", () => {
		const { alertKind } = jest.requireActual("@/lib/alerts/kinds");
		expect(alertKind("inventory.changed")).toEqual(expect.objectContaining({ source: "event", defaultSeverity: "warning" }));
		expect(alertKind("inventory.vanished")).toEqual(expect.objectContaining({ source: "event", defaultSeverity: "info" }));
	});

	it("ships a migration that sorts after every migration on main when it was written", () => {
		const { readdirSync } = jest.requireActual("fs");
		const { join } = jest.requireActual("path");
		const migrations = readdirSync(join(__dirname, "../../../../../../../prisma/migrations")).filter((n: string) => /^\d{14}_/.test(n)).sort();
		expect(migrations.indexOf("20261016090000_inventory_lifecycle")).toBeGreaterThan(migrations.indexOf("20261014090000_internal_audit_and_management_review"));
	});
});
