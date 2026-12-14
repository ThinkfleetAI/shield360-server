/**
 * @jest-environment node
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		pricingConfigs: { findUnique: jest.fn() },
		databaseConfig: { findMany: jest.fn() },
	},
}));
jest.mock("@/lib/scheduler/lease", () => ({
	withLease: jest.fn(async (_name: string, _ttl: number, task: () => Promise<unknown>) => ({ ran: true, result: await task() })),
}));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/edition", () => ({ isCloudEdition: jest.fn(() => false) }));
jest.mock("@/lib/platform/providers/import-catalog", () => ({
	importCatalog: jest.fn(),
	providerRow: jest.fn((id: string) => ({ provider_id: id })),
}));
jest.mock("@/lib/platform/providers/gateway", () => ({
	gatewayConnection: jest.fn(async () => null),
	fetchGatewayModels: jest.fn(),
	mapGatewayModels: jest.fn(() => []),
}));
jest.mock("@/lib/platform/chat/litellm", () => ({ LITELLM_PROVIDER_ID: "litellm" }));

import prisma from "@/lib/prisma";
import { recordAuditEvent } from "@/lib/audit/route";
import { isCloudEdition } from "@/lib/edition";
import { importCatalog } from "@/lib/platform/providers/import-catalog";
import { fetchGatewayModels, gatewayConnection } from "@/lib/platform/providers/gateway";
import {
	MIN_LIST_ENTRIES,
	catalogRefreshDisabled,
	catalogRefreshEnabled,
	fetchPriceList,
	refreshAllTenants,
	refreshTenantCatalog,
	validatePriceList,
} from "@/lib/platform/providers/refresh";

// A list big enough to pass the shrink check, with one real-looking entry.
function bigList(extra: Record<string, unknown> = {}) {
	const list: Record<string, unknown> = {
		"claude-opus-4-6": { litellm_provider: "anthropic", mode: "chat", input_cost_per_token: 0.000005, output_cost_per_token: 0.000025 },
		...extra,
	};
	for (let i = 0; i < MIN_LIST_ENTRIES; i += 1) {
		list[`filler-${i}`] = { litellm_provider: "openai", mode: "chat", input_cost_per_token: 0.000001, output_cost_per_token: 0.000002 };
	}
	return list;
}

const okImport = { imported: 1, skipped: 0, updated: 2, protected: 3, held: [], providersImported: 0, providersSkipped: 0 };

beforeEach(() => {
	jest.clearAllMocks();
	(isCloudEdition as jest.Mock).mockReturnValue(false);
	(importCatalog as jest.Mock).mockResolvedValue(okImport);
	(gatewayConnection as jest.Mock).mockResolvedValue(null);
});

describe("validatePriceList", () => {
	it("refuses anything that is not a big enough object of models", () => {
		expect(validatePriceList(null)).toMatch(/JSON object/);
		expect(validatePriceList([])).toMatch(/JSON object/);
		expect(validatePriceList({ a: {}, sample_spec: {} })).toMatch(/at least/);
		expect(validatePriceList(bigList())).toBeNull();
	});
});

describe("fetchPriceList", () => {
	it("downloads and validates the list from the configured URL", async () => {
		const fetchImpl = jest.fn(async () => ({ ok: true, json: async () => bigList() })) as unknown as typeof fetch;
		const result = await fetchPriceList("http://mirror.test/prices.json", fetchImpl);
		expect("data" in result).toBe(true);
		expect((fetchImpl as jest.Mock).mock.calls[0][0]).toBe("http://mirror.test/prices.json");
	});

	it("reports a shrunken list rather than using it", async () => {
		const fetchImpl = jest.fn(async () => ({ ok: true, json: async () => ({ only: {} }) })) as unknown as typeof fetch;
		const result = await fetchPriceList("http://mirror.test/prices.json", fetchImpl);
		expect("error" in result && result.error).toMatch(/at least/);
	});

	it("reports a bad status", async () => {
		const fetchImpl = jest.fn(async () => ({ ok: false, status: 503 })) as unknown as typeof fetch;
		const result = await fetchPriceList("http://mirror.test/prices.json", fetchImpl);
		expect("error" in result && result.error).toBe("The price list answered HTTP 503.");
	});
});

describe("refreshTenantCatalog", () => {
	it("imports the list with refresh on and records what it did", async () => {
		const outcome = await refreshTenantCatalog("db-1", { list: bigList() as any });
		expect(outcome.list).toEqual(okImport);
		expect(outcome.gateway).toBeNull();
		expect(outcome.errors).toEqual([]);
		expect(importCatalog).toHaveBeenCalledWith(
			"db-1",
			expect.objectContaining({ models: expect.any(Array) }),
			{ refresh: true }
		);
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "pricing.catalog.refresh",
				metadata: expect.objectContaining({ tenantId: "db-1", outcome: "success", imported: 1, updated: 2, protected: 3 }),
			})
		);
	});

	it("refreshes the gateway's aliases too when the tenant has a gateway", async () => {
		(gatewayConnection as jest.Mock).mockResolvedValue({ baseURL: "http://g/v1", apiKey: "k", managed: true });
		(fetchGatewayModels as jest.Mock).mockResolvedValue({ data: [] });
		const outcome = await refreshTenantCatalog("db-1", { list: bigList() as any });
		expect(outcome.gateway).toEqual(okImport);
		expect(importCatalog).toHaveBeenCalledTimes(2);
	});

	it("keeps a gateway failure separate from the list import", async () => {
		(gatewayConnection as jest.Mock).mockResolvedValue({ baseURL: "http://g/v1", apiKey: "k", managed: true });
		(fetchGatewayModels as jest.Mock).mockResolvedValue({ error: "The gateway answered HTTP 500." });
		const outcome = await refreshTenantCatalog("db-1", { list: bigList() as any });
		expect(outcome.list).toEqual(okImport);
		expect(outcome.gateway).toBeNull();
		expect(outcome.errors).toEqual(["The gateway answered HTTP 500."]);
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ outcome: "error" }) }));
	});
});

describe("catalogRefreshEnabled", () => {
	it("follows the tenant's choice when they made one", async () => {
		(prisma.pricingConfigs.findUnique as jest.Mock).mockResolvedValue({ catalogRefresh: true });
		await expect(catalogRefreshEnabled("db-1")).resolves.toBe(true);
		(prisma.pricingConfigs.findUnique as jest.Mock).mockResolvedValue({ catalogRefresh: false });
		await expect(catalogRefreshEnabled("db-1")).resolves.toBe(false);
	});

	it("otherwise follows the edition: on in the cloud, off installed", async () => {
		(prisma.pricingConfigs.findUnique as jest.Mock).mockResolvedValue(null);
		await expect(catalogRefreshEnabled("db-1")).resolves.toBe(false);
		(isCloudEdition as jest.Mock).mockReturnValue(true);
		(prisma.pricingConfigs.findUnique as jest.Mock).mockResolvedValue({ catalogRefresh: null });
		await expect(catalogRefreshEnabled("db-1")).resolves.toBe(true);
	});
});

describe("refreshAllTenants", () => {
	const realFetch = global.fetch;
	afterEach(() => {
		global.fetch = realFetch;
	});

	it("downloads once, skips tenants that opted out, and carries on past a failure", async () => {
		global.fetch = jest.fn(async () => ({ ok: true, json: async () => bigList() })) as unknown as typeof fetch;
		(prisma.databaseConfig.findMany as jest.Mock).mockResolvedValue([{ id: "on" }, { id: "off" }, { id: "broken" }]);
		(prisma.pricingConfigs.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { databaseConfigId: string } }) => ({
			catalogRefresh: where.databaseConfigId !== "off",
		}));
		(importCatalog as jest.Mock).mockImplementation(async (id: string) => {
			if (id === "broken") throw new Error("clickhouse away");
			return okImport;
		});

		const summary = await refreshAllTenants();

		expect(summary.ran).toBe(true);
		expect(summary.tenants).toBe(3);
		expect((global.fetch as jest.Mock).mock.calls).toHaveLength(1);
		expect(summary.refreshed.map((t) => t.databaseConfigId)).toEqual(["on", "broken"]);
		expect(summary.refreshed[1].errors[0]).toMatch(/clickhouse away/);
	});

	it("does nothing when the list cannot be trusted", async () => {
		global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ tiny: {} }) })) as unknown as typeof fetch;
		(prisma.databaseConfig.findMany as jest.Mock).mockResolvedValue([{ id: "on" }]);
		(prisma.pricingConfigs.findUnique as jest.Mock).mockResolvedValue({ catalogRefresh: true });
		const summary = await refreshAllTenants();
		expect(summary.ran).toBe(true);
		expect(summary.error).toMatch(/at least/);
		expect(importCatalog).not.toHaveBeenCalled();
	});

	// SHIELD: an installed deployment where nobody opted in makes no outbound call.
	it("downloads nothing when no tenant opted in", async () => {
		global.fetch = jest.fn() as unknown as typeof fetch;
		(prisma.databaseConfig.findMany as jest.Mock).mockResolvedValue([{ id: "a" }, { id: "b" }]);
		// No stored choice: the installed edition's default, which is off.
		(prisma.pricingConfigs.findUnique as jest.Mock).mockResolvedValue(null);
		const summary = await refreshAllTenants();
		expect(summary.ran).toBe(true);
		expect(summary.tenants).toBe(2);
		expect(summary.refreshed).toEqual([]);
		expect(global.fetch).not.toHaveBeenCalled();
	});

	describe("SHIELD360_PRICE_CATALOG_REFRESH", () => {
		afterEach(() => {
			delete process.env.SHIELD360_PRICE_CATALOG_REFRESH;
		});

		it("off skips the run entirely, even for tenants that opted in", async () => {
			process.env.SHIELD360_PRICE_CATALOG_REFRESH = "off";
			global.fetch = jest.fn() as unknown as typeof fetch;
			(prisma.databaseConfig.findMany as jest.Mock).mockResolvedValue([{ id: "on" }]);
			(prisma.pricingConfigs.findUnique as jest.Mock).mockResolvedValue({ catalogRefresh: true });
			const summary = await refreshAllTenants();
			expect(summary).toEqual({ ran: false, disabled: true, tenants: 0, refreshed: [] });
			expect(global.fetch).not.toHaveBeenCalled();
			expect(prisma.databaseConfig.findMany).not.toHaveBeenCalled();
		});

		it("reads the usual spellings of off, and leaves the default alone", () => {
			for (const value of ["off", "false", "0", "no", "disabled", " OFF "]) {
				expect(catalogRefreshDisabled({ SHIELD360_PRICE_CATALOG_REFRESH: value })).toBe(true);
			}
			for (const value of [undefined, "", "on", "true"]) {
				expect(catalogRefreshDisabled({ SHIELD360_PRICE_CATALOG_REFRESH: value })).toBe(false);
			}
		});
	});
});
