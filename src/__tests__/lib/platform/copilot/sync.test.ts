/**
 * @jest-environment node
 */
const mockFindUnique = jest.fn();
const mockUpdate = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { connectorInstance: { findUnique: (...a: unknown[]) => mockFindUnique(...a), update: (...a: unknown[]) => mockUpdate(...a) } },
}));
const mockCollector = jest.fn();
jest.mock("@/lib/platform/common", () => ({ dataCollector: (...a: unknown[]) => mockCollector(...a) }));
jest.mock("@/lib/platform/copilot/github", () => {
	const actual = jest.requireActual("@/lib/platform/copilot/github");
	return { ...actual, readDailyReport: jest.fn(), readAuditEvents: jest.fn() };
});

import { readAuditEvents, readDailyReport } from "@/lib/platform/copilot/github";
import { copilotUsageSettings, daysToRead, FIRST_SYNC_DAYS, RESYNC_DAYS, syncCopilotUsage } from "@/lib/platform/copilot/sync";
import { COPILOT_AUDIT_EVENTS_TABLE, COPILOT_USER_DAILY_TABLE } from "@/lib/platform/copilot/table-details";

const TENANT = "11111111-1111-4111-8111-111111111111";
const row = { id: "spend:abc", type: "github_copilot", projectId: "p", environment: "production" } as never;
const input = (settings: Record<string, unknown>) => ({ settings: { org: "acme", ...settings }, token: "t", network: {}, seats: [] });

beforeEach(() => {
	jest.clearAllMocks();
	mockCollector.mockResolvedValue({ err: null, data: [] });
	mockFindUnique.mockResolvedValue({ metadata: "{}" });
	(readDailyReport as jest.Mock).mockResolvedValue([]);
});

const inserted = (table: string) => mockCollector.mock.calls.filter(([arg, kind]) => kind === "insert" && arg.table === table).flatMap(([arg]) => arg.values);

describe("syncCopilotUsage", () => {
	it("reads 28 days the first time and 3 after, ending yesterday", () => {
		const now = new Date("2026-10-14T12:00:00Z");
		expect(daysToRead(FIRST_SYNC_DAYS, now)).toHaveLength(28);
		expect(daysToRead(RESYNC_DAYS, now)).toEqual(["2026-10-11", "2026-10-12", "2026-10-13"]);
	});

	it("defaults usage on and the audit log off", () => {
		expect(copilotUsageSettings({ org: "acme" })).toMatchObject({ usageMetrics: true, auditLog: false });
		expect(copilotUsageSettings({ usageMetrics: false, auditLog: true })).toMatchObject({ usageMetrics: false, auditLog: true });
	});

	it("writes each user's day to the tenant, and remembers where usage starts", async () => {
		(readDailyReport as jest.Mock).mockImplementation(async (_c: unknown, report: string, day: string) =>
			report === "users-1-day" ? [{ day, user_login: "octo", code_generation_activity_count: 2 }] : []
		);
		const out = await syncCopilotUsage(row, [TENANT], input({}), new Date("2026-10-14T12:00:00Z"));
		expect(out.warnings).toEqual([]);
		const users = inserted(COPILOT_USER_DAILY_TABLE);
		expect(users).toHaveLength(28);
		expect(users[0]).toMatchObject({ database_config_id: TENANT, connector_id: "spend:abc", user_login: "octo", scope: "organization", owner: "acme" });
		expect(JSON.parse(mockUpdate.mock.calls[0][0].data.metadata)).toMatchObject({ copilotUsageFrom: "2026-09-16" });
		// Every delete is scoped to the tenant and this connector.
		for (const [arg, kind] of mockCollector.mock.calls) {
			if (kind === "command") expect(arg.query).toContain(`connector_id = 'spend:abc'`);
		}
	});

	it("reports a metrics failure as a warning and still writes seats", async () => {
		(readDailyReport as jest.Mock).mockRejectedValue(new Error("HTTP 403"));
		const out = await syncCopilotUsage(row, [TENANT], { ...input({}), seats: [{ user_login: "octo" } as never] });
		expect(out.warnings[0]).toMatch(/usage metrics not read: HTTP 403/);
		expect(inserted(COPILOT_USER_DAILY_TABLE)).toHaveLength(0);
		expect(mockCollector.mock.calls.some(([arg, kind]) => kind === "insert" && arg.table === "shield360_copilot_seat_activity")).toBe(true);
	});

	it("reads the audit log only when switched on", async () => {
		await syncCopilotUsage(row, [TENANT], input({ usageMetrics: false }));
		expect(readAuditEvents).not.toHaveBeenCalled();
		(readAuditEvents as jest.Mock).mockResolvedValue([
			{ event_id: "e1", at: "2026-10-10T00:00:00.000Z", action: "copilot.policy_changed", actor: "a", target_user: "", target_team: "", operation_type: "" },
		]);
		const out = await syncCopilotUsage(row, [TENANT], input({ usageMetrics: false, auditLog: true }));
		expect(out.parts.join(" ")).toMatch(/1 Copilot audit event/);
		expect(inserted(COPILOT_AUDIT_EVENTS_TABLE)[0]).toMatchObject({ event_id: "e1", at: "2026-10-10 00:00:00.000" });
	});
});
