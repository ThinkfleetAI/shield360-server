// SHIELD: saved views — what a view may hold, and that only its owner changes it.

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { telemetrySavedView: { findMany: jest.fn(), count: jest.fn(), create: jest.fn(), findFirst: jest.fn(), update: jest.fn(), delete: jest.fn() } },
}));
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));

import { sanitizeSavedViewFilters, savedViewName } from "@/lib/platform/saved-views/filters";
import { createSavedView, deleteSavedView, listSavedViews, updateSavedView } from "@/lib/platform/saved-views/store";
import { SavedViewError } from "@/lib/platform/saved-views/scope";
import prisma from "@/lib/prisma";

const mockPrisma = prisma as unknown as { telemetrySavedView: Record<string, jest.Mock> };

const scope = { organisationId: "o1", projectId: "p1", databaseConfigId: "db1", userId: "u1" };
const filters = { selectedConfig: { search: "timeout", severities: ["error"] }, timeLimit: { type: "24H" } };
const row = (over: Record<string, unknown> = {}) => ({ id: "v1", name: "Errors", shared: false, createdByUserId: "u1", filters, updatedAt: new Date("2026-11-02T00:00:00Z"), ...over });

beforeEach(() => Object.values(mockPrisma.telemetrySavedView).forEach((f) => f.mockReset()));

describe("filters", () => {
	it("keeps the explorer's filters and drops the page's locked scope", () => {
		expect(sanitizeSavedViewFilters({ selectedConfig: { search: "x", services: ["a"], serviceNames: ["locked"], versionFilter: { hash: "h" }, totalRows: 9, logSources: [] }, timeLimit: { type: "7D" } })).toEqual({
			selectedConfig: { search: "x", services: ["a"] },
			timeLimit: { type: "7D" },
		});
	});

	it("keeps a custom range as ISO text, and refuses a backwards one", () => {
		expect(sanitizeSavedViewFilters({ timeLimit: { type: "CUSTOM", start: "2026-11-01T00:00:00Z", end: "2026-11-02T00:00:00Z" } })?.timeLimit).toEqual({ type: "CUSTOM", start: "2026-11-01T00:00:00.000Z", end: "2026-11-02T00:00:00.000Z" });
		expect(sanitizeSavedViewFilters({ timeLimit: { type: "CUSTOM", start: "2026-11-02T00:00:00Z", end: "2026-11-01T00:00:00Z" } })).toBeNull();
	});

	it.each([
		["an unknown range", { timeLimit: { type: "5Y" } }],
		["a list that is not strings", { selectedConfig: { services: [1] }, timeLimit: { type: "24H" } }],
		["too long a search", { selectedConfig: { search: "x".repeat(300) }, timeLimit: { type: "24H" } }],
		["an unknown attribute type", { selectedConfig: { customFilters: [{ attributeType: "Secrets", key: "a", value: "b" }] }, timeLimit: { type: "24H" } }],
		["a negative duration", { selectedConfig: { durationMs: { minMs: -1 } }, timeLimit: { type: "24H" } }],
		["not an object", "nope"],
	])("refuses %s", (_why, raw) => {
		expect(sanitizeSavedViewFilters(raw)).toBeNull();
	});

	it("trims names and refuses empty or long ones", () => {
		expect(savedViewName("  Checkout   errors ")).toBe("Checkout errors");
		expect(savedViewName("   ")).toBeNull();
		expect(savedViewName("x".repeat(81))).toBeNull();
	});
});

describe("store", () => {
	it("lists the caller's views and the shared ones in this environment", async () => {
		mockPrisma.telemetrySavedView.findMany.mockResolvedValue([row(), row({ id: "v2", createdByUserId: "u2", shared: true })]);
		const views = await listSavedViews(scope, "logs");
		expect(mockPrisma.telemetrySavedView.findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "db1", signal: "logs", OR: [{ createdByUserId: "u1" }, { shared: true }] });
		expect(views.map((v) => v.mine)).toEqual([true, false]);
	});

	it("saves validated filters in the caller's environment", async () => {
		mockPrisma.telemetrySavedView.count.mockResolvedValue(0);
		mockPrisma.telemetrySavedView.create.mockImplementation(async ({ data }) => row(data));
		await createSavedView(scope, "logs", { name: "Errors", filters: { ...filters, selectedConfig: { ...filters.selectedConfig, serviceNames: ["x"] } }, shared: true, databaseConfigId: "other" });
		const data = mockPrisma.telemetrySavedView.create.mock.calls[0][0].data;
		expect(data).toMatchObject({ databaseConfigId: "db1", createdByUserId: "u1", shared: true, signal: "logs" });
		expect(data.filters.selectedConfig).toEqual({ search: "timeout", severities: ["error"] });
	});

	it("refuses bad input with 400 and a full shelf with 409", async () => {
		await expect(createSavedView(scope, "logs", { name: "", filters })).rejects.toMatchObject({ status: 400 });
		mockPrisma.telemetrySavedView.count.mockResolvedValue(50);
		await expect(createSavedView(scope, "logs", { name: "x", filters })).rejects.toMatchObject({ status: 409 });
	});

	it("lets only the owner change or delete a view; others' private views are not found", async () => {
		mockPrisma.telemetrySavedView.findFirst.mockResolvedValue(row({ createdByUserId: "u2", shared: true }));
		await expect(deleteSavedView(scope, "logs", "v1")).rejects.toMatchObject({ status: 403 });
		mockPrisma.telemetrySavedView.findFirst.mockResolvedValue(row({ createdByUserId: "u2", shared: false }));
		await expect(updateSavedView(scope, "logs", "v1", { name: "y" })).rejects.toMatchObject({ status: 404 });
		expect(mockPrisma.telemetrySavedView.update).not.toHaveBeenCalled();
		expect(mockPrisma.telemetrySavedView.delete).not.toHaveBeenCalled();
		await expect(deleteSavedView(scope, "logs", "../x")).rejects.toBeInstanceOf(SavedViewError);
		mockPrisma.telemetrySavedView.findFirst.mockResolvedValue(row());
		mockPrisma.telemetrySavedView.update.mockResolvedValue(row({ shared: true }));
		expect((await updateSavedView(scope, "logs", "v1", { shared: true })).shared).toBe(true);
		expect(mockPrisma.telemetrySavedView.findFirst.mock.calls.at(-1)[0].where).toEqual({ id: "v1", databaseConfigId: "db1", signal: "logs" });
	});
});
