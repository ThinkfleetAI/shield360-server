/**
 * @jest-environment node
 *
 * SHIELD: dataset registry API. Reading needs the data protection view
 * permission; registering, changing, approving, retiring and deleting need
 * the permission to manage the data dictionary; exporting needs the data
 * protection export permission and is audited. The environment is the
 * caller's own, never a parameter or body field. Malformed JSON and unknown
 * steps are refused with 400; audit events carry ids, statuses and field
 * names, never free text.
 */
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
	organisationOfConfig: jest.fn(async () => "org_a"),
}));
jest.mock("@/lib/platform/vault/external/request", () => ({ storeRequestTenant: jest.fn(async () => [null, "cfg_a"]) }));
jest.mock("@/lib/platform/datasets/store", () => {
	return {
		DatasetError: jest.requireActual("@/lib/platform/datasets/errors").DatasetError,
		listDatasets: jest.fn(),
		getDataset: jest.fn(),
		createDataset: jest.fn(),
		updateDataset: jest.fn(),
		stepDataset: jest.fn(),
		deleteDataset: jest.fn(),
		namesOf: jest.fn(async () => ({})),
		possibleOwners: jest.fn(async () => [{ id: "user_owner", name: "Owner" }]),
	};
});
jest.mock("@/lib/platform/datasets/discovery", () => ({ readSuggestions: jest.fn(async () => ({ suggestions: [], unavailable: [] })) }));
jest.mock("@/lib/platform/datasets/route", () => {
	const { DatasetError } = jest.requireActual("@/lib/platform/datasets/errors");
	return {
		// The same mapping as the module's, without its server reads.
		datasetError: (error: any) => {
			if (error instanceof DatasetError) return Response.json({ err: error.message, ...(error.missing.length ? { missing: error.missing } : {}) }, { status: error.status });
			throw error;
		},
		datasetOptions: jest.fn(async () => ({ systems: [], tables: [] })),
	};
});
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), connectorDataCollector: jest.fn(), connectorReadDataCollector: jest.fn() }));

import * as List from "@/app/api/data-gateway/datasets/route";
import * as One from "@/app/api/data-gateway/datasets/[id]/route";
import * as Export from "@/app/api/data-gateway/datasets/export/route";
import * as Suggestions from "@/app/api/data-gateway/datasets/suggestions/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { storeRequestTenant } from "@/lib/platform/vault/external/request";
import { DatasetError, createDataset, deleteDataset, getDataset, listDatasets, stepDataset, updateDataset } from "@/lib/platform/datasets/store";
import { readSuggestions } from "@/lib/platform/datasets/discovery";
import { FREE_TEXT_MARKERS, sampleDataset } from "../../../../test-support/datasets";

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

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const any = (route: unknown) => route as any;
const send = (method: string, path: string, body?: string) =>
	new Request(`http://localhost${path}`, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body }) });
const params = (id: string) => ({ params: { id } });

function as(permissions: string[] | null) {
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_b", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null
	);
}

const VIEW = ["compliance.dataprotection.view"];
const MANAGE = ["compliance.dataprotection.view", "data_gateway.manage"];
const auditEvents = () => mocked(writeAuditEvent).mock.calls.map((c) => c[0] as { action: string; metadata: Record<string, unknown> });

beforeEach(() => {
	jest.clearAllMocks();
	mocked(storeRequestTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(listDatasets).mockResolvedValue([sampleDataset(), sampleDataset({ id: "ds_2", name: "Eval set", status: "proposed", purpose: "evaluation" })]);
	mocked(getDataset).mockImplementation(async (tenant: string, id: string) => (tenant === "cfg_a" && id === "ds_1" ? { dataset: sampleDataset(), events: [] } : null));
	mocked(createDataset).mockResolvedValue(sampleDataset({ id: "ds_new", status: "proposed" }));
	mocked(updateDataset).mockResolvedValue({ dataset: sampleDataset({ status: "proposed" }), changed: ["license", "legalNotes"], reproposed: true });
	mocked(stepDataset).mockResolvedValue({ dataset: sampleDataset(), from: "proposed", to: "approved" });
	mocked(deleteDataset).mockResolvedValue(sampleDataset({ status: "proposed" }));
});

describe("permissions", () => {
	it("refuse everything to a role without the keys, reading nothing", async () => {
		as(["metrics.read", "data_gateway.read"]);
		expect((await any(List).GET(send("GET", "/api/data-gateway/datasets"))).status).toBe(403);
		expect((await any(List).POST(send("POST", "/api/data-gateway/datasets", '{"name":"x"}'))).status).toBe(403);
		expect((await any(One).GET(send("GET", "/api/data-gateway/datasets/ds_1"), params("ds_1"))).status).toBe(403);
		expect((await any(Export).GET(send("GET", "/api/data-gateway/datasets/export"))).status).toBe(403);
		expect((await any(Suggestions).GET(send("GET", "/api/data-gateway/datasets/suggestions"))).status).toBe(403);
		expect(listDatasets).not.toHaveBeenCalled();
		expect(readSuggestions).not.toHaveBeenCalled();
	});

	it("refuse a signed-out caller", async () => {
		as(null);
		expect((await any(List).GET(send("GET", "/api/data-gateway/datasets"))).status).toBe(401);
	});

	it("let the data protection view read and see suggestions, but not change, step, delete or export", async () => {
		as(VIEW);
		const list = await any(List).GET(send("GET", "/api/data-gateway/datasets?options=1"));
		expect(list.status).toBe(200);
		const body = (await list.json()).data;
		expect(body).toMatchObject({ canManage: false, canExport: false, options: null });
		expect(body.summary.total).toBe(2);
		expect((await any(One).GET(send("GET", "/api/data-gateway/datasets/ds_1"), params("ds_1"))).status).toBe(200);
		expect((await any(Suggestions).GET(send("GET", "/api/data-gateway/datasets/suggestions"))).status).toBe(200);
		expect((await any(List).POST(send("POST", "/api/data-gateway/datasets", '{"name":"x"}'))).status).toBe(403);
		expect((await any(One).PATCH(send("PATCH", "/api/data-gateway/datasets/ds_1", '{"license":"MIT"}'), params("ds_1"))).status).toBe(403);
		expect((await any(One).POST(send("POST", "/api/data-gateway/datasets/ds_1", '{"action":"approve"}'), params("ds_1"))).status).toBe(403);
		expect((await any(One).DELETE(send("DELETE", "/api/data-gateway/datasets/ds_1"), params("ds_1"))).status).toBe(403);
		expect((await any(Export).GET(send("GET", "/api/data-gateway/datasets/export"))).status).toBe(403);
		expect(createDataset).not.toHaveBeenCalled();
		expect(stepDataset).not.toHaveBeenCalled();
	});

	it("let the manager register, change and step, in the caller's environment only", async () => {
		as(MANAGE);
		const list = await any(List).GET(send("GET", "/api/data-gateway/datasets?options=1"));
		expect((await list.json()).data.options).toMatchObject({ members: [{ id: "user_owner", name: "Owner" }] });
		expect((await any(List).POST(send("POST", "/api/data-gateway/datasets", '{"name":"x","databaseConfigId":"cfg_b"}'))).status).toBe(201);
		expect(mocked(createDataset).mock.calls[0][0]).toBe("cfg_a");
		expect(mocked(createDataset).mock.calls[0][1]).toBe("user_b");
		expect((await any(One).PATCH(send("PATCH", "/api/data-gateway/datasets/ds_1", '{"license":"MIT"}'), params("ds_1"))).status).toBe(200);
		expect((await any(One).POST(send("POST", "/api/data-gateway/datasets/ds_1", '{"action":"approve"}'), params("ds_1"))).status).toBe(200);
		expect(mocked(stepDataset).mock.calls[0].slice(0, 4)).toEqual(["cfg_a", "ds_1", "user_b", "approve"]);
	});
});

describe("input", () => {
	beforeEach(() => as(MANAGE));

	it("refuses malformed JSON with 400 before anything is read", async () => {
		expect((await any(List).POST(send("POST", "/api/data-gateway/datasets", "{nope"))).status).toBe(400);
		expect((await any(One).PATCH(send("PATCH", "/api/data-gateway/datasets/ds_1", "{nope"), params("ds_1"))).status).toBe(400);
		expect((await any(One).POST(send("POST", "/api/data-gateway/datasets/ds_1", "{nope"), params("ds_1"))).status).toBe(400);
		expect(createDataset).not.toHaveBeenCalled();
		expect(updateDataset).not.toHaveBeenCalled();
	});

	it("refuses an unknown step with 400", async () => {
		expect((await any(One).POST(send("POST", "/api/data-gateway/datasets/ds_1", '{"action":"publish"}'), params("ds_1"))).status).toBe(400);
		expect(stepDataset).not.toHaveBeenCalled();
	});

	it("passes the store's refusals through with their status, auditing nothing", async () => {
		mocked(createDataset).mockRejectedValueOnce(new DatasetError("bad name"));
		expect((await any(List).POST(send("POST", "/api/data-gateway/datasets", '{"name":""}'))).status).toBe(400);
		mocked(stepDataset).mockRejectedValueOnce(new DatasetError("self", 403));
		expect((await any(One).POST(send("POST", "/api/data-gateway/datasets/ds_1", '{"action":"approve"}'), params("ds_1"))).status).toBe(403);
		mocked(stepDataset).mockRejectedValueOnce(new DatasetError("incomplete", 409, ["license"]));
		const incomplete = await any(One).POST(send("POST", "/api/data-gateway/datasets/ds_1", '{"action":"approve"}'), params("ds_1"));
		expect(incomplete.status).toBe(409);
		expect((await incomplete.json()).missing).toEqual(["license"]);
		expect(auditEvents().filter((e) => e.action.startsWith("dataset."))).toEqual([]);
	});

	it("answers 404 for a dataset of another environment", async () => {
		mocked(storeRequestTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await any(One).GET(send("GET", "/api/data-gateway/datasets/ds_1"), params("ds_1"))).status).toBe(404);
	});

	it("refuses a malformed suggestions window with 400", async () => {
		expect((await any(Suggestions).GET(send("GET", "/api/data-gateway/datasets/suggestions?period=500d"))).status).toBe(400);
	});
});

describe("audit", () => {
	beforeEach(() => as([...MANAGE, "compliance.dataprotection.export"]));

	it("records registering, changing, stepping and deleting with ids, statuses and field names only", async () => {
		await any(List).POST(send("POST", "/api/data-gateway/datasets", '{"name":"x"}'));
		await any(One).PATCH(send("PATCH", "/api/data-gateway/datasets/ds_1", '{"license":"MIT"}'), params("ds_1"));
		await any(One).POST(send("POST", "/api/data-gateway/datasets/ds_1", '{"action":"approve"}'), params("ds_1"));
		await any(One).DELETE(send("DELETE", "/api/data-gateway/datasets/ds_1"), params("ds_1"));
		const events = auditEvents();
		expect(events.map((e) => e.action)).toEqual(["dataset.create", "dataset.update", "dataset.approve", "dataset.delete"]);
		expect(events[1].metadata).toMatchObject({ tenantId: "cfg_a", datasetId: "ds_1", changed: "license,legalNotes", reproposed: true });
		expect(events[2].metadata).toMatchObject({ from: "proposed", to: "approved" });
		const text = JSON.stringify(events);
		for (const marker of FREE_TEXT_MARKERS) expect(text).not.toContain(marker);
		expect(text).not.toContain("Support tickets 2025");
	});

	it("exports CSV and JSON of the caller's environment, audited with the format, filters and count", async () => {
		const csv = await any(Export).GET(send("GET", "/api/data-gateway/datasets/export?format=csv&status=approved"));
		expect(csv.status).toBe(200);
		expect(csv.headers.get("Content-Type")).toContain("text/csv");
		expect(csv.headers.get("Content-Disposition")).toMatch(/shield360-datasets_\d{4}-\d{2}-\d{2}\.csv/);
		const text = await csv.text();
		expect(text).toContain("Support tickets 2025");
		expect(text).not.toContain("Eval set");
		const json = JSON.parse(await (await any(Export).GET(send("GET", "/api/data-gateway/datasets/export?format=json"))).text());
		expect(json).toMatchObject({ schemaVersion: 1 });
		expect(json.datasets).toHaveLength(2);
		expect(listDatasets).toHaveBeenCalledWith("cfg_a");
		const exports = auditEvents().filter((e) => e.action === "dataset.export");
		expect(exports.map((e) => e.metadata)).toEqual([
			expect.objectContaining({ tenantId: "cfg_a", format: "csv", datasets: 1, status: "approved" }),
			expect.objectContaining({ format: "json", datasets: 2 }),
		]);
	});

	it("refuses an unknown export format with 400", async () => {
		expect((await any(Export).GET(send("GET", "/api/data-gateway/datasets/export?format=xlsx"))).status).toBe(400);
	});
});
