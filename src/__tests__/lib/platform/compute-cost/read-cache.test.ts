// readComputeCosts is shared for COMPUTE_COST_CACHE_MS per tenant and rounded window.
jest.mock("@/lib/infrastructure/read", () => ({ read: jest.fn(async () => []), num: (v: unknown) => Number(v) || 0 }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(async () => ({ data: [], err: null })) }));
jest.mock("@/lib/platform/collector/tenant", () => ({ tenantPredicate: () => "1" }));
jest.mock("@/lib/platform/compute-cost/rates", () => ({ getComputeRates: jest.fn(async () => []) }));
jest.mock("@/lib/platform/end-customers/revenue", () => ({ customerNames: jest.fn(async () => new Map()) }));

import { read } from "@/lib/infrastructure/read";
import { MemoryJsonCache, setSharedJsonCache } from "@/lib/cache/shared-json-cache";
import { COMPUTE_COST_CACHE_MS, readComputeCosts } from "@/lib/platform/compute-cost/read";

const readMock = read as jest.Mock;
const step = COMPUTE_COST_CACHE_MS;
const base = Math.floor(Date.UTC(2026, 10, 24, 12) / step) * step;
const win = (endOffsetMs: number) => ({ start: new Date(base - 30 * 86_400_000), end: new Date(base + endOffsetMs) });

describe("readComputeCosts cache", () => {
	beforeEach(() => {
		setSharedJsonCache(new MemoryJsonCache());
		readMock.mockClear();
	});
	afterAll(() => setSharedJsonCache(undefined));

	it("builds the report once for loads within the same step", async () => {
		await readComputeCosts("cfg_a", win(1_000));
		const reads = readMock.mock.calls.length;
		expect(reads).toBeGreaterThan(0);
		await readComputeCosts("cfg_a", win(step - 1_000));
		expect(readMock.mock.calls.length).toBe(reads);
	});

	it("never shares a report between tenants", async () => {
		await readComputeCosts("cfg_a", win(1_000));
		const reads = readMock.mock.calls.length;
		await readComputeCosts("cfg_b", win(1_000));
		expect(readMock.mock.calls.length).toBe(reads * 2);
		expect(readMock.mock.calls.slice(reads).every(([tenant]) => tenant === "cfg_b")).toBe(true);
	});

	it("builds a new report in the next step", async () => {
		await readComputeCosts("cfg_a", win(1_000));
		const reads = readMock.mock.calls.length;
		await readComputeCosts("cfg_a", win(step + 1_000));
		expect(readMock.mock.calls.length).toBe(reads * 2);
	});
});
