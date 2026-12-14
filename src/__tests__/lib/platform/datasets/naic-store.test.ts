/**
 * @jest-environment node
 *
 * SHIELD: NAIC Exhibit D store — tags and data dictionary fields are read and
 * written only in the caller's environment (a dataset of another environment
 * is not found); a tag names only a system the dataset feeds and a vendor the
 * AI inventory knows; a retired dataset is read-only; a CSV import validates
 * every row before writing; each write records a step with the name of what
 * changed, never values; the profile and Exhibit D reads skip retired data.
 */
const mockDb: any = {
	aiDataset: { findMany: jest.fn(async (): Promise<unknown[]> => []), findFirst: jest.fn(async (): Promise<unknown> => null) },
	aiDatasetEvent: { findMany: jest.fn(async (): Promise<unknown[]> => []), create: jest.fn(async () => ({})) },
	aiDatasetElement: { findMany: jest.fn(async (): Promise<unknown[]> => []), deleteMany: jest.fn(async () => ({ count: 0 })), createMany: jest.fn(async () => ({ count: 0 })) },
	aiDatasetField: { findMany: jest.fn(async (): Promise<unknown[]> => []), deleteMany: jest.fn(async () => ({ count: 0 })), createMany: jest.fn(async () => ({ count: 0 })) },
	$transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockDb)),
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));
jest.mock("@/lib/platform/agent-authorization/members", () => ({
	organisationOfTenant: jest.fn(async () => "org_a"),
	activeOwnerIds: jest.fn(async (_org: string, ids: string[]) => new Set(ids.filter(Boolean))),
}));
jest.mock("@/lib/platform/data-gateway/store", () => ({ listDictionary: jest.fn(async () => []) }));
jest.mock("@/lib/platform/governance/inventory", () => ({
	getInventory: jest.fn(async () => ({ assets: [{ key: "vendor:acme", type: "vendor", name: "Acme Data" }, { key: "model:pricing", type: "model", name: "Pricing GLM" }] })),
}));

import { importFields, listElements, readDataProfile, readExhibitD, replaceElements, replaceFields } from "@/lib/platform/datasets/naic-store";
import { DatasetError } from "@/lib/platform/datasets/errors";

function row(patch: Record<string, unknown> = {}) {
	return {
		id: "ds_1",
		databaseConfigId: "cfg_a",
		name: "Rating data",
		purpose: "training",
		description: "",
		ownerUserId: "user_owner",
		sourceType: "vendor",
		origin: "bureau",
		collectionMethod: "feed",
		collectedFrom: null,
		collectedTo: null,
		license: "contract",
		legalBasis: "contract",
		legalNotes: "",
		dataClasses: ["customer"],
		sensitiveKinds: [],
		specialCategories: false,
		quality: {},
		preparation: "",
		qualityExaminedAt: null,
		retention: "",
		version: "",
		checksum: "",
		location: "",
		dictionaryTables: [],
		lineageSources: [],
		externalConsumerData: true,
		sensitiveAttributes: ["age"],
		privacyNotice: "GLBA notice",
		npiPresent: true,
		status: "approved",
		proposedByUserId: "user_a",
		approvedByUserId: "user_b",
		approvedAt: new Date("2026-10-01T00:00:00.000Z"),
		retiredAt: null,
		createdAt: new Date("2026-10-01T00:00:00.000Z"),
		updatedAt: new Date("2026-10-01T00:00:00.000Z"),
		systems: [{ assetKey: "model:pricing", assetName: "Pricing GLM" }],
		...patch,
	};
}

const tagRow = (patch: Record<string, unknown> = {}) => ({
	id: "t1",
	datasetId: "ds_1",
	element: "insurance_risk_score",
	otherLabel: "",
	assetKey: "",
	uses: ["operational"],
	usage: "",
	outputUse: "",
	internalSource: "",
	vendorName: "Acme Data",
	vendorKey: "vendor:acme",
	linesOfBusiness: [],
	...patch,
});

beforeEach(() => {
	jest.clearAllMocks();
	mockDb.aiDataset.findFirst.mockImplementation(async ({ where }: any) => (where.id === "ds_1" && where.databaseConfigId === "cfg_a" ? row() : null));
	mockDb.aiDataset.findMany.mockImplementation(async ({ where }: any) => (where.databaseConfigId === "cfg_a" ? [row()] : []));
});

describe("scoping", () => {
	it("finds nothing for a dataset of another environment, and writes nothing", async () => {
		await expect(listElements("cfg_b", "ds_1")).rejects.toMatchObject({ status: 404 });
		await expect(replaceElements("cfg_b", "ds_1", "user_b", { elements: [] })).rejects.toMatchObject({ status: 404 });
		await expect(replaceFields("cfg_b", "ds_1", "user_b", { fields: [] })).rejects.toMatchObject({ status: 404 });
		expect(mockDb.aiDatasetElement.deleteMany).not.toHaveBeenCalled();
		expect(mockDb.aiDatasetField.deleteMany).not.toHaveBeenCalled();
	});

	it("reads and replaces tags scoped by environment and dataset", async () => {
		await listElements("cfg_a", "ds_1");
		expect(mockDb.aiDatasetElement.findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", datasetId: { in: ["ds_1"] } });
		await replaceElements("cfg_a", "ds_1", "user_b", { elements: [{ element: "income", uses: ["training"], internalSource: "Applications" }] });
		expect(mockDb.aiDatasetElement.deleteMany).toHaveBeenCalledWith({ where: { datasetId: "ds_1", databaseConfigId: "cfg_a" } });
		expect(mockDb.aiDatasetElement.createMany.mock.calls[0][0].data[0]).toMatchObject({ datasetId: "ds_1", databaseConfigId: "cfg_a", element: "income" });
		expect(mockDb.aiDatasetEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ databaseConfigId: "cfg_a", datasetId: "ds_1", changed: ["dataElements"], fromStatus: "approved", toStatus: "approved" }) });
	});
});

describe("tags", () => {
	it("refuse a vendor key the inventory does not know, and fill the name of one it does", async () => {
		await expect(replaceElements("cfg_a", "ds_1", "u", { elements: [{ element: "income", uses: ["training"], vendorKey: "vendor:unknown" }] })).rejects.toBeInstanceOf(DatasetError);
		expect(mockDb.aiDatasetElement.createMany).not.toHaveBeenCalled();
		await replaceElements("cfg_a", "ds_1", "u", { elements: [{ element: "income", uses: ["training"], vendorKey: "vendor:acme" }] });
		expect(mockDb.aiDatasetElement.createMany.mock.calls[0][0].data[0]).toMatchObject({ vendorKey: "vendor:acme", vendorName: "Acme Data" });
	});

	it("refuse a system the dataset does not feed", async () => {
		await expect(replaceElements("cfg_a", "ds_1", "u", { elements: [{ element: "income", uses: ["training"], internalSource: "x", assetKey: "model:other" }] })).rejects.toMatchObject({ status: 400 });
	});

	it("are read-only on a retired dataset", async () => {
		mockDb.aiDataset.findFirst.mockResolvedValueOnce(row({ status: "retired" }));
		await expect(replaceElements("cfg_a", "ds_1", "u", { elements: [] })).rejects.toMatchObject({ status: 409 });
	});
});

describe("data dictionary", () => {
	it("imports a CSV, merging by name, and records the step", async () => {
		mockDb.aiDatasetField.findMany.mockResolvedValueOnce([{ name: "dob", description: "old", dataType: "date", source: "", element: null, sensitive: false }, { name: "zip", description: "", dataType: "", source: "", element: null, sensitive: false }]);
		const r = await importFields("cfg_a", "ds_1", "u", "name,description,element,sensitive\nDOB,Date of birth,2,yes\nincome,Stated income,13,no\n", "merge");
		expect(r.imported).toBe(2);
		const written = mockDb.aiDatasetField.createMany.mock.calls[0][0].data;
		expect(written.map((f: any) => [f.name, f.position, f.element])).toEqual([
			["DOB", 0, "age_gender_ethnicity_race"],
			["zip", 1, null],
			["income", 2, "income"],
		]);
		expect(written.every((f: any) => f.databaseConfigId === "cfg_a" && f.datasetId === "ds_1")).toBe(true);
		expect(mockDb.aiDatasetEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ changed: ["dataDictionary"] }) });
	});

	it("refuses the whole import when one row is bad, writing nothing", async () => {
		await expect(importFields("cfg_a", "ds_1", "u", "name,element\na,1\nb,99\n", "replace")).rejects.toMatchObject({ status: 400, message: expect.stringContaining("Row 3") });
		await expect(importFields("cfg_a", "ds_1", "u", "name\na\nA\n", "replace")).rejects.toMatchObject({ status: 400, message: expect.stringContaining("Row 3") });
		expect(mockDb.aiDatasetField.deleteMany).not.toHaveBeenCalled();
	});
});

describe("reads for other packages", () => {
	it("give one system's profile from its datasets, tags and dictionary", async () => {
		mockDb.aiDatasetElement.findMany.mockResolvedValueOnce([tagRow()]);
		mockDb.aiDatasetField.findMany.mockResolvedValueOnce([{ datasetId: "ds_1", element: "medical" }]);
		const p = await readDataProfile("cfg_a", "model:pricing");
		expect(p.datasets).toEqual([{ id: "ds_1", name: "Rating data", status: "approved", purpose: "training" }]);
		expect(p.vendorKeys).toEqual(["vendor:acme"]);
		expect(p.flags).toMatchObject({ externalConsumerData: true, protectedClass: true, medical: true, npi: true });
		expect(mockDb.aiDatasetField.findMany.mock.calls[0][0].where).toMatchObject({ databaseConfigId: "cfg_a", datasetId: { in: ["ds_1"] } });
	});

	it("give an empty profile for a system no dataset feeds, and of another environment", async () => {
		expect(await readDataProfile("cfg_b", "model:pricing")).toMatchObject({ assetKey: "model:pricing", datasets: [], elements: [] });
		expect(mockDb.aiDatasetElement.findMany).not.toHaveBeenCalled();
	});

	it("build Exhibit D for a line of business", async () => {
		mockDb.aiDatasetElement.findMany.mockResolvedValueOnce([tagRow({ linesOfBusiness: ["Personal Auto"] })]);
		const grid = await readExhibitD("cfg_a", "Homeowners");
		expect(grid.rows.some((r) => r.used)).toBe(false);
		expect(grid.linesOfBusiness).toEqual(["Personal Auto"]);
	});
});
