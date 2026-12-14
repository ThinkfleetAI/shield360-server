/**
 * @jest-environment node
 *
 * The risk scan against an in-memory database: it fills the register from
 * findings and refreshes it, leaves closed and accepted risks alone as the
 * rules say, reopens a lapsed acceptance exactly once with one alert, and
 * raises each upward score crossing once — none on the first run.
 */
const { createRiskDb } = require("../../../../fixtures/risk-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { runRiskScan, scanTenantRisks, type RiskScanDeps } from "@/lib/platform/governance/risk/scan";
import type { ViolationSignal } from "@/lib/platform/governance/risk/rules";
import type { InventoryAsset, InventoryReport } from "@/lib/platform/governance/inventory/types";

const T0 = new Date("2026-09-30T10:00:00.000Z");
const later = (hours: number) => new Date(T0.getTime() + hours * 3_600_000);
const TENANT = { databaseConfigId: "cfg_a", projectId: "proj_a", organisationId: "org_a" };

const asset = (key: string, patch: Partial<InventoryAsset> = {}): InventoryAsset => ({
	key,
	type: "tool",
	name: key.split(":")[1],
	vendor: "openai",
	active: true,
	firstSeen: "2026-09-01T00:00:00.000Z",
	lastSeen: "2026-09-29T00:00:00.000Z",
	usage: { responses: 10, tokens: 0, seconds: 0, samples: 0, requests: 0, calls: 0 },
	people: ["ana"],
	machines: ["ana-mac"],
	reportedUsers: 0,
	evidence: [],
	approval: "approved",
	approvalReason: "inside",
	outside: [],
	status: "approved",
	decisionExpired: false,
	record: { owner: "Platform", riskRating: "low" } as InventoryAsset["record"],
	findings: {},
	related: [],
	...patch,
});

const signal = (patch: Partial<ViolationSignal> = {}): ViolationSignal => ({
	category: "sensitive_data",
	outcome: "sent_anyway",
	severity: "critical",
	tool: "cursor",
	model: "",
	count: 30,
	people: 2,
	first: "2026-09-20T00:00:00.000Z",
	last: "2026-09-29T00:00:00.000Z",
	...patch,
});

let assets: InventoryAsset[];
let violations: ViolationSignal[];
const emit = jest.fn(async () => undefined);
const deps: RiskScanDeps = {
	inventory: async () => ({ lookbackDays: 90, assets }) as InventoryReport,
	violations: async () => ({ signals: violations, unavailable: [] }),
	emit: emit as unknown as RiskScanDeps["emit"],
};
const kinds = () => emit.mock.calls.map((call) => (call as unknown as [{ kind: string }])[0].kind);
const risks = () => mockHolder.db.aiRisk.rows as Record<string, any>[];
const byKey = (autoKey: string) => risks().find((r) => r.autoKey === autoKey)!;

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = createRiskDb();
	assets = [asset("tool:cursor"), asset("tool:codex", { status: "rejected" })];
	violations = [signal()];
});

describe("filling the register", () => {
	it("creates a risk per finding on the first run, with evidence and links, and raises no score alerts", async () => {
		const result = await scanTenantRisks(TENANT, T0, deps);
		expect(result).toEqual(expect.objectContaining({ baseline: true, created: 2, refreshed: 0, alerts: 0 }));
		expect(byKey("sensitive_data:cursor")).toEqual(
			expect.objectContaining({ databaseConfigId: "cfg_a", status: "open", source: "sensitive_data", category: "data_leakage", likelihood: 5, impact: 5, assetKeys: ["tool:cursor"] })
		);
		expect(byKey("sensitive_data:cursor").evidence).toEqual(expect.objectContaining({ count: 30, link: "/compliance/policies?tab=violations&category=sensitive_data" }));
		expect(byKey("rejected_in_use:tool:codex")).toBeTruthy();
		expect(mockHolder.db.aiRiskSettings.rows[0]).toEqual(expect.objectContaining({ lastScanAt: T0 }));
		expect(emit).not.toHaveBeenCalled();
	});

	it("refreshes evidence and likelihood on the next run, keeps what people set, and adds no duplicates", async () => {
		await scanTenantRisks(TENANT, T0, deps);
		Object.assign(byKey("sensitive_data:cursor"), { status: "treating", impact: 2, owner: "Sec team", assetKeys: ["tool:cursor", "model:gpt-5"] });
		violations = [signal({ count: 1, last: "2026-09-30T09:00:00.000Z" })];
		const result = await scanTenantRisks(TENANT, later(1), deps);
		expect(result).toEqual(expect.objectContaining({ created: 0, refreshed: 2 }));
		expect(risks()).toHaveLength(2);
		const risk = byKey("sensitive_data:cursor");
		expect(risk).toEqual(expect.objectContaining({ status: "treating", impact: 2, owner: "Sec team", likelihood: 2 }));
		expect(risk.assetKeys).toEqual(["tool:cursor", "model:gpt-5"]);
		expect(risk.evidence.count).toBe(1);
	});

	it("never reopens a closed risk without new evidence, and reopens it on evidence seen after it was closed", async () => {
		await scanTenantRisks(TENANT, T0, deps);
		Object.assign(byKey("sensitive_data:cursor"), { status: "closed", closedAt: later(0.5) });
		await scanTenantRisks(TENANT, later(1), deps);
		expect(byKey("sensitive_data:cursor").status).toBe("closed");

		violations = [signal({ last: later(1.5).toISOString() })];
		const result = await scanTenantRisks(TENANT, later(2), deps);
		expect(result.reopened).toBe(1);
		expect(byKey("sensitive_data:cursor")).toEqual(expect.objectContaining({ status: "open", closedAt: null }));
	});

	it("does not touch an accepted risk until its acceptance runs out, then reopens it and alerts once", async () => {
		await scanTenantRisks(TENANT, T0, deps);
		const risk = byKey("sensitive_data:cursor");
		Object.assign(risk, { status: "accepted", likelihood: 1, acceptanceRationale: "Contract covers it", acceptanceExpiresAt: later(5), acceptedAt: T0 });
		violations = [signal({ count: 500 })];

		await scanTenantRisks(TENANT, later(1), deps);
		expect(risk).toEqual(expect.objectContaining({ status: "accepted", likelihood: 1 }));
		expect(kinds()).not.toContain("risk.acceptance_expired");

		const result = await scanTenantRisks(TENANT, later(6), deps);
		expect(result.acceptancesLapsed).toBe(1);
		expect(risk.status).toBe("open");
		// Refreshed in the same run, now that it is open again.
		expect(risk.likelihood).toBe(5);
		const lapse = emit.mock.calls.map((c) => (c as unknown as [Record<string, any>])[0]).filter((a) => a.kind === "risk.acceptance_expired");
		expect(lapse).toEqual([
			expect.objectContaining({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", link: `/compliance/risk-register?risk=${risk.id}` }),
		]);
		// Its title, which a person wrote, is not in the alert.
		expect(JSON.stringify(lapse)).not.toContain("Contract covers it");

		await scanTenantRisks(TENANT, later(7), deps);
		expect(kinds().filter((k) => k === "risk.acceptance_expired")).toHaveLength(1);
	});

	it("reopens a manual accepted risk whose acceptance ran out, too", async () => {
		await scanTenantRisks(TENANT, T0, deps);
		mockHolder.db.aiRisk.rows.push({ id: "manual0001", databaseConfigId: "cfg_a", title: "Vendor contract with Ana", category: "vendor", likelihood: 2, impact: 3, status: "accepted", acceptanceExpiresAt: later(1), assetKeys: [], source: "manual", autoKey: null });
		await scanTenantRisks(TENANT, later(2), deps);
		expect(risks().find((r) => r.id === "manual0001")?.status).toBe("open");
		expect(JSON.stringify(emit.mock.calls)).not.toContain("Ana");
	});

	it("keeps each database config's risks to itself", async () => {
		await scanTenantRisks(TENANT, T0, deps);
		await scanTenantRisks({ ...TENANT, databaseConfigId: "cfg_b" }, T0, deps);
		expect(risks().filter((r) => r.databaseConfigId === "cfg_a")).toHaveLength(2);
		expect(risks().filter((r) => r.databaseConfigId === "cfg_b")).toHaveLength(2);
		Object.assign(byKey("sensitive_data:cursor"), { status: "closed", closedAt: later(10) });
		// cfg_b's copy is untouched.
		expect(risks().filter((r) => r.autoKey === "sensitive_data:cursor" && r.status === "open")).toHaveLength(1);
	});
});

describe("score threshold", () => {
	it("raises risk.threshold once when an asset rises to the threshold, and again only after it drops below", async () => {
		assets = [asset("tool:cursor")];
		violations = [];
		await scanTenantRisks(TENANT, T0, deps);
		expect(emit).not.toHaveBeenCalled();

		// Rejected and in use, high rated, with sensitive data sent anyway: well above 70.
		assets = [asset("tool:cursor", { status: "rejected", record: { owner: "", riskRating: "high" } as InventoryAsset["record"] })];
		violations = [signal()];
		await scanTenantRisks(TENANT, later(1), deps);
		const threshold = emit.mock.calls.map((c) => (c as unknown as [Record<string, any>])[0]).filter((a) => a.kind === "risk.threshold");
		expect(threshold).toEqual([expect.objectContaining({ link: "/compliance/ai-inventory/asset?key=tool%3Acursor", attributes: expect.objectContaining({ threshold: 70 }) })]);
		expect(threshold[0].attributes.score).toBeGreaterThanOrEqual(70);

		await scanTenantRisks(TENANT, later(2), deps);
		expect(kinds().filter((k) => k === "risk.threshold")).toHaveLength(1);

		assets = [asset("tool:cursor")];
		violations = [];
		mockHolder.db.aiRisk.rows.length = 0;
		await scanTenantRisks(TENANT, later(3), deps);
		assets = [asset("tool:cursor", { status: "rejected", record: { owner: "", riskRating: "high" } as InventoryAsset["record"] })];
		violations = [signal()];
		await scanTenantRisks(TENANT, later(4), deps);
		expect(kinds().filter((k) => k === "risk.threshold")).toHaveLength(2);
	});

	it("uses the database config's own threshold", async () => {
		mockHolder.db.aiRiskSettings.rows.push({ id: "s1", databaseConfigId: "cfg_a", scoreThreshold: 10, lastScanAt: T0, assetsAboveThreshold: [] });
		assets = [asset("tool:cursor", { status: "under_review" })];
		violations = [];
		await scanTenantRisks(TENANT, later(1), deps);
		expect(kinds()).toEqual(["risk.threshold"]);
	});
});

describe("runRiskScan", () => {
	it("scans every database config in a project, and carries on past one that fails", async () => {
		mockHolder.db = createRiskDb({
			configs: [
				{ id: "cfg_a", projectId: "proj_a", project: { organisationId: "org_a" } },
				{ id: "cfg_b", projectId: "proj_b", project: { organisationId: "org_b" } },
				{ id: "cfg_orphan", projectId: null, project: null },
			],
		});
		const failing: RiskScanDeps = { ...deps, inventory: async (tenantId) => (tenantId === "cfg_b" ? Promise.reject(new Error("boom")) : deps.inventory(tenantId, T0)) };
		const result = await runRiskScan(T0, failing);
		expect(result).toEqual(expect.objectContaining({ scanned: 2, failed: 1, created: 2 }));
		expect(risks().every((r) => r.databaseConfigId === "cfg_a")).toBe(true);
	});
});
