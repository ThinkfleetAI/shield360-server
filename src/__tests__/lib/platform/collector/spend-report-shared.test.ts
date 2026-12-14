/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/collector/spend-report", () => ({ getSpendReport: jest.fn() }));
jest.mock("@/lib/platform/spend/ai-cost", () => ({ readAiCost: jest.fn() }));

import { getSpendReport } from "@/lib/platform/collector/spend-report";
import { readAiCost } from "@/lib/platform/spend/ai-cost";
import { clearSharedSpend, sharedAiCost, sharedSpendReport } from "@/lib/platform/collector/spend-report-shared";

const window = { start: new Date("2026-10-11T17:00:00Z"), end: new Date("2026-10-12T17:00:00Z") };

beforeEach(() => {
	jest.clearAllMocks();
	clearSharedSpend();
	(getSpendReport as jest.Mock).mockImplementation(async (_w, tenantId) => ({ tenantId, totals: { seatCost: 1, chargedCost: 2 } }));
	(readAiCost as jest.Mock).mockResolvedValue({ total: 3 });
});

describe("shared spend report (Home's two reads at once)", () => {
	it("reads a tenant's window once when Home's summary and Cost card ask together", async () => {
		const [a, b, cost] = await Promise.all([
			sharedSpendReport(window, "tenant-a", "UTC"),
			sharedSpendReport(window, "tenant-a", "UTC"),
			sharedAiCost(window, "tenant-a", "UTC"),
		]);
		expect(a).toBe(b);
		expect(cost).toEqual({ total: 3 });
		expect(getSpendReport).toHaveBeenCalledTimes(1);
		expect(readAiCost).toHaveBeenCalledTimes(1);
	});

	it("never hands one tenant's report to another, nor shares across windows or zones", async () => {
		const a = await sharedSpendReport(window, "tenant-a", "UTC");
		const b = await sharedSpendReport(window, "tenant-b", "UTC");
		await sharedSpendReport(window, "tenant-a", "Europe/London");
		await sharedSpendReport({ start: window.start, end: new Date(window.end.getTime() + 1000) }, "tenant-a", "UTC");
		expect((a as unknown as { tenantId: string }).tenantId).toBe("tenant-a");
		expect((b as unknown as { tenantId: string }).tenantId).toBe("tenant-b");
		expect(getSpendReport).toHaveBeenCalledTimes(4);
	});

	it("does not keep a failed read", async () => {
		(getSpendReport as jest.Mock).mockRejectedValueOnce(new Error("down"));
		await expect(sharedSpendReport(window, "tenant-a")).rejects.toThrow("down");
		await expect(sharedSpendReport(window, "tenant-a")).resolves.toMatchObject({ tenantId: "tenant-a" });
		expect(getSpendReport).toHaveBeenCalledTimes(2);
	});
});
