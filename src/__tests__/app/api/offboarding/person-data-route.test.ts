/**
 * @jest-environment node
 */
jest.mock("server-only", () => ({}));

const mockAdmin = jest.fn();
jest.mock("@/lib/offboarding/person-access", () => ({
	PERSON_DATA_PERMISSION: "collector.policy",
	personDataAdmin: (...a: unknown[]) => mockAdmin(...a),
}));
const mockErase = jest.fn();
jest.mock("@/lib/offboarding/person", () => ({
	...jest.requireActual("@/lib/offboarding/person"),
	erasePerson: (...a: unknown[]) => mockErase(...a),
}));
const mockRequestExport = jest.fn();
const mockList = jest.fn();
jest.mock("@/lib/offboarding/export", () => ({
	requestExport: (...a: unknown[]) => mockRequestExport(...a),
	listExports: (...a: unknown[]) => mockList(...a),
	runExport: jest.fn().mockResolvedValue("done"),
}));
const mockAudit = jest.fn();
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: (...a: unknown[]) => mockAudit(...a) }));

import { GET, POST } from "@/app/api/visibility/person-data/route";

const post = (body: string) => new Request("http://x/api/visibility/person-data", { method: "POST", body });
const ADMIN = { organisationId: "org1", userId: "admin1" };

beforeEach(() => jest.clearAllMocks());

describe("person data routes", () => {
	it("refuses anyone without the permission to change what is collected", async () => {
		mockAdmin.mockResolvedValue(null);
		expect((await GET(new Request("http://x/api/visibility/person-data?user=ana"))).status).toBe(403);
		expect((await POST(post(JSON.stringify({ action: "erase", userName: "ana", confirm: "ana" })))).status).toBe(403);
		expect(mockErase).not.toHaveBeenCalled();
	});

	it("answers 400 to malformed JSON and to a missing name", async () => {
		mockAdmin.mockResolvedValue(ADMIN);
		expect((await POST(post("{"))).status).toBe(400);
		expect((await POST(post(JSON.stringify({ action: "erase" })))).status).toBe(400);
		expect((await POST(post(JSON.stringify({ action: "nonsense", userName: "ana" })))).status).toBe(400);
	});

	it("needs the person's name typed to erase", async () => {
		mockAdmin.mockResolvedValue(ADMIN);
		expect((await POST(post(JSON.stringify({ action: "erase", userName: "ana", confirm: "bob" })))).status).toBe(400);
		expect(mockErase).not.toHaveBeenCalled();
	});

	it("refuses to erase while a legal hold names the person, and records the refusal", async () => {
		mockAdmin.mockResolvedValue(ADMIN);
		mockErase.mockResolvedValue({ status: "held", holds: [{ id: "h1", name: "Matter", reference: "CASE-1" }] });
		const response = await POST(post(JSON.stringify({ action: "erase", userName: "ana", confirm: "ana" })));
		expect(response.status).toBe(409);
		expect((await response.json()).err).toContain("CASE-1");
		expect(mockAudit).toHaveBeenCalledWith(
			expect.objectContaining({ action: "person-data.erase", targetId: "ana", metadata: expect.objectContaining({ outcome: "denied" }) })
		);
	});

	it("erases within the caller's own organization and records who, whom and how many", async () => {
		mockAdmin.mockResolvedValue(ADMIN);
		mockErase.mockResolvedValue({
			status: "erased",
			identity: { names: ["ana"], emails: ["ana@acme.test"] },
			deleted: { "db.shield360_collector_usage": 4, "db.otel_traces": 0 },
			skipped: {},
			failed: {},
		});
		const response = await POST(post(JSON.stringify({ action: "erase", userName: " ana ", confirm: "ana", organisationId: "org2" })));
		expect(response.status).toBe(200);
		expect(mockErase).toHaveBeenCalledWith("org1", "ana", { stopCollecting: false, userId: "admin1" });
		expect(mockAudit).toHaveBeenCalledWith({
			action: "person-data.erase",
			targetType: "person",
			targetId: "ana",
			metadata: expect.objectContaining({ outcome: "success", rows: 4, tables: { "db.shield360_collector_usage": 4 } }),
		});
	});

	it("answers 400 to a stopCollecting that is not a boolean, and erases nothing", async () => {
		mockAdmin.mockResolvedValue(ADMIN);
		const response = await POST(post(JSON.stringify({ action: "erase", userName: "ana", confirm: "ana", stopCollecting: "yes" })));
		expect(response.status).toBe(400);
		expect(mockErase).not.toHaveBeenCalled();
	});

	it("records which path the person's collection override took", async () => {
		mockAdmin.mockResolvedValue(ADMIN);
		const erased = (action: "deleted" | "neutralised") => ({
			status: "erased",
			identity: { names: ["ana"], emails: [] },
			deleted: {},
			skipped: {},
			failed: {},
			records: { collectionOverride: action === "deleted" ? { action, rows: 1 } : { action, rows: 1, configs: 2 }, subscriptionSeats: 1, collectorDevices: 0 },
		});

		mockErase.mockResolvedValueOnce(erased("deleted"));
		await POST(post(JSON.stringify({ action: "erase", userName: "ana", confirm: "ana" })));
		expect(mockAudit).toHaveBeenLastCalledWith(
			expect.objectContaining({ metadata: expect.objectContaining({ stopCollecting: false, collectionOverride: "deleted", subscriptionSeats: 1 }) })
		);

		mockErase.mockResolvedValueOnce(erased("neutralised"));
		await POST(post(JSON.stringify({ action: "erase", userName: "ana", confirm: "ana", stopCollecting: true })));
		expect(mockErase).toHaveBeenLastCalledWith("org1", "ana", { stopCollecting: true, userId: "admin1" });
		expect(mockAudit).toHaveBeenLastCalledWith(
			expect.objectContaining({ metadata: expect.objectContaining({ stopCollecting: true, collectionOverride: "neutralised" }) })
		);
	});

	it("starts a person export in the caller's organization and records it", async () => {
		mockAdmin.mockResolvedValue(ADMIN);
		mockRequestExport.mockResolvedValue({ created: true, export: { id: "cexp1234567890" } });
		const response = await POST(post(JSON.stringify({ action: "export", userName: "ana" })));
		expect(response.status).toBe(202);
		expect(mockRequestExport).toHaveBeenCalledWith({ organisationId: "org1", userId: "admin1", kind: "person", subject: "ana" });
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "person-data.export.request", targetId: "ana" }));
	});
});
