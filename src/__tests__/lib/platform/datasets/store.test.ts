/**
 * @jest-environment node
 *
 * SHIELD: dataset registry store — every read and write is scoped to the
 * caller's environment (an id from another environment finds nothing); an
 * owner must be an active member of the environment's organisation; linked
 * systems must be AI systems this environment knows, and tables must be in
 * its dictionary; changing an approved dataset proposes it again; nobody
 * approves what they proposed; only a never-approved proposal is deleted;
 * person erasure clears only free text that names the person.
 */
const mockDb: any = {
	aiDataset: {
		findMany: jest.fn(async (): Promise<unknown[]> => []),
		findFirst: jest.fn(async (): Promise<unknown> => null),
		create: jest.fn(async () => ({ id: "ds_new" })),
		updateMany: jest.fn(async () => ({ count: 1 })),
		deleteMany: jest.fn(async () => ({ count: 1 })),
		update: jest.fn(async () => ({})),
	},
	aiDatasetEvent: { findMany: jest.fn(async (): Promise<unknown[]> => []), create: jest.fn(async () => ({})) },
	aiDatasetSystem: { deleteMany: jest.fn(async () => ({ count: 0 })), createMany: jest.fn(async () => ({ count: 0 })) },
	$transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockDb)),
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));
jest.mock("@/lib/platform/agent-authorization/members", () => ({
	organisationOfTenant: jest.fn(async () => "org_a"),
	activeOwnerIds: jest.fn(async (_org: string, ids: string[]) => new Set(ids.filter((id) => id && id !== "user_gone" && id !== "user_other_org"))),
}));
jest.mock("@/lib/platform/data-gateway/store", () => ({ listDictionary: jest.fn(async () => [{ tableName: "tickets", columns: [] }]) }));
jest.mock("@/lib/platform/governance/inventory", () => ({
	getInventory: jest.fn(async () => ({ assets: [{ key: "otel:support", type: "application", name: "Support bot", status: "approved" }, { key: "vendor:openai", type: "vendor", name: "OpenAI", status: "approved" }] })),
}));
jest.mock("@/lib/platform/governance/eu-ai-act/records", () => ({ readSystemRows: jest.fn(async () => [{ assetKey: "tool:scorer", assetName: "Scorer" }]) }));

import { createDataset, datasetsNamingPerson, deleteDataset, eraseDatasetsNamingPerson, getDataset, listDatasets, stepDataset, updateDataset, DatasetError } from "@/lib/platform/datasets/store";

const NOW = new Date("2026-10-15T12:00:00.000Z");

function row(patch: Record<string, unknown> = {}) {
	return {
		id: "ds_1",
		databaseConfigId: "cfg_a",
		name: "Tickets",
		purpose: "rag",
		description: "",
		ownerUserId: "user_owner",
		sourceType: "internal",
		origin: "zendesk",
		collectionMethod: "export",
		collectedFrom: null,
		collectedTo: null,
		license: "internal",
		legalBasis: "contract",
		legalNotes: "",
		dataClasses: ["customer"],
		sensitiveKinds: [],
		specialCategories: false,
		quality: { relevance: "a", representativeness: "b", errors: "c", completeness: "d", bias: "e", biasMitigation: "f" },
		preparation: "",
		qualityExaminedAt: new Date("2026-09-01T00:00:00.000Z"),
		retention: "",
		version: "1",
		checksum: "",
		location: "",
		dictionaryTables: [],
		lineageSources: [],
		status: "proposed",
		proposedByUserId: "user_a",
		approvedByUserId: null,
		approvedAt: null,
		retiredAt: null,
		createdAt: new Date("2026-09-01T00:00:00.000Z"),
		updatedAt: new Date("2026-09-02T00:00:00.000Z"),
		systems: [{ assetKey: "otel:support", assetName: "Support bot" }],
		...patch,
	};
}

beforeEach(() => {
	jest.clearAllMocks();
	mockDb.aiDataset.findFirst.mockResolvedValue(null);
	mockDb.aiDataset.updateMany.mockResolvedValue({ count: 1 });
});

describe("isolation", () => {
	it("lists and reads only the caller's environment", async () => {
		await listDatasets("cfg_a");
		expect(mockDb.aiDataset.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: "cfg_a" } }));
		expect(await getDataset("cfg_a", "ds_from_b")).toBeNull();
		expect(mockDb.aiDataset.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "ds_from_b", databaseConfigId: "cfg_a" } }));
	});

	it("refuses a malformed id without reading", async () => {
		expect(await getDataset("cfg_a", "../etc")).toBeNull();
		expect(mockDb.aiDataset.findFirst).not.toHaveBeenCalled();
	});

	it("answers 404 for a change to another environment's dataset", async () => {
		await expect(updateDataset("cfg_a", "ds_from_b", "user_a", { license: "MIT" })).rejects.toMatchObject({ status: 404 });
		await expect(stepDataset("cfg_a", "ds_from_b", "user_b", "approve")).rejects.toMatchObject({ status: 404 });
		await expect(deleteDataset("cfg_a", "ds_from_b")).rejects.toMatchObject({ status: 404 });
		expect(mockDb.aiDataset.updateMany).not.toHaveBeenCalled();
		expect(mockDb.aiDataset.deleteMany).not.toHaveBeenCalled();
	});
});

describe("createDataset", () => {
	it("registers a proposed dataset in the caller's environment, linked to a known system", async () => {
		mockDb.aiDataset.findFirst.mockResolvedValue(row({ id: "ds_new" }));
		await createDataset("cfg_a", "user_a", { name: "Tickets", purpose: "rag", ownerUserId: "user_owner", systemKeys: ["otel:support", "tool:scorer"], dictionaryTables: ["tickets"] }, NOW);
		const data = (mockDb.aiDataset.create.mock.calls[0] as any)[0].data;
		expect(data).toMatchObject({ databaseConfigId: "cfg_a", status: "proposed", proposedByUserId: "user_a", dictionaryTables: ["tickets"] });
		expect(data.systems.create).toEqual([
			{ databaseConfigId: "cfg_a", assetKey: "otel:support", assetName: "Support bot" },
			{ databaseConfigId: "cfg_a", assetKey: "tool:scorer", assetName: "Scorer" },
		]);
		expect(mockDb.aiDatasetEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "create", toStatus: "proposed", changed: [] }) });
	});

	it.each([
		[{ name: "T", ownerUserId: "user_other_org" }, "owner"],
		[{ name: "T", systemKeys: ["otel:unknown"] }, "system"],
		[{ name: "T", systemKeys: ["vendor:openai"] }, "system (a vendor is not an AI system)"],
		[{ name: "T", dictionaryTables: ["orders"] }, "table"],
	] as [Record<string, unknown>, string][])("refuses %j: %s", async (body) => {
		await expect(createDataset("cfg_a", "user_a", body, NOW)).rejects.toBeInstanceOf(DatasetError);
		expect(mockDb.aiDataset.create).not.toHaveBeenCalled();
	});

	it("answers 409 for a name already taken in the environment", async () => {
		mockDb.aiDataset.create.mockRejectedValueOnce(Object.assign(new Error("unique"), { code: "P2002" }));
		await expect(createDataset("cfg_a", "user_a", { name: "Tickets" }, NOW)).rejects.toMatchObject({ status: 409 });
	});
});

describe("updateDataset", () => {
	it("proposes an approved dataset again, by the editor, when a governed field changes", async () => {
		mockDb.aiDataset.findFirst.mockResolvedValue(row({ status: "approved", approvedByUserId: "user_b", approvedAt: new Date("2026-09-03T00:00:00.000Z") }));
		const result = await updateDataset("cfg_a", "ds_1", "user_c", { license: "CC-BY-4.0" }, NOW);
		expect(result.changed).toEqual(["license"]);
		expect(result.reproposed).toBe(true);
		const call = (mockDb.aiDataset.updateMany.mock.calls[0] as any)[0];
		expect(call.where).toMatchObject({ id: "ds_1", databaseConfigId: "cfg_a", status: "approved" });
		expect(call.data).toMatchObject({ license: "CC-BY-4.0", status: "proposed", proposedByUserId: "user_c", approvedByUserId: null, approvedAt: null });
	});

	it("keeps the approval for a description change, and does nothing when nothing changed", async () => {
		mockDb.aiDataset.findFirst.mockResolvedValue(row({ status: "approved" }));
		expect((await updateDataset("cfg_a", "ds_1", "user_c", { description: "Weekly" }, NOW)).reproposed).toBe(false);
		mockDb.aiDataset.updateMany.mockClear();
		expect((await updateDataset("cfg_a", "ds_1", "user_c", { license: "internal" }, NOW)).changed).toEqual([]);
		expect(mockDb.aiDataset.updateMany).not.toHaveBeenCalled();
	});

	it("refuses to change a retired dataset, and a change that raced another", async () => {
		mockDb.aiDataset.findFirst.mockResolvedValue(row({ status: "retired" }));
		await expect(updateDataset("cfg_a", "ds_1", "user_c", { license: "MIT" }, NOW)).rejects.toMatchObject({ status: 409 });
		mockDb.aiDataset.findFirst.mockResolvedValue(row());
		mockDb.aiDataset.updateMany.mockResolvedValueOnce({ count: 0 });
		await expect(updateDataset("cfg_a", "ds_1", "user_c", { license: "MIT" }, NOW)).rejects.toMatchObject({ status: 409 });
	});

	it("relinks systems: removes the dropped, adds the new, inside the environment", async () => {
		mockDb.aiDataset.findFirst.mockResolvedValue(row());
		await updateDataset("cfg_a", "ds_1", "user_c", { systemKeys: ["tool:scorer"] }, NOW);
		expect(mockDb.aiDatasetSystem.deleteMany).toHaveBeenCalledWith({ where: { datasetId: "ds_1", assetKey: { notIn: ["tool:scorer"] } } });
		expect(mockDb.aiDatasetSystem.createMany).toHaveBeenCalledWith({ data: [{ datasetId: "ds_1", databaseConfigId: "cfg_a", assetKey: "tool:scorer", assetName: "Scorer" }] });
	});
});

describe("stepDataset", () => {
	it("lets a second person approve a complete proposal and records the approver", async () => {
		mockDb.aiDataset.findFirst.mockResolvedValue(row());
		await stepDataset("cfg_a", "ds_1", "user_b", "approve", NOW);
		expect((mockDb.aiDataset.updateMany.mock.calls[0] as any)[0].data).toMatchObject({ status: "approved", approvedByUserId: "user_b", approvedAt: NOW });
		expect(mockDb.aiDatasetEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "approve", fromStatus: "proposed", toStatus: "approved", actorUserId: "user_b" }) });
	});

	it("refuses self-approval (403), an incomplete dataset (409, naming what is missing) and an owner who left", async () => {
		mockDb.aiDataset.findFirst.mockResolvedValue(row());
		await expect(stepDataset("cfg_a", "ds_1", "user_a", "approve", NOW)).rejects.toMatchObject({ status: 403 });
		mockDb.aiDataset.findFirst.mockResolvedValue(row({ license: "" }));
		await expect(stepDataset("cfg_a", "ds_1", "user_b", "approve", NOW)).rejects.toMatchObject({ status: 409, missing: ["license"] });
		mockDb.aiDataset.findFirst.mockResolvedValue(row({ ownerUserId: "user_gone" }));
		await expect(stepDataset("cfg_a", "ds_1", "user_b", "approve", NOW)).rejects.toMatchObject({ status: 409, missing: ["owner"] });
		expect(mockDb.aiDataset.updateMany).not.toHaveBeenCalled();
	});
});

describe("deleteDataset", () => {
	it("deletes a proposal never approved, and refuses one that was", async () => {
		mockDb.aiDataset.findFirst.mockResolvedValue(row());
		await deleteDataset("cfg_a", "ds_1");
		expect(mockDb.aiDataset.deleteMany).toHaveBeenCalledWith({ where: { id: "ds_1", databaseConfigId: "cfg_a" } });
		mockDb.aiDatasetEvent.findMany.mockResolvedValueOnce([{ id: "e1", action: "approve", fromStatus: "proposed", toStatus: "approved", changed: [], actorUserId: "user_b", createdAt: NOW }]);
		await expect(deleteDataset("cfg_a", "ds_1")).rejects.toMatchObject({ status: 409 });
	});
});

describe("person export and erasure", () => {
	it("finds datasets whose free text names the person, and clears only that text", async () => {
		mockDb.aiDataset.findMany.mockResolvedValue([{ id: "ds_1", databaseConfigId: "cfg_a", name: "Tickets", purpose: "rag", status: "approved", description: "", origin: "export by Dana Fox", collectionMethod: "", license: "internal", legalNotes: "consent kept by dana.fox@acme.test", preparation: "", retention: "", createdAt: NOW, updatedAt: NOW }]);
		const identity = { names: ["Dana Fox"], emails: ["dana.fox@acme.test"] } as any;
		expect(await datasetsNamingPerson(["cfg_a"], identity)).toHaveLength(1);
		expect(await eraseDatasetsNamingPerson(["cfg_a"], identity)).toBe(1);
		expect(mockDb.aiDataset.update).toHaveBeenCalledWith({ where: { id: "ds_1" }, data: { origin: "", legalNotes: "" } });
	});
});
