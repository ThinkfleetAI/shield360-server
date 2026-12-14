/**
 * @jest-environment node
 *
 * SHIELD: EU AI Act Art. 73 — an open serious incident past its deadline
 * raises one alert per deadline, through the existing alert channels, naming
 * the system as the inventory found it and never the incident's own text.
 */
type Row = Record<string, any>;
const mockRows: Row[] = [];
const mockDb = {
	aiSeriousIncident: {
		findMany: jest.fn(async () => mockRows),
		updateMany: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
			const row = mockRows.find((r) => r.id === where.id && (r.overdueAlertedFor?.getTime?.() ?? null) === (where.overdueAlertedFor?.getTime?.() ?? null));
			if (!row) return { count: 0 };
			Object.assign(row, data);
			return { count: 1 };
		}),
	},
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));
jest.mock("@/lib/platform/collector/tenant", () => ({ isValidTenantId: () => true }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { runIncidentOverdueAlerts } from "@/lib/platform/governance/eu-ai-act/alerts";

const NOW = new Date("2026-10-14T12:00:00.000Z");

beforeEach(() => {
	mockRows.length = 0;
	mockRows.push({
		id: "incaaaaaaaaaaaaaaaaaaaa1",
		databaseConfigId: "cfg_a",
		assetName: "credit-triage",
		title: "Case 9: Ana Lima refused",
		category: "fundamental_rights",
		widespread: false,
		deadlineAt: new Date("2026-10-10T00:00:00.000Z"),
		overdueAlertedFor: null,
		databaseConfig: { projectId: "proj_a", project: { organisationId: "org_a" } },
	});
});

describe("runIncidentOverdueAlerts", () => {
	it("raises one critical alert per deadline, without the incident's text", async () => {
		const emit = jest.fn(async () => undefined);
		expect(await runIncidentOverdueAlerts(NOW, { emit })).toEqual({ overdue: 1, alerts: 1, failed: 0 });
		expect(emit).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "ai_incident.overdue", severity: "critical", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", attributes: expect.objectContaining({ basis: "73(2)" }) })
		);
		expect(JSON.stringify((emit.mock.calls as unknown[][])[0][0])).not.toContain("Ana Lima");
		// Run again: the deadline was already alerted.
		expect(await runIncidentOverdueAlerts(NOW, { emit })).toEqual({ overdue: 1, alerts: 0, failed: 0 });
		expect(emit).toHaveBeenCalledTimes(1);
		// It reads only open incidents with no report, past their deadline.
		expect((mockDb.aiSeriousIncident.findMany.mock.calls[0] as unknown as [{ where: Row }])[0].where).toEqual({ status: "open", deadlineAt: { lt: NOW }, initialReportAt: null, reportSentAt: null });
	});
});
