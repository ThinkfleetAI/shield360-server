/**
 * @jest-environment node
 *
 * SHIELD: AI intake — alerts: registered kinds, the expiring alert raised
 * once per expiry date, and no text a person typed in any of them.
 */
type Row = Record<string, any>;
const mockRows: Row[] = [];
const mockDb = {
	aiIntakeRequest: {
		findMany: jest.fn(async ({ where }: Row) =>
			mockRows.filter((r) => r.status === where.status && r.decisionExpiresAt > where.decisionExpiresAt.gt && r.decisionExpiresAt <= where.decisionExpiresAt.lte)
		),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const row = mockRows.find((r) => r.id === where.id && r.status === where.status && (r.expiringAlertedFor?.getTime() ?? null) === (where.expiringAlertedFor?.getTime() ?? null));
			if (!row) return { count: 0 };
			Object.assign(row, data);
			return { count: 1 };
		}),
	},
	databaseConfig: { findUnique: jest.fn(async () => ({ projectId: "proj_a", project: { organisationId: "org_a" } })) },
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { alertKinds } from "@/lib/alerts/kinds";
import { alertDecided, alertSubmitted, runIntakeExpiringAlerts } from "@/lib/platform/governance/intake/alerts";
import type { IntakeView } from "@/lib/platform/governance/intake/types";

const NOW = new Date("2026-10-12T12:00:00.000Z");
const DAY = 86_400_000;
const config = { projectId: "proj_a", project: { organisationId: "org_a" } };

const request = (patch: Partial<IntakeView> = {}) =>
	({
		id: "cintake000000000000000001",
		assetType: "tool",
		name: "Secret Project Tool",
		purpose: "For Ana Lima",
		justification: "Because Bo said so",
		status: "submitted",
		dataCategories: ["email"],
		requestedDays: 90,
		riskRating: null,
		decisionExpiresAt: null,
		updatedAt: NOW.toISOString(),
		...patch,
	}) as IntakeView;

beforeEach(() => {
	jest.clearAllMocks();
	mockRows.length = 0;
});

it("registers the three intake kinds", () => {
	const kinds = alertKinds().map((k) => k.kind);
	expect(kinds).toEqual(expect.arrayContaining(["intake.submitted", "intake.decided", "intake.expiring"]));
});

it("raises submitted and decided alerts with the type, statuses and dates only", async () => {
	const emit = jest.fn(async () => undefined);
	await alertSubmitted("cfg_a", request(), { emit });
	await alertDecided("cfg_a", request({ status: "approved", riskRating: "high", decisionExpiresAt: "2026-12-31T23:59:59.999Z" }), { emit });
	await alertDecided("cfg_a", request({ status: "in_review" }), { emit });
	expect(emit.mock.calls.map(([a]: any) => [a.kind, a.severity, a.link])).toEqual([
		["intake.submitted", "info", "/compliance/ai-requests?request=cintake000000000000000001"],
		["intake.decided", "warning", "/compliance/ai-requests?request=cintake000000000000000001"],
	]);
	expect(JSON.stringify(emit.mock.calls)).not.toMatch(/Secret Project|Ana Lima|Bo said/);
});

it("raises intake.expiring once per expiry date for approvals lapsing within 14 days", async () => {
	mockRows.push(
		{ id: "soon", databaseConfigId: "cfg_a", status: "approved", assetType: "model", riskRating: "medium", decisionExpiresAt: new Date(NOW.getTime() + 5 * DAY), expiringAlertedFor: null, databaseConfig: config },
		{ id: "later", databaseConfigId: "cfg_a", status: "approved", assetType: "tool", riskRating: "low", decisionExpiresAt: new Date(NOW.getTime() + 40 * DAY), expiringAlertedFor: null, databaseConfig: config },
		{ id: "lapsed", databaseConfigId: "cfg_a", status: "approved", assetType: "tool", riskRating: "low", decisionExpiresAt: new Date(NOW.getTime() - DAY), expiringAlertedFor: null, databaseConfig: config }
	);
	const emit = jest.fn(async () => undefined);
	expect(await runIntakeExpiringAlerts(NOW, { emit })).toEqual({ expiring: 1, alerts: 1, failed: 0 });
	expect(emit.mock.calls.map(([a]: any) => [a.kind, a.attributes.expires])).toEqual([["intake.expiring", new Date(NOW.getTime() + 5 * DAY).toISOString().slice(0, 10)]]);
	expect(await runIntakeExpiringAlerts(NOW, { emit })).toEqual({ expiring: 1, alerts: 0, failed: 0 });
	// A new expiry raises it again.
	mockRows[0].decisionExpiresAt = new Date(NOW.getTime() + 10 * DAY);
	expect((await runIntakeExpiringAlerts(NOW, { emit })).alerts).toBe(1);
});
