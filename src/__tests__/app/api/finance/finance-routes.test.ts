/**
 * @jest-environment node
 *
 * SHIELD: the Finance routes — the ledger and the CFO pack are read for the
 * caller's own database config only, a malformed window or format is a 400,
 * and every pack downloaded is recorded as data access.
 */
const mockLedger = jest.fn();
const mockAudit = jest.fn(async () => undefined);
const mockTenant = jest.fn();
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_key: string, handler: unknown) => handler }));
jest.mock("@/lib/platform/finance/ledger", () => ({ financeLedger: (...args: unknown[]) => mockLedger(...args) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: (...args: unknown[]) => mockAudit(...(args as [])) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: (...args: unknown[]) => mockTenant(...args) }));
jest.mock("@/lib/platform/collector/read-context", () => ({
	collectorRequestContext: jest.fn(async (request: Request) => ({ body: await request.json().catch(() => ({})), tenantId: "tenant-a" })),
	collectorReadError: jest.fn(() => Response.json({ err: "failed" }, { status: 500 })),
}));
jest.mock("@/lib/platform/governance/evidence-package/report-pdf", () => ({
	ReportPdfTooLargeError: class extends Error {},
	renderReportPdf: jest.fn(async () => new Uint8Array([37, 80, 68, 70])),
}));
jest.mock("@/lib/platform/governance/evidence-package/report", () => ({ renderReportHtml: jest.fn(() => "<html></html>") }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findUnique: jest.fn(async () => ({ environment: "production", project: { name: "Acme" } })) } } }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));

// The jest setup's Response keeps no headers; the export's headers are part of what is tested.
class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
	async text() {
		return typeof this.body === "string" ? this.body : JSON.stringify(this.body);
	}
}
(globalThis as any).Response = FullResponse;

import { POST as ledgerRoute } from "@/app/api/finance/ledger/route";
import { GET as exportRoute } from "@/app/api/finance/export/route";

const LEDGER = {
	window: { start: "2026-09-01T00:00:00.000Z", end: "2026-10-01T00:00:00.000Z", zone: "UTC" },
	currency: "USD",
	otherCurrencies: [],
	total: 100,
	previousTotal: null,
	estimated: 0,
	billedShare: 1,
	parts: [{ key: "seats", amount: 100, basis: "contract", lines: [{ label: "=HYPERLINK(\"x\")", amount: 100, detail: "1 seat", source: "file" }], href: "/costs" }],
	excluded: [],
	planValue: { covered: 0, untracked: 0, seatCost: 100 },
	waste: { unassignedSeatCost: 0, idleSeats: 0, idleSeatMonthlyCost: 0 },
	byVendor: [{ key: "anthropic", label: "anthropic", amount: 100, estimated: 0 }],
	byDepartment: [],
	byPerson: [],
	unattributed: 100,
	freshness: { lastBillDay: null, unpricedResponses: 0, unpricedModels: [] },
	checks: { partsSumToTotal: true, vendorsSumToTotal: true, peopleSumToTotal: true, seatsMatchReport: true },
};

beforeEach(() => {
	jest.clearAllMocks();
	mockLedger.mockResolvedValue(LEDGER);
	mockTenant.mockResolvedValue([null, "tenant-a"]);
});

const post = (body: unknown) => new Request("http://localhost/api/finance/ledger", { method: "POST", body: JSON.stringify(body) });

describe("POST /api/finance/ledger", () => {
	it("reads the caller's own tenant, whatever the body names", async () => {
		const res = await (ledgerRoute as (r: Request) => Promise<Response>)(post({ tenantId: "tenant-b", databaseConfigId: "tenant-b", timeLimit: { start: LEDGER.window.start, end: LEDGER.window.end }, timezone: "Europe/London" }));
		expect(res.status).toBe(200);
		expect(mockLedger).toHaveBeenCalledWith("tenant-a", expect.any(Object), "Europe/London");
	});

	it("refuses a window that ends before it starts", async () => {
		const res = await (ledgerRoute as (r: Request) => Promise<Response>)(post({ timeLimit: { start: LEDGER.window.end, end: LEDGER.window.start } }));
		expect(res.status).toBe(400);
		expect(mockLedger).not.toHaveBeenCalled();
	});
});

const get = (query: string) => (exportRoute as (r: Request) => Promise<Response>)(new Request(`http://localhost/api/finance/export?${query}`));
const period = `start=${LEDGER.window.start}&end=${LEDGER.window.end}`;

describe("GET /api/finance/export", () => {
	it("refuses a format it does not make", async () => {
		expect((await get(`format=xlsx&${period}`)).status).toBe(400);
		expect(mockLedger).not.toHaveBeenCalled();
	});

	it("refuses a missing or reversed period", async () => {
		expect((await get("format=csv")).status).toBe(400);
		expect((await get(`format=csv&start=${LEDGER.window.end}&end=${LEDGER.window.start}`)).status).toBe(400);
	});

	it("refuses without a tenant", async () => {
		mockTenant.mockResolvedValue(["Unauthorized", null]);
		expect((await get(`format=csv&${period}`)).status).toBe(401);
		expect(mockLedger).not.toHaveBeenCalled();
	});

	it("falls back to UTC for a zone it does not know", async () => {
		await get(`format=csv&${period}&tz=Not/AZone'`);
		expect(mockLedger).toHaveBeenCalledWith("tenant-a", expect.any(Object), "UTC");
	});

	it("writes a CSV that a spreadsheet cannot run, and records the download", async () => {
		const res = await get(`format=csv&${period}`);
		expect(res.headers.get("Content-Type")).toContain("text/csv");
		const csv = await res.text();
		expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "finance.export", category: "access", metadata: expect.objectContaining({ tenantId: "tenant-a", format: "csv" }) }));
	});

	it("draws the pack as a PDF", async () => {
		const res = await get(`format=pdf&${period}`);
		expect(res.headers.get("Content-Type")).toBe("application/pdf");
		expect(res.headers.get("Content-Disposition")).toContain("shield360-cfo-pack_2026-09-01_2026-10-01.pdf");
	});
});
