/**
 * @jest-environment node
 */
import { createHash } from "crypto";
import { inflateRawSync } from "zlib";

const mockDb = {
	databaseConfig: { findUnique: jest.fn() },
	ediscoveryCase: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
	ediscoveryCaseMember: { create: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
	ediscoveryCaseHold: { findMany: jest.fn(), createMany: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
	ediscoverySearch: { findMany: jest.fn() },
	ediscoveryReviewItem: { count: jest.fn(), createMany: jest.fn(), findMany: jest.fn(), update: jest.fn((a: unknown) => a) },
	ediscoveryExport: { findMany: jest.fn(), create: jest.fn() },
	legalHold: { findMany: jest.fn() },
	organisationUser: { findFirst: jest.fn() },
	user: { findMany: jest.fn() },
	$transaction: jest.fn(),
	$queryRaw: jest.fn(),
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: jest.fn(),
	allows: (grants: string[], key: string) => grants.includes("*") || grants.includes(key),
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));

import { getCurrentUser } from "@/lib/session";
import { getDBConfigByUser } from "@/lib/db-config";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { ediscoveryActor, openCase, visibleCases, type EdiscoveryActor, type OpenedCase } from "@/lib/platform/compliance/ediscovery/access";
import { addMember, changeCase, createCase, parseCaseChange, parseCaseInput, setCaseHold } from "@/lib/platform/compliance/ediscovery/cases";
import { addHits, nextTags, parseReviewChange, reviewItems, type OpenedReviewSet } from "@/lib/platform/compliance/ediscovery/review";
import { csvCell, exportReviewSet } from "@/lib/platform/compliance/ediscovery/export";

const actor = (grants: string[]): EdiscoveryActor => ({
	organisationId: "org-1",
	tenantId: "tenant-a",
	userId: "u-1",
	email: "legal@acme.test",
	can: (k) => grants.includes(k),
});
const CASE = {
	id: "caseaaaaaaaaaa",
	organisationId: "org-1",
	databaseConfigId: "tenant-a",
	name: "Acme v. Example",
	matter: "CV-1",
	description: null,
	status: "open",
	customTags: ["hot"],
	createdByUserId: "u-1",
	createdAt: new Date("2026-10-01T00:00:00Z"),
	updatedAt: new Date("2026-10-01T00:00:00Z"),
	closedAt: null,
	closedByUserId: null,
	closeReason: null,
} as OpenedCase;
const SET = { id: "setaaaaaaaaaaa", caseId: CASE.id, organisationId: "org-1", name: "First pass", createdByUserId: "u-1", createdAt: new Date("2026-10-02T00:00:00Z") } as OpenedReviewSet;

beforeEach(() => {
	jest.clearAllMocks();
	mockDb.$transaction.mockImplementation(async (arg: unknown) => (typeof arg === "function" ? (arg as (tx: typeof mockDb) => unknown)(mockDb) : arg));
});

describe("who may open eDiscovery", () => {
	beforeEach(() => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u-1", email: "legal@acme.test" });
		(currentPrincipal as jest.Mock).mockResolvedValue({ organisationId: "org-1", permissions: ["ediscovery.view"] });
		(getDBConfigByUser as jest.Mock).mockResolvedValue({ id: "tenant-a" });
	});

	it("resolves a signed-in member working in their own organization's environment", async () => {
		mockDb.databaseConfig.findUnique.mockResolvedValue({ project: { organisationId: "org-1" } });
		const a = await ediscoveryActor();
		expect(a).toMatchObject({ organisationId: "org-1", tenantId: "tenant-a", userId: "u-1" });
		expect(a!.can("ediscovery.view")).toBe(true);
		expect(a!.can("ediscovery.manage")).toBe(false);
	});

	it("refuses an environment that belongs to another organization", async () => {
		mockDb.databaseConfig.findUnique.mockResolvedValue({ project: { organisationId: "org-2" } });
		expect(await ediscoveryActor()).toBeNull();
	});

	it("refuses anyone not signed in", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue(null);
		expect(await ediscoveryActor()).toBeNull();
	});

	it("shows a reviewer only their cases, a manager every case, and never another environment's", async () => {
		expect(visibleCases(actor(["ediscovery.view"]))).toEqual({ organisationId: "org-1", databaseConfigId: "tenant-a", members: { some: { userId: "u-1" } } });
		expect(visibleCases(actor(["ediscovery.manage"]))).toEqual({ organisationId: "org-1", databaseConfigId: "tenant-a" });
		mockDb.ediscoveryCase.findFirst.mockResolvedValue(null);
		expect(await openCase(actor(["ediscovery.manage"]), CASE.id)).toBeNull();
		expect(mockDb.ediscoveryCase.findFirst).toHaveBeenCalledWith({ where: { id: CASE.id, organisationId: "org-1", databaseConfigId: "tenant-a" } });
		expect(await openCase(actor(["ediscovery.manage"]), "../etc")).toBeNull();
		expect(mockDb.ediscoveryCase.findFirst).toHaveBeenCalledTimes(1);
	});
});

describe("cases", () => {
	it("needs a name and refuses the built-in tags as its own", () => {
		expect(parseCaseInput({})[0]).toBe("name_required");
		expect(parseCaseInput({ name: "x", customTags: ["privileged"] })[0]).toBe("bad_tag");
		expect(parseCaseInput({ name: "x", customTags: ["Bad;Tag"] })[0]).toBe("bad_tag");
		expect(parseCaseInput({ name: "x", holdIds: ["'; DROP"] })[0]).toBe("bad_hold");
		expect(parseCaseInput({ name: " Matter ", customTags: ["Hot"] })[1]).toMatchObject({ name: "Matter", customTags: ["hot"], holdIds: [] });
		expect(parseCaseChange({ status: "closed" })[0]).toBe("reason_required");
		expect(parseCaseChange({})[0]).toBe("nothing_to_change");
	});

	it("only takes legal holds from the actor's environment that no other case owns", async () => {
		mockDb.legalHold.findMany.mockResolvedValue([]);
		expect((await createCase(actor(["ediscovery.manage"]), { name: "x", customTags: [], holdIds: ["holdaaaaaaaaaa"] }))[0]).toBe("hold_not_found");
		expect(mockDb.legalHold.findMany.mock.calls[0][0].where).toMatchObject({ databaseConfigId: "tenant-a", organisationId: "org-1" });

		mockDb.legalHold.findMany.mockResolvedValue([{ id: "holdaaaaaaaaaa" }]);
		mockDb.ediscoveryCaseHold.findMany.mockResolvedValue([{ caseId: "othercaseaaaaa" }]);
		expect(await setCaseHold(actor(["ediscovery.manage"]), CASE, "holdaaaaaaaaaa", true)).toBe("hold_in_other_case");
	});

	it("makes the person who opens a case its manager", async () => {
		mockDb.ediscoveryCase.create.mockResolvedValue(CASE);
		const [err] = await createCase(actor(["ediscovery.manage"]), { name: "x", customTags: [], holdIds: [] });
		expect(err).toBeNull();
		expect(mockDb.ediscoveryCaseMember.create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: "u-1", role: "manager", caseId: CASE.id }) });
	});

	it("adds only members of the organization", async () => {
		mockDb.organisationUser.findFirst.mockResolvedValue(null);
		expect((await addMember(actor([]), CASE, "stranger@else.test", "reviewer"))[0]).toBe("member_not_found");
		expect(mockDb.organisationUser.findFirst.mock.calls[0][0].where.organisationId).toBe("org-1");
	});

	it("changes nothing in a closed case but reopening it", async () => {
		const closed = { ...CASE, status: "closed" };
		expect((await changeCase(actor([]), closed, { name: "y" }))[0]).toBe("case_closed");
		expect(await setCaseHold(actor([]), closed, "holdaaaaaaaaaa", true)).toBe("case_closed");
		mockDb.ediscoveryCase.update.mockResolvedValue({ ...CASE });
		expect((await changeCase(actor([]), closed, { status: "open" }))[0]).toBeNull();
		expect(mockDb.ediscoveryCase.update.mock.calls[0][0].data).toMatchObject({ status: "open", closeReason: null });
	});
});

describe("review", () => {
	const TAGS = ["responsive", "not_responsive", "privileged", "hot"];

	it("accepts only the case's tags and items of the request's size", () => {
		expect(parseReviewChange({ itemIds: [], add: ["hot"] }, TAGS)[0]).toBe("bad_items");
		expect(parseReviewChange({ itemIds: ["itemaaaaaaaaaa"], add: ["secret"] }, TAGS)[0]).toBe("bad_tag");
		expect(parseReviewChange({ itemIds: ["itemaaaaaaaaaa"], add: ["responsive", "not_responsive"] }, TAGS)[0]).toBe("conflicting_tags");
		expect(parseReviewChange({ itemIds: ["itemaaaaaaaaaa"] }, TAGS)[0]).toBe("nothing_to_change");
		expect(parseReviewChange({ itemIds: Array.from({ length: 501 }, (_, i) => `item${String(i).padStart(10, "0")}`), add: ["hot"] }, TAGS)[0]).toBe("bad_items");
		expect(parseReviewChange({ itemIds: ["itemaaaaaaaaaa"], add: ["Hot"], note: "  see thread " }, TAGS)[1]).toEqual({ itemIds: ["itemaaaaaaaaaa"], add: ["hot"], remove: [], note: "see thread" });
	});

	it("keeps responsive and not responsive apart", () => {
		expect(nextTags(["responsive", "hot"], ["not_responsive"], [])).toEqual(["hot", "not_responsive"]);
		expect(nextTags(["privileged"], [], ["privileged"])).toEqual([]);
	});

	it("refuses items from another review set", async () => {
		mockDb.ediscoveryReviewItem.findMany.mockResolvedValue([]);
		const [err] = await reviewItems(actor(["ediscovery.review"]), CASE, SET, { itemIds: ["itemaaaaaaaaaa"], add: ["hot"], remove: [] });
		expect(err).toBe("bad_items");
		expect(mockDb.ediscoveryReviewItem.findMany.mock.calls[0][0].where).toEqual({ id: { in: ["itemaaaaaaaaaa"] }, reviewSetId: SET.id });
	});

	it("records who reviewed an item and when", async () => {
		mockDb.ediscoveryReviewItem.findMany.mockResolvedValue([{ id: "itemaaaaaaaaaa", tags: ["responsive"] }]);
		const [err, out] = await reviewItems(actor(["ediscovery.review"]), CASE, SET, { itemIds: ["itemaaaaaaaaaa"], add: ["privileged"], remove: [], note: "privileged: counsel" });
		expect(err).toBeNull();
		expect(out).toEqual({ updated: 1 });
		expect(mockDb.ediscoveryReviewItem.update.mock.calls[0][0]).toMatchObject({
			where: { id: "itemaaaaaaaaaa" },
			data: { tags: ["responsive", "privileged"], note: "privileged: counsel", reviewedByUserId: "u-1" },
		});
	});

	it("caps a review set and skips records already in it", async () => {
		mockDb.ediscoveryReviewItem.count.mockResolvedValue(49_999);
		mockDb.ediscoveryReviewItem.createMany.mockResolvedValue({ count: 1 });
		const hits = [
			{ holdId: "holdaaaaaaaaaa", source: "otel_traces", recordKey: "1", occurredAt: "2026-01-01T00:00:00.000Z" },
			{ holdId: "holdaaaaaaaaaa", source: "otel_traces", recordKey: "2", occurredAt: "2026-01-01T00:00:00.000Z" },
		];
		const [, out] = await addHits(CASE, SET, hits, "searchaaaaaaaa");
		expect(out).toEqual({ added: 1, total: 50_000, capped: true });
		expect(mockDb.ediscoveryReviewItem.createMany.mock.calls[0][0]).toMatchObject({ skipDuplicates: true, data: [expect.objectContaining({ recordKey: "1", searchId: "searchaaaaaaaa" })] });
	});
});

/** The entries of a ZIP written by evidence-package/zip.ts. */
function unzip(buf: Buffer): Record<string, string> {
	const out: Record<string, string> = {};
	let at = 0;
	while (buf.readUInt32LE(at) === 0x04034b50) {
		const method = buf.readUInt16LE(at + 8);
		const size = buf.readUInt32LE(at + 18);
		const nameLength = buf.readUInt16LE(at + 26);
		const extra = buf.readUInt16LE(at + 28);
		const name = buf.subarray(at + 30, at + 30 + nameLength).toString("utf8");
		const start = at + 30 + nameLength + extra;
		const data = buf.subarray(start, start + size);
		out[name] = (method === 8 ? inflateRawSync(data) : data).toString("utf8");
		at = start + size;
	}
	return out;
}

describe("export", () => {
	it("never lets a CSV cell start a formula", () => {
		expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
		expect(csvCell('a,"b"')).toBe('"a,""b"""');
		expect(csvCell(null)).toBe("");
	});

	it("writes items, a CSV and a manifest that hashes both and chains to the export before", async () => {
		mockDb.ediscoveryReviewItem.findMany.mockResolvedValue([
			{ id: "itemaaaaaaaaaa", holdId: "holdaaaaaaaaaa", source: "otel_traces", recordKey: "42", occurredAt: new Date("2026-01-01T00:00:00Z"), tags: ["responsive"], note: "=cmd", reviewedByUserId: "u-2", reviewedAt: new Date("2026-10-03T00:00:00Z"), searchId: "searchaaaaaaaa" },
			{ id: "itembbbbbbbbbb", holdId: "holdaaaaaaaaaa", source: "otel_traces", recordKey: "43", occurredAt: new Date("2026-01-02T00:00:00Z"), tags: [], note: null, reviewedByUserId: null, reviewedAt: null, searchId: null },
		]);
		mockDb.user.findMany.mockResolvedValue([{ id: "u-2", email: "reviewer@acme.test" }]);
		mockDb.ediscoverySearch.findMany.mockResolvedValue([{ id: "searchaaaaaaaa", criteria: { query: "acme" }, hitCount: 2, runByUserId: "u-1", createdAt: new Date("2026-10-02T00:00:00Z") }]);
		mockDb.ediscoveryExport.findMany.mockResolvedValue([{ id: "exp0", exportedAt: new Date("2026-10-02T00:00:00Z"), exportedByUserId: "u-1", itemCount: 1, manifestSha256: "f".repeat(64) }]);
		mockDb.ediscoveryCaseHold.findMany.mockResolvedValue([{ holdId: "holdaaaaaaaaaa" }]);
		mockDb.legalHold.findMany.mockImplementation(async ({ select }: { select: Record<string, boolean> }) =>
			select.name ? [{ id: "holdaaaaaaaaaa", name: "Hold", reference: null, status: "active", dataFrom: null, dataTo: null, createdAt: new Date("2026-09-01T00:00:00Z"), createdByEmail: "legal@acme.test" }] : [{ id: "holdaaaaaaaaaa" }]
		);
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({
			data: [{ source: "otel_traces", record_key: "42", hold_id: "holdaaaaaaaaaa", occurred_ms: "1767225600000", user_name: "ana", host_name: "mac", record: '{"prompt":"acme"}' }],
			err: null,
		});

		const built = await exportReviewSet(actor(["ediscovery.export"]), CASE, SET, { tags: [] });
		const files = unzip(built.zip);
		expect(Object.keys(files).sort()).toEqual(["items.csv", "items.ndjson", "manifest.json"]);
		const sha = (s: string) => createHash("sha256").update(s).digest("hex");
		const manifest = JSON.parse(files["manifest.json"]);
		expect(sha(files["manifest.json"])).toBe(built.manifestSha256);
		expect(manifest.files).toEqual([
			{ path: "items.ndjson", sha256: sha(files["items.ndjson"]), bytes: Buffer.byteLength(files["items.ndjson"]) },
			{ path: "items.csv", sha256: sha(files["items.csv"]), bytes: Buffer.byteLength(files["items.csv"]) },
		]);
		expect(manifest).toMatchObject({
			type: "shield360.ediscovery-export",
			case: { id: CASE.id, matter: "CV-1" },
			reviewSet: { id: SET.id },
			items: { total: 2, missing: 1, byTag: { responsive: 1 } },
			previousManifestSha256: "f".repeat(64),
			chainOfCustody: [{ exportId: "exp0", manifestSha256: "f".repeat(64) }],
			searches: [{ id: "searchaaaaaaaa", hitCount: 2 }],
			exportedBy: { userId: "u-1" },
		});
		const lines = files["items.ndjson"].trim().split("\n").map((l) => JSON.parse(l));
		expect(lines[0]).toMatchObject({ itemId: "itemaaaaaaaaaa", userName: "ana", reviewedBy: "reviewer@acme.test", record: { prompt: "acme" }, recordSha256: sha('{"prompt":"acme"}') });
		expect(lines[1]).toMatchObject({ itemId: "itembbbbbbbbbb", recordMissing: true, record: null });
		expect(files["items.csv"]).toContain("'=cmd");
		expect(mockDb.ediscoveryExport.create).toHaveBeenCalledWith({
			data: expect.objectContaining({ id: built.exportId, manifestSha256: built.manifestSha256, previousManifestSha256: "f".repeat(64), itemCount: 2, caseId: CASE.id }),
		});
	});
});
