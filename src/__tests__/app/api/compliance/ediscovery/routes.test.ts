/**
 * @jest-environment node
 */

// SHIELD: eDiscovery routes — every route checks its permission, finds the
// caller's own case (or answers 404), refuses malformed JSON with 400, and
// records searches, views, tags and exports.

const mockKeys: Record<string, string> = {};
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (key: string, handler: (...a: unknown[]) => unknown) => {
		const wrapped = (...a: unknown[]) => handler(...a);
		(wrapped as unknown as { key: string }).key = key;
		return wrapped;
	},
}));
const mockAudit = jest.fn();
jest.mock("@/lib/audit/route", () => ({
	withAudit: (handler: unknown) => handler,
	withAccessLog: (action: string, handler: (...a: unknown[]) => Promise<Response>) => async (...a: unknown[]) => {
		const res = await handler(...a);
		mockAudit({ action, status: res.status });
		return res;
	},
	recordAuditEvent: jest.fn(async (e: unknown) => mockAudit(e)),
}));
const mockActor = { value: null as unknown };
const mockCase = { value: null as unknown };
jest.mock("@/lib/platform/compliance/ediscovery/access", () => ({
	ediscoveryActor: jest.fn(async () => mockActor.value),
	openCase: jest.fn(async () => mockCase.value),
	caseHoldIds: jest.fn(async () => []),
}));
const mockRunSearch = jest.fn();
jest.mock("@/lib/platform/compliance/ediscovery/search", () => ({
	runSearch: (...a: unknown[]) => mockRunSearch(...a),
	recordedCriteria: jest.fn(),
	searchHits: jest.fn(),
}));
const mockReview = { openReviewSet: jest.fn(), reviewItems: jest.fn(), recordsFor: jest.fn() };
jest.mock("@/lib/platform/compliance/ediscovery/review", () => ({
	...jest.requireActual("@/lib/platform/compliance/ediscovery/review"),
	openReviewSet: (...a: unknown[]) => mockReview.openReviewSet(...a),
	reviewItems: (...a: unknown[]) => mockReview.reviewItems(...a),
	recordsFor: (...a: unknown[]) => mockReview.recordsFor(...a),
}));
const mockExport = jest.fn();
jest.mock("@/lib/platform/compliance/ediscovery/export", () => ({
	...jest.requireActual("@/lib/platform/compliance/ediscovery/export"),
	exportReviewSet: (...a: unknown[]) => mockExport(...a),
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));

import * as list from "@/app/api/compliance/ediscovery/route";
import * as one from "@/app/api/compliance/ediscovery/cases/[id]/route";
import * as holds from "@/app/api/compliance/ediscovery/cases/[id]/holds/route";
import * as members from "@/app/api/compliance/ediscovery/cases/[id]/members/route";
import * as search from "@/app/api/compliance/ediscovery/cases/[id]/search/route";
import * as sets from "@/app/api/compliance/ediscovery/cases/[id]/review-sets/route";
import * as set from "@/app/api/compliance/ediscovery/cases/[id]/review-sets/[setId]/route";
import * as items from "@/app/api/compliance/ediscovery/cases/[id]/review-sets/[setId]/items/route";
import * as exported from "@/app/api/compliance/ediscovery/cases/[id]/review-sets/[setId]/export/route";
import * as heldRecord from "@/app/api/compliance/ediscovery/cases/[id]/record/route";

type Handler = (r: Request, c?: unknown) => Promise<Response>;
const ACTOR = { organisationId: "org-1", tenantId: "tenant-a", userId: "u-1", can: () => true };
const CASE = { id: "caseaaaaaaaaaa", organisationId: "org-1", databaseConfigId: "tenant-a", status: "open", customTags: [] };
const ctx = { params: { id: CASE.id, setId: "setaaaaaaaaaaa" } };
const post = (body: string, method = "POST") => new Request("http://x/api/compliance/ediscovery/cases/caseaaaaaaaaaa/x", { method, body });

beforeEach(() => {
	jest.clearAllMocks();
	mockActor.value = ACTOR;
	mockCase.value = CASE;
	void mockKeys;
});

describe("eDiscovery route permissions", () => {
	it("asks for the right permission on every handler", () => {
		const key = (h: unknown) => (h as { key: string }).key;
		expect(key(list.GET)).toBe("ediscovery.view");
		expect(key(list.POST)).toBe("ediscovery.manage");
		expect(key(one.GET)).toBe("ediscovery.view");
		expect(key(one.PATCH)).toBe("ediscovery.manage");
		expect(key(holds.POST)).toBe("ediscovery.manage");
		expect(key(members.POST)).toBe("ediscovery.manage");
		expect(key(search.POST)).toBe("ediscovery.view");
		expect(key(sets.POST)).toBe("ediscovery.manage");
		expect(key(set.GET)).toBe("ediscovery.view");
		expect(key(items.POST)).toBe("ediscovery.manage");
		expect(key(items.PATCH)).toBe("ediscovery.review");
		expect(key(exported.POST)).toBe("ediscovery.export");
	});
});

describe("malformed input", () => {
	const routes: [string, Handler, string][] = [
		["create case", list.POST as Handler, "POST"],
		["change case", one.PATCH as Handler, "PATCH"],
		["link hold", holds.POST as Handler, "POST"],
		["members", members.POST as Handler, "POST"],
		["search", search.POST as Handler, "POST"],
		["review set", sets.POST as Handler, "POST"],
		["add items", items.POST as Handler, "POST"],
		["tag items", items.PATCH as Handler, "PATCH"],
		["export", exported.POST as Handler, "POST"],
	];
	it.each(routes)("%s answers 400 to a body that is not JSON", async (_name, handler, method) => {
		const res = await handler(post("{not json", method), ctx);
		expect(res.status).toBe(400);
	});
});

describe("case scoping", () => {
	it("refuses someone who cannot use eDiscovery in this environment", async () => {
		mockActor.value = null;
		expect((await (search.POST as Handler)(post('{"query":"acme"}'), ctx)).status).toBe(403);
		expect((await (list.GET as Handler)(new Request("http://x/api/compliance/ediscovery"))).status).toBe(403);
	});

	it("answers 404 for a case that is not the caller's (another environment, or not a member)", async () => {
		mockCase.value = null;
		expect((await (search.POST as Handler)(post('{"query":"acme"}'), ctx)).status).toBe(404);
		expect((await (one.GET as Handler)(new Request("http://x"), ctx)).status).toBe(404);
		expect((await (items.PATCH as Handler)(post('{"itemIds":["itemaaaaaaaaaa"],"add":["responsive"]}', "PATCH"), ctx)).status).toBe(404);
		expect((await (exported.POST as Handler)(post("{}"), ctx)).status).toBe(404);
		expect(mockRunSearch).not.toHaveBeenCalled();
		expect(mockExport).not.toHaveBeenCalled();
	});

	it("answers 404 for a review set of another case", async () => {
		mockReview.openReviewSet.mockResolvedValue(null);
		expect((await (items.PATCH as Handler)(post('{"itemIds":["itemaaaaaaaaaa"],"add":["responsive"]}', "PATCH"), ctx)).status).toBe(404);
		expect(mockReview.reviewItems).not.toHaveBeenCalled();
	});
});

describe("auditing", () => {
	it("records a search with its id and hit count, not the words searched for", async () => {
		mockRunSearch.mockResolvedValue({ searchId: "searchaaaaaaaa", total: 3, bySource: {}, byCustodian: [], preview: [], holdsSearched: 1 });
		const res = await (search.POST as Handler)(post('{"query":"secret merger"}'), ctx);
		expect(res.status).toBe(200);
		expect(mockAudit).toHaveBeenCalledWith(
			expect.objectContaining({ action: "compliance.ediscovery.search", category: "access", targetId: CASE.id, metadata: expect.objectContaining({ searchId: "searchaaaaaaaa", hits: 3, hasQuery: true }) })
		);
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain("merger");
	});

	it("refuses a search it cannot read before running anything", async () => {
		const res = await (search.POST as Handler)(post('{"query":"(acme"}'), ctx);
		expect(res.status).toBe(400);
		expect((await res.json()).code).toBe("query_unbalanced");
		expect(mockRunSearch).not.toHaveBeenCalled();
	});

	it("records an export with its manifest hash and hands over the ZIP", async () => {
		mockReview.openReviewSet.mockResolvedValue({ id: "setaaaaaaaaaaa" });
		mockExport.mockResolvedValue({ exportId: "exp1", zip: Buffer.from("PK"), manifestSha256: "a".repeat(64), itemCount: 2, missing: 0 });
		const res = await (exported.POST as Handler)(post('{"tags":["responsive"]}'), ctx);
		expect(res.status).toBe(200);
		// The test environment's Response keeps the body and status only.
		expect(Buffer.from((res as unknown as { body: Uint8Array }).body).toString()).toBe("PK");
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "compliance.ediscovery.export", metadata: expect.objectContaining({ exportId: "exp1", manifestSha256: "a".repeat(64), items: 2 }) }));
	});

	it("refuses to export by a tag the case does not have", async () => {
		mockReview.openReviewSet.mockResolvedValue({ id: "setaaaaaaaaaaa" });
		expect((await (exported.POST as Handler)(post('{"tags":["made_up"]}'), ctx)).status).toBe(400);
		expect(mockExport).not.toHaveBeenCalled();
	});

	it("records reading a case", async () => {
		await (one.GET as Handler)(new Request("http://x"), ctx);
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "compliance.ediscovery.case.view" }));
	});
});

describe("one held record behind a hit (drill-down C8)", () => {
	const hit = { holdId: "holdaaaaaaaaaa", source: "guard", recordKey: "ev-1", occurredAt: "2026-11-19T10:00:00.000Z" };

	it("asks for ediscovery.view and is recorded as an access", async () => {
		expect((heldRecord.POST as unknown as { key: string }).key).toBe("ediscovery.view");
		mockReview.recordsFor.mockResolvedValue(new Map([["hit", { ...hit, userName: "u", hostName: "h", record: { a: 1 } }]]));
		const res = await (heldRecord.POST as Handler)(post(JSON.stringify(hit)), ctx);
		expect(res.status).toBe(200);
		expect((await res.json()).data.record).toEqual({ a: 1 });
		expect(mockReview.recordsFor).toHaveBeenCalledWith(CASE, [expect.objectContaining({ holdId: hit.holdId, source: "guard", recordKey: "ev-1" })]);
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "compliance.ediscovery.record.view" }));
	});

	it("refuses malformed JSON and bad references with 400, and someone else's case with 404", async () => {
		expect((await (heldRecord.POST as Handler)(post("{nope"), ctx)).status).toBe(400);
		expect((await (heldRecord.POST as Handler)(post(JSON.stringify({ ...hit, holdId: "../x" })), ctx)).status).toBe(400);
		expect((await (heldRecord.POST as Handler)(post(JSON.stringify({ ...hit, occurredAt: "never" })), ctx)).status).toBe(400);
		mockCase.value = null;
		expect((await (heldRecord.POST as Handler)(post(JSON.stringify(hit)), ctx)).status).toBe(404);
		expect(mockReview.recordsFor).not.toHaveBeenCalled();
	});

	it("says when the case holds no such record", async () => {
		mockReview.recordsFor.mockResolvedValue(new Map());
		expect((await (heldRecord.POST as Handler)(post(JSON.stringify(hit)), ctx)).status).toBe(404);
	});
});
