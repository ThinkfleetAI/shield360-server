/**
 * @jest-environment node
 *
 * SHIELD: configuration as code — the two reads the Terraform provider adds:
 * one alert rule by id (getRule) and one SLO as stored (sloDefinition). Each
 * answers only inside the caller's scope (another project's or environment's
 * row is a 404, like an unknown id), and the SLO read never touches telemetry.
 */
const { createAlertsDb, model } = require("../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: jest.fn(), allows: jest.fn(() => true) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
const mockReader = jest.fn();
jest.mock("@/lib/slo/read", () => ({
	...jest.requireActual("@/lib/slo/read"),
	traceReader: () => mockReader,
}));

import { createRule, getRule } from "@/lib/alerts/service";
import { sloDefinition } from "@/lib/slo/store";
import type { AlertScope } from "@/lib/alerts/scope";

const scope = (over: Partial<AlertScope> = {}): AlertScope => ({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", userId: "u1", canManage: true, ...over });

beforeEach(() => {
	const db = (mockHolder.db = createAlertsDb());
	db.serviceLevelObjective = model("serviceLevelObjective", { prefix: "slo" });
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "A" }, { id: "proj_b", organisationId: "org_b", name: "B" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	mockReader.mockReset();
});

describe("getRule", () => {
	it("reads a rule of the caller's project, and nothing outside it", async () => {
		const made = await createRule(scope(), { name: "Spend", type: "spend_over", params: { amount: 500, windowHours: 24 } });
		const read = await getRule(scope(), made.id);
		expect(read).toEqual(expect.objectContaining({ id: made.id, name: "Spend", type: "spend_over", firing: false }));
		expect(read.params).toEqual(expect.objectContaining({ amount: 500, windowHours: 24 }));

		await expect(getRule(scope({ organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b" }), made.id)).rejects.toMatchObject({ status: 404 });
		await expect(getRule(scope({ projectId: "proj_other" }), made.id)).rejects.toMatchObject({ status: 404 });
		await expect(getRule(scope(), "rul_missing")).rejects.toMatchObject({ status: 404 });
		await expect(getRule(scope(), "../etc/passwd")).rejects.toMatchObject({ status: 404 });
	});
});

describe("sloDefinition", () => {
	it("reads the SLO as stored, in the caller's environment only, without reading telemetry", async () => {
		mockHolder.db.serviceLevelObjective.rows.push({
			id: "slo_1",
			organisationId: "org_a",
			projectId: "proj_a",
			databaseConfigId: "cfg_a",
			name: "Checkout availability",
			description: "",
			service: "checkout",
			indicator: "availability",
			latencyThresholdMs: null,
			uptimeMonitorId: null,
			target: 99.9,
			windowDays: 28,
			snapshot: null,
			refreshedAt: null,
			lastError: null,
			createdAt: new Date("2026-11-01T00:00:00Z"),
		});
		const view = await sloDefinition(scope(), "slo_1");
		expect(view).toEqual(expect.objectContaining({ id: "slo_1", service: "checkout", target: 99.9, windowDays: 28, createdAt: "2026-11-01T00:00:00.000Z" }));
		expect(mockReader).not.toHaveBeenCalled();

		// Another environment of the same project, or another organisation, does not hold it.
		await expect(sloDefinition(scope({ databaseConfigId: "cfg_a2" }), "slo_1")).rejects.toMatchObject({ status: 404 });
		await expect(sloDefinition(scope({ organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b" }), "slo_1")).rejects.toMatchObject({ status: 404 });
		await expect(sloDefinition(scope(), "bad id!")).rejects.toMatchObject({ status: 404 });
	});
});
