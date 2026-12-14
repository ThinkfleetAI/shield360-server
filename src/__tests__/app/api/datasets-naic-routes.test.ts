/**
 * @jest-environment node
 *
 * SHIELD: NAIC Exhibit D API. Reading tags, the data dictionary, a system's
 * data profile and the Exhibit D grid needs the data protection view
 * permission; changing tags and the dictionary (and importing a CSV) needs the
 * permission to manage the data dictionary; exporting the dictionary or the
 * grid needs the data protection export permission and is audited. The
 * environment is the caller's own, never a parameter or body field. Malformed
 * JSON, an unknown import mode or export format, a malformed asset key and an
 * over-long line of business are refused with 400. Audit metadata carries
 * ids, counts and element types, never free text.
 */
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), refuseWhenLicenseReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
	organisationOfConfig: jest.fn(async () => "org_a"),
}));
jest.mock("@/lib/platform/vault/external/request", () => ({ storeRequestTenant: jest.fn(async () => [null, "cfg_a"]) }));
jest.mock("@/lib/platform/datasets/naic-store", () => ({
	IMPORT_MODES: ["replace", "merge"],
	inventoryVendors: jest.fn(async () => [{ key: "vendor:acme", name: "Acme Data" }]),
	listElements: jest.fn(),
	replaceElements: jest.fn(),
	listFields: jest.fn(),
	replaceFields: jest.fn(),
	importFields: jest.fn(),
	readDataProfile: jest.fn(),
	readDataProfiles: jest.fn(),
	readExhibitD: jest.fn(),
}));
jest.mock("@/lib/platform/datasets/route", () => {
	const { DatasetError } = jest.requireActual("@/lib/platform/datasets/errors");
	return {
		datasetError: (error: any) => {
			if (error instanceof DatasetError) return Response.json({ err: error.message }, { status: error.status });
			throw error;
		},
	};
});
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), connectorDataCollector: jest.fn(), connectorReadDataCollector: jest.fn() }));

import * as Elements from "@/app/api/data-gateway/datasets/[id]/elements/route";
import * as Fields from "@/app/api/data-gateway/datasets/[id]/fields/route";
import * as FieldsExport from "@/app/api/data-gateway/datasets/[id]/fields/export/route";
import * as Exhibit from "@/app/api/data-gateway/datasets/exhibit-d/route";
import * as ExhibitExport from "@/app/api/data-gateway/datasets/exhibit-d/export/route";
import * as Profile from "@/app/api/data-gateway/datasets/profile/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { storeRequestTenant } from "@/lib/platform/vault/external/request";
import { DatasetError } from "@/lib/platform/datasets/errors";
import { buildExhibitD, emptyProfile } from "@/lib/platform/datasets/naic";
import { importFields, listElements, listFields, readDataProfile, readDataProfiles, readExhibitD, replaceElements, replaceFields } from "@/lib/platform/datasets/naic-store";
import { sampleDataset } from "../../../../test-support/datasets";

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
const MANAGE = [...VIEW, "data_gateway.manage"];
const EXPORT = [...VIEW, "compliance.dataprotection.export"];
const auditEvents = () => mocked(writeAuditEvent).mock.calls.map((c) => c[0] as { action: string; metadata?: Record<string, unknown> });
const NOW = new Date("2026-10-28T12:00:00.000Z");
const dataset = sampleDataset({ id: "ds_1", systems: [{ key: "model:pricing", name: "Pricing GLM" }] });
const TAG = {
	id: "t1",
	datasetId: "ds_1",
	element: "insurance_risk_score" as const,
	otherLabel: "",
	assetKey: "",
	uses: ["operational" as const],
	usage: "USAGE-MARK rating factor",
	outputUse: "OUTPUT-MARK tier",
	internalSource: "",
	vendorName: "VENDOR-MARK bureau",
	vendorKey: null,
	linesOfBusiness: ["Personal Auto"],
};
const FIELD = { name: "FIELD-MARK dob", description: "DESC-MARK", dataType: "date", source: "", element: null, sensitive: true };

beforeEach(() => {
	jest.clearAllMocks();
	mocked(storeRequestTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(listElements).mockImplementation(async (tenant: string, id: string) => {
		if (tenant !== "cfg_a" || id !== "ds_1") throw new DatasetError("not found", 404);
		return { dataset, elements: [TAG] };
	});
	mocked(replaceElements).mockResolvedValue({ dataset, elements: [TAG], count: 1 });
	mocked(listFields).mockImplementation(async (tenant: string, id: string) => {
		if (tenant !== "cfg_a" || id !== "ds_1") throw new DatasetError("not found", 404);
		return { dataset, fields: [FIELD] };
	});
	mocked(replaceFields).mockResolvedValue({ dataset, fields: [FIELD] });
	mocked(importFields).mockResolvedValue({ dataset, fields: [FIELD], imported: 1 });
	mocked(readDataProfile).mockImplementation(async (_t: string, key: string) => emptyProfile(key));
	mocked(readDataProfiles).mockResolvedValue({});
	mocked(readExhibitD).mockImplementation(async (_t: string, line: string | null, now = NOW) => buildExhibitD({ datasets: [dataset], tags: [TAG] }, line, now));
});

describe("permissions", () => {
	it("refuse every route to a role without the keys, reading nothing", async () => {
		as(["metrics.read", "data_gateway.read"]);
		expect((await any(Elements).GET(send("GET", "/api/data-gateway/datasets/ds_1/elements"), params("ds_1"))).status).toBe(403);
		expect((await any(Fields).GET(send("GET", "/api/data-gateway/datasets/ds_1/fields"), params("ds_1"))).status).toBe(403);
		expect((await any(Exhibit).GET(send("GET", "/api/data-gateway/datasets/exhibit-d"))).status).toBe(403);
		expect((await any(Profile).GET(send("GET", "/api/data-gateway/datasets/profile?asset=model:pricing"))).status).toBe(403);
		expect((await any(ExhibitExport).GET(send("GET", "/api/data-gateway/datasets/exhibit-d/export"))).status).toBe(403);
		expect(listElements).not.toHaveBeenCalled();
		expect(readExhibitD).not.toHaveBeenCalled();
	});

	it("refuse a signed-out caller", async () => {
		as(null);
		expect((await any(Exhibit).GET(send("GET", "/api/data-gateway/datasets/exhibit-d"))).status).toBe(401);
	});

	it("let the view permission read but not change or export", async () => {
		as(VIEW);
		const elements = await any(Elements).GET(send("GET", "/api/data-gateway/datasets/ds_1/elements"), params("ds_1"));
		expect(elements.status).toBe(200);
		expect((await elements.json()).data).toMatchObject({ canManage: false, vendors: [], systems: [{ key: "model:pricing" }] });
		expect((await any(Fields).GET(send("GET", "/api/data-gateway/datasets/ds_1/fields"), params("ds_1"))).status).toBe(200);
		expect((await any(Exhibit).GET(send("GET", "/api/data-gateway/datasets/exhibit-d"))).status).toBe(200);
		expect((await any(Profile).GET(send("GET", "/api/data-gateway/datasets/profile?asset=model:pricing"))).status).toBe(200);
		expect((await any(Elements).PUT(send("PUT", "/api/data-gateway/datasets/ds_1/elements", '{"elements":[]}'), params("ds_1"))).status).toBe(403);
		expect((await any(Fields).PUT(send("PUT", "/api/data-gateway/datasets/ds_1/fields", '{"fields":[]}'), params("ds_1"))).status).toBe(403);
		expect((await any(Fields).POST(send("POST", "/api/data-gateway/datasets/ds_1/fields", '{"csv":"name\\na"}'), params("ds_1"))).status).toBe(403);
		expect((await any(FieldsExport).GET(send("GET", "/api/data-gateway/datasets/ds_1/fields/export"), params("ds_1"))).status).toBe(403);
		expect((await any(ExhibitExport).GET(send("GET", "/api/data-gateway/datasets/exhibit-d/export"))).status).toBe(403);
		expect(replaceElements).not.toHaveBeenCalled();
		expect(replaceFields).not.toHaveBeenCalled();
		expect(importFields).not.toHaveBeenCalled();
	});

	it("let the manager change tags and the dictionary in the caller's environment only", async () => {
		as(MANAGE);
		const elements = await any(Elements).GET(send("GET", "/api/data-gateway/datasets/ds_1/elements"), params("ds_1"));
		expect((await elements.json()).data).toMatchObject({ canManage: true, vendors: [{ key: "vendor:acme" }] });
		expect((await any(Elements).PUT(send("PUT", "/api/data-gateway/datasets/ds_1/elements", '{"elements":[],"databaseConfigId":"cfg_b"}'), params("ds_1"))).status).toBe(200);
		expect(mocked(replaceElements).mock.calls[0].slice(0, 3)).toEqual(["cfg_a", "ds_1", "user_b"]);
		expect((await any(Fields).PUT(send("PUT", "/api/data-gateway/datasets/ds_1/fields", '{"fields":[]}'), params("ds_1"))).status).toBe(200);
		expect(mocked(replaceFields).mock.calls[0].slice(0, 3)).toEqual(["cfg_a", "ds_1", "user_b"]);
		expect((await any(Fields).POST(send("POST", "/api/data-gateway/datasets/ds_1/fields", '{"csv":"name\\na","mode":"merge"}'), params("ds_1"))).status).toBe(200);
		expect(mocked(importFields).mock.calls[0]).toEqual(["cfg_a", "ds_1", "user_b", "name\na", "merge"]);
	});

	it("answer 404 for a dataset of another environment", async () => {
		as(MANAGE);
		mocked(storeRequestTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await any(Elements).GET(send("GET", "/api/data-gateway/datasets/ds_1/elements"), params("ds_1"))).status).toBe(404);
		expect((await any(Fields).GET(send("GET", "/api/data-gateway/datasets/ds_1/fields"), params("ds_1"))).status).toBe(404);
	});
});

describe("input", () => {
	beforeEach(() => as([...MANAGE, "compliance.dataprotection.export"]));

	it("refuses malformed JSON with 400 before anything is written", async () => {
		expect((await any(Elements).PUT(send("PUT", "/api/data-gateway/datasets/ds_1/elements", "{nope"), params("ds_1"))).status).toBe(400);
		expect((await any(Fields).PUT(send("PUT", "/api/data-gateway/datasets/ds_1/fields", "{nope"), params("ds_1"))).status).toBe(400);
		expect((await any(Fields).POST(send("POST", "/api/data-gateway/datasets/ds_1/fields", "{nope"), params("ds_1"))).status).toBe(400);
		expect(replaceElements).not.toHaveBeenCalled();
		expect(replaceFields).not.toHaveBeenCalled();
		expect(importFields).not.toHaveBeenCalled();
	});

	it("refuses an import without CSV text or with an unknown mode", async () => {
		expect((await any(Fields).POST(send("POST", "/api/data-gateway/datasets/ds_1/fields", '{"mode":"merge"}'), params("ds_1"))).status).toBe(400);
		expect((await any(Fields).POST(send("POST", "/api/data-gateway/datasets/ds_1/fields", '{"csv":"name","mode":"append"}'), params("ds_1"))).status).toBe(400);
		expect(importFields).not.toHaveBeenCalled();
	});

	it("passes the store's refusals through with their status", async () => {
		mocked(replaceElements).mockRejectedValueOnce(new DatasetError("bad tag"));
		expect((await any(Elements).PUT(send("PUT", "/api/data-gateway/datasets/ds_1/elements", '{"elements":[{}]}'), params("ds_1"))).status).toBe(400);
		mocked(importFields).mockRejectedValueOnce(new DatasetError("retired", 409));
		expect((await any(Fields).POST(send("POST", "/api/data-gateway/datasets/ds_1/fields", '{"csv":"name"}'), params("ds_1"))).status).toBe(409);
		expect(auditEvents().filter((e) => e.action.startsWith("dataset."))).toEqual([]);
	});

	it("refuses a malformed asset key, line of business or export format with 400", async () => {
		expect((await any(Profile).GET(send("GET", "/api/data-gateway/datasets/profile?asset=nonsense"))).status).toBe(400);
		expect((await any(Exhibit).GET(send("GET", `/api/data-gateway/datasets/exhibit-d?line=${"x".repeat(81)}`))).status).toBe(400);
		expect((await any(ExhibitExport).GET(send("GET", "/api/data-gateway/datasets/exhibit-d/export?format=xlsx"))).status).toBe(400);
		expect((await any(FieldsExport).GET(send("GET", "/api/data-gateway/datasets/ds_1/fields/export?format=xml"), params("ds_1"))).status).toBe(400);
		expect(readDataProfile).not.toHaveBeenCalled();
		expect(readExhibitD).not.toHaveBeenCalled();
	});
});

describe("reads", () => {
	beforeEach(() => as(VIEW));

	it("give one system's profile, or every system's, from the caller's environment", async () => {
		const one = await any(Profile).GET(send("GET", "/api/data-gateway/datasets/profile?asset=model:pricing&tenantId=cfg_b"));
		expect((await one.json()).data).toMatchObject({ assetKey: "model:pricing", datasets: [] });
		expect(readDataProfile).toHaveBeenCalledWith("cfg_a", "model:pricing");
		await any(Profile).GET(send("GET", "/api/data-gateway/datasets/profile"));
		expect(readDataProfiles).toHaveBeenCalledWith("cfg_a");
	});

	it("give the Exhibit D grid for a line of business", async () => {
		const res = await any(Exhibit).GET(send("GET", "/api/data-gateway/datasets/exhibit-d?line=Personal%20Auto"));
		const data = (await res.json()).data;
		expect(readExhibitD).toHaveBeenCalledWith("cfg_a", "Personal Auto");
		expect(data.rows).toHaveLength(25);
		expect(data.rows[2]).toMatchObject({ used: true, vendors: [{ name: "VENDOR-MARK bureau" }] });
		expect(data.systems).toEqual([{ key: "model:pricing", name: "Pricing GLM" }]);
		expect(data.canExport).toBe(false);
	});
});

describe("audit and export", () => {
	beforeEach(() => as([...MANAGE, ...EXPORT]));

	it("records tag and dictionary changes with ids, counts and element types only", async () => {
		await any(Elements).PUT(send("PUT", "/api/data-gateway/datasets/ds_1/elements", JSON.stringify({ elements: [TAG] })), params("ds_1"));
		await any(Fields).PUT(send("PUT", "/api/data-gateway/datasets/ds_1/fields", JSON.stringify({ fields: [FIELD] })), params("ds_1"));
		await any(Fields).POST(send("POST", "/api/data-gateway/datasets/ds_1/fields", JSON.stringify({ csv: "name\nFIELD-MARK", mode: "replace" })), params("ds_1"));
		const events = auditEvents().filter((e) => e.action.startsWith("dataset."));
		expect(events.map((e) => e.action)).toEqual(["dataset.elements.update", "dataset.dictionary.update", "dataset.dictionary.import"]);
		expect(events[0].metadata).toMatchObject({ tenantId: "cfg_a", datasetId: "ds_1", elements: 1, types: "insurance_risk_score" });
		expect(events[1].metadata).toMatchObject({ fields: 1, sensitive: 1 });
		expect(events[2].metadata).toMatchObject({ mode: "replace", imported: 1 });
		const text = JSON.stringify(auditEvents());
		for (const marker of ["USAGE-MARK", "OUTPUT-MARK", "VENDOR-MARK", "FIELD-MARK", "DESC-MARK"]) expect(text).not.toContain(marker);
	});

	it("exports Exhibit D as CSV in the Supplement's columns and as JSON, audited", async () => {
		const csv = await any(ExhibitExport).GET(send("GET", "/api/data-gateway/datasets/exhibit-d/export?format=csv&line=Personal%20Auto"));
		expect(csv.status).toBe(200);
		expect(csv.headers.get("Content-Type")).toContain("text/csv");
		expect(csv.headers.get("Content-Disposition")).toMatch(/shield360-naic-exhibit-d_personal-auto_\d{4}-\d{2}-\d{2}\.csv/);
		const text: string = await csv.text();
		expect(text).toContain("(4) Third Party Data Source / Vendor Name");
		expect(text).toContain("Consumer or Other Type of Insurance/Risk Score");
		expect(text).toContain("VENDOR-MARK bureau");
		expect(text).toContain("Pricing GLM (model:pricing)");
		const lines = text.split("\r\n").filter(Boolean);
		expect(lines.filter((l) => /^\d{1,2},/.test(l))).toHaveLength(25);
		const json = JSON.parse(await (await any(ExhibitExport).GET(send("GET", "/api/data-gateway/datasets/exhibit-d/export?format=json"))).text());
		expect(json).toMatchObject({ schemaVersion: 1, lineOfBusiness: null });
		expect(json.rows).toHaveLength(25);
		const exports = auditEvents().filter((e) => e.action === "dataset.exhibit_d.export");
		expect(exports.map((e) => e.metadata)).toEqual([
			expect.objectContaining({ tenantId: "cfg_a", format: "csv", line: "Personal Auto", rows: 1, systems: 1 }),
			expect.objectContaining({ format: "json", line: "" }),
		]);
	});

	it("exports a data dictionary that an import reads back, audited with the count", async () => {
		const res = await any(FieldsExport).GET(send("GET", "/api/data-gateway/datasets/ds_1/fields/export?format=csv"), params("ds_1"));
		expect(res.status).toBe(200);
		const text: string = await res.text();
		expect(text.split("\r\n")[0]).toBe("﻿name,description,dataType,source,element,sensitive");
		expect(text).toContain("FIELD-MARK dob,DESC-MARK,date,,,yes");
		const json = JSON.parse(await (await any(FieldsExport).GET(send("GET", "/api/data-gateway/datasets/ds_1/fields/export?format=json"), params("ds_1"))).text());
		expect(json).toMatchObject({ dataset: { id: "ds_1" }, fields: [{ name: "FIELD-MARK dob" }] });
		expect(auditEvents().filter((e) => e.action === "dataset.dictionary.export").map((e) => e.metadata)).toEqual([
			expect.objectContaining({ datasetId: "ds_1", format: "csv", fields: 1 }),
			expect.objectContaining({ format: "json" }),
		]);
	});
});
