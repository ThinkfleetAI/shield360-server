/**
 * @jest-environment node
 */
const mockFindMany = jest.fn();
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findMany: (...a: unknown[]) => mockFindMany(...a) } } }));
jest.mock("@/lib/platform/connectors/inspection/run", () => ({ DEFAULT_INSPECTION_TYPE: "builtin-inspection", runInspection: jest.fn() }));
jest.mock("@/lib/platform/connectors/inspection/connectors", () => ({ savedInspectionSettings: jest.fn().mockResolvedValue({}) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { runScheduledInspection } from "@/lib/platform/connectors/inspection/scheduled";
import { runInspection } from "@/lib/platform/connectors/inspection/run";

const run = runInspection as jest.Mock;

beforeEach(() => {
	jest.clearAllMocks();
	mockFindMany.mockResolvedValue([{ id: "db-a" }, { id: "db-b" }]);
});

describe("runScheduledInspection", () => {
	it("runs only the built-in detector, over the last ten minutes of every project database", async () => {
		run.mockResolvedValue({ findingsWritten: 2 });
		const now = new Date("2026-09-29T12:00:00Z");
		const result = await runScheduledInspection(now);
		expect(result).toEqual({ tenants: 2, findings: 4, failed: 0 });
		for (const [args] of run.mock.calls) {
			expect(args.connectorType).toBe("builtin-inspection");
			expect(args.window).toEqual({ start: new Date("2026-09-29T11:50:00Z"), end: now });
		}
		expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { projectId: { not: null } } }));
	});

	it("carries on past a project that fails", async () => {
		run.mockRejectedValueOnce(new Error("boom")).mockResolvedValue({ findingsWritten: 1 });
		expect(await runScheduledInspection()).toEqual({ tenants: 2, findings: 1, failed: 1 });
	});
});
