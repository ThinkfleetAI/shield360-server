/**
 * @jest-environment node
 */
// New-asset detection: the first run registers what is there without an alert
// for each; later runs raise one `inventory.new_asset` alert per new asset,
// once, however often they run and even when two run at once.
const { createInventoryDb } = require("../../../../fixtures/inventory-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { MAX_ALERTS_PER_RUN, runInventoryScan, scanTenant, type ScanDeps } from "@/lib/platform/governance/inventory/scan";
import { toHumanFields } from "@/lib/platform/governance/inventory/records";
import type { InventoryAsset, InventoryReport } from "@/lib/platform/governance/inventory/types";

const TENANT = { databaseConfigId: "cfg_a", projectId: "proj_a", organisationId: "org_a" };
const T0 = new Date("2026-09-28T10:00:00Z");
const T1 = new Date("2026-09-28T11:00:00Z");
const T2 = new Date("2026-09-28T12:00:00Z");

const asset = (key: string, patch: Partial<InventoryAsset> = {}): InventoryAsset => ({
	key,
	type: "tool",
	name: key.split(":")[1],
	vendor: "openai",
	active: true,
	firstSeen: null,
	lastSeen: null,
	usage: { responses: 0, tokens: 0, seconds: 0, samples: 0, requests: 0, calls: 0 },
	people: ["ana"],
	machines: ["ana-mac"],
	reportedUsers: 0,
	evidence: [],
	approval: "not_covered",
	approvalReason: "policy_off",
	outside: [],
	status: "not_covered",
	decisionExpired: false,
	record: null,
	findings: {},
	related: [],
	...patch,
});

/** An inventory whose register entries come from the fake database, as the real one's do. */
function world(assets: () => InventoryAsset[]): ScanDeps & { emit: jest.Mock } {
	const emit = jest.fn(async () => undefined);
	return {
		emit,
		inventory: async (tenantId: string): Promise<InventoryReport> => {
			const rows = mockHolder.db.aiInventoryRecord.rows.filter((r: any) => r.databaseConfigId === tenantId);
			const withRecords = assets().map((a) => {
				const row = rows.find((r: any) => r.assetKey === a.key);
				return { ...a, record: row ? toHumanFields(row) : null };
			});
			return { assets: withRecords } as unknown as InventoryReport;
		},
	};
}

beforeEach(() => {
	mockHolder.db = createInventoryDb({
		configs: [
			{ id: "cfg_a", projectId: "proj_a", project: { organisationId: "org_a" } },
			{ id: "cfg_b", projectId: "proj_b", project: { organisationId: "org_b" } },
			{ id: "cfg_orphan", projectId: null, project: null },
		],
	});
});

describe("scanTenant", () => {
	it("registers what is already there on the first run without raising an alert for each", async () => {
		const deps = world(() => [asset("tool:cursor"), asset("model:gpt-4o", { type: "model" })]);
		const result = await scanTenant(TENANT, T0, deps);
		expect(result).toEqual({ databaseConfigId: "cfg_a", baseline: true, newAssets: 2, alerts: 0 });
		expect(deps.emit).not.toHaveBeenCalled();
		expect(mockHolder.db.aiInventoryRecord.rows.map((r: any) => [r.assetKey, r.detectedAt])).toEqual([
			["tool:cursor", T0],
			["model:gpt-4o", T0],
		]);
		expect(mockHolder.db.aiInventoryScan.rows).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a", lastScanAt: T0 })]);
	});

	it("raises inventory.new_asset once for an asset that appears after the first run", async () => {
		let assets = [asset("tool:cursor")];
		const deps = world(() => assets);
		await scanTenant(TENANT, T0, deps);

		assets = [asset("tool:cursor"), asset("tool:codex", { approval: "not_approved", status: "not_approved" })];
		const second = await scanTenant(TENANT, T1, deps);
		expect(second).toEqual({ databaseConfigId: "cfg_a", baseline: false, newAssets: 1, alerts: 1, expired: 0, rejectedInUse: 0 });
		expect(deps.emit).toHaveBeenCalledTimes(1);
		expect(deps.emit).toHaveBeenCalledWith(
			expect.objectContaining({
				organisationId: "org_a",
				projectId: "proj_a",
				databaseConfigId: "cfg_a",
				kind: "inventory.new_asset",
				severity: "warning",
				dedupeKey: "inventory:tool:codex",
				link: "/compliance/ai-inventory/asset?key=tool%3Acodex",
				attributes: { assetType: "tool", vendor: "openai", approval: "not_approved" },
			})
		);
		// Nothing personal goes to chat channels and email.
		const alert = deps.emit.mock.calls[0][0] as { title: string; body: string };
		expect(`${alert.title} ${alert.body}`).not.toMatch(/ana/);

		// The next run finds nothing new.
		const third = await scanTenant(TENANT, T2, deps);
		expect(third).toEqual(expect.objectContaining({ newAssets: 0, alerts: 0 }));
		expect(deps.emit).toHaveBeenCalledTimes(1);
		expect(mockHolder.db.aiInventoryScan.rows[0]).toEqual(expect.objectContaining({ lastScanAt: T2, lastNewAssets: 0 }));
	});

	it("raises an alert only from the run that registered the asset when two runs overlap", async () => {
		const deps = world(() => [asset("tool:cursor")]);
		await scanTenant(TENANT, T0, world(() => []));
		// Both runs read the inventory before either registers the asset.
		const [a, b] = await Promise.all([scanTenant(TENANT, T1, deps), scanTenant(TENANT, T1, deps)]);
		expect(a.alerts + b.alerts).toBe(1);
		expect(deps.emit).toHaveBeenCalledTimes(1);
	});

	it("does not treat an asset seen again after going quiet as new, nor an entry someone made by hand", async () => {
		await scanTenant(TENANT, T0, world(() => [asset("tool:cursor")]));
		await mockHolder.db.aiInventoryRecord.create({ data: { databaseConfigId: "cfg_a", assetKey: "tool:handmade", owner: "Security" } });
		const deps = world(() => [asset("tool:cursor"), asset("tool:handmade")]);
		expect((await scanTenant(TENANT, T1, deps)).alerts).toBe(0);
		expect(deps.emit).not.toHaveBeenCalled();
	});

	it("does not register an asset that is only a register entry not seen lately", async () => {
		await scanTenant(TENANT, T0, world(() => []));
		const deps = world(() => [asset("tool:gone", { active: false })]);
		expect((await scanTenant(TENANT, T1, deps)).newAssets).toBe(0);
	});

	it(`raises at most ${MAX_ALERTS_PER_RUN} alerts in a run, and one more that counts the rest`, async () => {
		await scanTenant(TENANT, T0, world(() => []));
		const many = Array.from({ length: MAX_ALERTS_PER_RUN + 4 }, (_, i) => asset(`tool:t${i}`));
		const deps = world(() => many);
		const result = await scanTenant(TENANT, T1, deps);
		expect(result).toEqual(expect.objectContaining({ newAssets: MAX_ALERTS_PER_RUN + 4, alerts: MAX_ALERTS_PER_RUN + 1 }));
		const last = deps.emit.mock.calls[MAX_ALERTS_PER_RUN][0] as { title: string; dedupeKey: string };
		expect(last.title).toMatch(/^4 more new assets/);
		expect(last.dedupeKey).toMatch(/^inventory:more:/);
	});
});

describe("runInventoryScan", () => {
	it("scans every database config that belongs to a project, each in its own organization, and carries on past a failure", async () => {
		const seen: string[] = [];
		const deps = world(() => [asset("tool:cursor")]);
		const inventory = deps.inventory;
		deps.inventory = async (tenantId, now) => {
			seen.push(tenantId);
			if (tenantId === "cfg_b") throw new Error("ClickHouse is down");
			return inventory(tenantId, now);
		};
		const result = await runInventoryScan(T0, deps);
		expect(seen).toEqual(["cfg_a", "cfg_b"]);
		expect(result).toEqual(expect.objectContaining({ scanned: 2, failed: 1 }));
		// Records are written only for the tenant whose inventory was read.
		expect(mockHolder.db.aiInventoryRecord.rows.map((r: any) => r.databaseConfigId)).toEqual(["cfg_a"]);
	});
});

describe("decision alerts", () => {
	const T3 = new Date("2026-09-28T13:00:00Z");
	const expiredAt = "2026-09-28T12:30:00.000Z";

	/** An asset whose recorded decision the test sets, as the real inventory computes it. */
	const decided = (key: string, patch: Partial<InventoryAsset>, fields: Record<string, unknown>) => {
		const row = mockHolder.db.aiInventoryRecord.rows.find((r: any) => r.assetKey === key);
		Object.assign(row, fields);
		return asset(key, patch);
	};

	it("raises a lapse once, in the run after it happened, and a rejected asset seen since the last run", async () => {
		let assets = [asset("tool:cursor"), asset("tool:codex")];
		const deps = world(() => assets);
		await scanTenant(TENANT, T0, deps);
		await scanTenant(TENANT, T2, deps);
		expect(deps.emit).not.toHaveBeenCalled();

		assets = [
			decided("tool:cursor", { status: "not_approved", approval: "not_approved", decisionExpired: true }, { statusOverride: "exception", decisionExpiresAt: new Date(expiredAt) }),
			decided("tool:codex", { status: "rejected", lastSeen: "2026-09-28T12:45:00.000Z", people: ["ana", "ben"] }, { statusOverride: "rejected" }),
		];
		const run = await scanTenant(TENANT, T3, deps);
		expect(run).toEqual(expect.objectContaining({ expired: 1, rejectedInUse: 1, alerts: 2 }));
		expect(deps.emit).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "inventory.decision_expired", severity: "warning", dedupeKey: `inventory:expired:tool:cursor:${expiredAt}`, databaseConfigId: "cfg_a" })
		);
		expect(deps.emit).toHaveBeenCalledWith(expect.objectContaining({ kind: "inventory.rejected_in_use", dedupeKey: "inventory:rejected:tool:codex" }));
		// Counts, never names.
		for (const [alert] of deps.emit.mock.calls as any[]) expect(`${alert.title} ${alert.body}`).not.toMatch(/ana|ben/);

		// The next run: the lapse is old news, and nothing was seen since.
		const next = await scanTenant(TENANT, new Date("2026-09-28T14:00:00Z"), deps);
		expect(next).toEqual(expect.objectContaining({ expired: 0, rejectedInUse: 0, alerts: 0 }));
	});

	it("raises nothing for decisions on the first run", async () => {
		const deps = world(() => [asset("tool:codex", { status: "rejected", lastSeen: "2026-09-28T09:00:00.000Z" })]);
		const result = await scanTenant(TENANT, T0, deps);
		expect(result.alerts).toBe(0);
		expect(deps.emit).not.toHaveBeenCalled();
	});
});
