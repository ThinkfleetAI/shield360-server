/**
 * @jest-environment node
 *
 * SHIELD: NAIC AIS Program — the routes as deployed (permission checks and
 * the audit wrapper included): who may read and change the program
 * (compliance.read to read, compliance.soa.manage to change, from the
 * organisation role; compliance.reviews.manage to link a management review);
 * that every read and write is the caller's own organisation, whatever ids
 * the request names; malformed JSON and invalid fields answered 400; the
 * document lifecycle (draft -> adopted, superseding the version before, one
 * draft per document, only drafts deleted); the training CSV import and its
 * undo; Exhibit B answers checked to point only at the organisation's own
 * records; and the export in every format. Only the principal, storage
 * (in memory), the audit store and the licence are replaced.
 */
type Row = Record<string, any>;

const mockStore: Record<string, Row[]> = {};
let mockSeq = 0;
const mockConfigOrg: Record<string, string> = { "cfg-1": "org-1", "cfg-2": "org-2" };
const mockId = () => `x${String(++mockSeq).padStart(24, "0")}`;
const mockEq = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
function mockMatches(row: Row, where: Row = {}): boolean {
	return Object.entries(where).every(([k, v]) => {
		if (k === "NOT") return !mockMatches(row, v);
		if (k === "OR") return (v as Row[]).some((w) => mockMatches(row, w));
		if (k === "databaseConfig") return mockConfigOrg[row.databaseConfigId] === v?.project?.organisationId;
		if (k === "organisationId_form_itemId") return row.organisationId === v.organisationId && row.form === v.form && row.itemId === v.itemId;
		if (v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v)) {
			if ("in" in v) return (v.in as unknown[]).some((x) => (v.mode === "insensitive" ? String(x).toLowerCase() === String(row[k]).toLowerCase() : x === row[k]));
			if ("not" in v) return row[k] !== v.not;
			if ("notIn" in v) return !(v.notIn as unknown[]).includes(row[k]);
			if ("isEmpty" in v) return (row[k] ?? []).length === 0 === v.isEmpty;
			if ("lt" in v || "gte" in v) {
				if (row[k] == null) return false;
				const t = row[k] instanceof Date ? row[k].getTime() : row[k];
				const n = (x: unknown) => (x instanceof Date ? x.getTime() : (x as number));
				return (!("lt" in v) || t < n(v.lt)) && (!("gte" in v) || t >= n(v.gte));
			}
		}
		return mockEq(row[k], v);
	});
}
const MOCK_DEFAULTS: Record<string, () => Row> = {
	aisProgramDocument: () => ({ status: "draft", adoptedOn: null, approvedByBody: "", approvedByName: "", approvedByCommitteeId: null, governs: "", reviewFrequencyMonths: 12, nextReviewOn: null, lastReviewedOn: null, location: "", sections: [], reviewAlertedFor: null }),
	aisProgramDocumentEvent: () => ({ approvedByBody: "", approvedByName: "", note: "", actorUserId: null }),
	aisCommittee: () => ({ kind: "management_committee", charter: "", charterDocumentId: null, members: [], meetingCadence: "", boardReporting: "none", lastBoardReportOn: null }),
	aisProgramPerson: () => ({ title: "", area: "", contact: "", committeeId: null }),
	aisTrainingProgramme: () => ({ audience: "", description: "", documentId: null, prohibitedPracticesRef: "", frequencyMonths: null }),
	aisTrainingCompletion: () => ({ email: "" }),
	naicExhibitBAnswer: () => ({ documentRefs: [], evidenceRefs: [], text: "", draft: false }),
	naicFilingProfile: () => ({ companyLegalName: "", groupName: "", naicCompanyCode: "", naicGroupCode: "", contactName: "", contactTitle: "", contactEmail: "", contactPhone: "" }),
};
function mockWithIncludes(name: string, row: Row, include?: Row): Row {
	if (!include) return row;
	const out = { ...row };
	if (include.events) out.events = (mockStore.aisProgramDocumentEvent ?? []).filter((e) => e.documentId === row.id);
	if (include.managementReviews) out.managementReviews = (mockStore.managementReview ?? []).filter((r) => r.aisCommitteeId === row.id);
	return out;
}
function mockModel(name: string) {
	const rows = () => (mockStore[name] ??= []);
	const now = () => new Date();
	return {
		findMany: jest.fn(async ({ where, include }: Row = {}) => rows().filter((r) => mockMatches(r, where)).map((r) => mockWithIncludes(name, r, include))),
		findFirst: jest.fn(async ({ where, include }: Row = {}) => {
			const r = rows().find((x) => mockMatches(x, where));
			return r ? mockWithIncludes(name, r, include) : null;
		}),
		findUnique: jest.fn(async ({ where, include }: Row) => {
			const r = rows().find((x) => mockMatches(x, where));
			return r ? mockWithIncludes(name, r, include) : null;
		}),
		count: jest.fn(async ({ where }: Row = {}) => rows().filter((r) => mockMatches(r, where)).length),
		create: jest.fn(async ({ data, include }: Row) => {
			const row = { id: mockId(), createdAt: now(), updatedAt: now(), ...(MOCK_DEFAULTS[name]?.() ?? {}), ...data };
			rows().push(row);
			return mockWithIncludes(name, row, include);
		}),
		createMany: jest.fn(async ({ data }: Row) => {
			let count = 0;
			for (const d of data as Row[]) {
				const dup = rows().some((r) => r.programmeId === d.programmeId && r.personKey === d.personKey && r.completedOn.getTime() === d.completedOn.getTime());
				if (dup) continue;
				rows().push({ id: mockId(), createdAt: now(), ...(MOCK_DEFAULTS[name]?.() ?? {}), ...d });
				count += 1;
			}
			return { count };
		}),
		update: jest.fn(async ({ where, data, include }: Row) => {
			const r = rows().find((x) => mockMatches(x, where));
			if (!r) throw new Error("not found");
			Object.assign(r, data, { updatedAt: now() });
			return mockWithIncludes(name, r, include);
		}),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const hit = rows().filter((r) => mockMatches(r, where));
			for (const r of hit) Object.assign(r, data);
			return { count: hit.length };
		}),
		upsert: jest.fn(async ({ where, create, update }: Row) => {
			const found = rows().find((r) => mockMatches(r, where));
			if (found) return Object.assign(found, update, { updatedAt: now() });
			const row = { id: mockId(), createdAt: now(), updatedAt: now(), ...(MOCK_DEFAULTS[name]?.() ?? {}), ...create };
			rows().push(row);
			return row;
		}),
		deleteMany: jest.fn(async ({ where }: Row) => {
			const before = rows().length;
			const gone = rows().filter((r) => mockMatches(r, where)).map((r) => r.id);
			mockStore[name] = rows().filter((r) => !mockMatches(r, where));
			if (name === "aisProgramDocument") mockStore.aisProgramDocumentEvent = (mockStore.aisProgramDocumentEvent ?? []).filter((e) => !gone.includes(e.documentId));
			if (name === "aisTrainingProgramme") mockStore.aisTrainingCompletion = (mockStore.aisTrainingCompletion ?? []).filter((c) => !gone.includes(c.programmeId));
			return { count: before - mockStore[name].length };
		}),
		groupBy: jest.fn(async ({ by, where }: Row) => {
			const groups = new Map<string, Row[]>();
			for (const r of rows().filter((x) => mockMatches(x, where))) {
				const key = (by as string[]).map((b) => r[b]).join("|");
				groups.set(key, [...(groups.get(key) ?? []), r]);
			}
			return Array.from(groups.values()).map((list) => {
				const pick = (field: string, fn: (a: number, b: number) => number) => list.map((r) => r[field]).reduce((a: Date, b: Date) => (fn(a.getTime(), b.getTime()) <= 0 ? a : b));
				return {
					...Object.fromEntries((by as string[]).map((b) => [b, list[0][b]])),
					_count: { _all: list.length },
					_min: { completedOn: list[0].completedOn ? pick("completedOn", (a, b) => a - b) : null, createdAt: pick("createdAt", (a, b) => a - b) },
					_max: { completedOn: list[0].completedOn ? pick("completedOn", (a, b) => b - a) : null },
				};
			});
		}),
	};
}
const mockDb: Record<string, any> = Object.fromEntries(
	[
		"naicFilingProfile",
		"aisProgramDocument",
		"aisProgramDocumentEvent",
		"aisCommittee",
		"aisProgramPerson",
		"aisTrainingProgramme",
		"aisTrainingCompletion",
		"naicExhibitBAnswer",
		"managementReview",
		"internalAudit",
		"complianceFinding",
		"aiIntakeRequest",
		"impactAssessment",
	].map((name) => [name, mockModel(name)])
);
mockDb.$transaction = jest.fn(async (arg: unknown) => (typeof arg === "function" ? (arg as (tx: unknown) => unknown)(mockDb) : Promise.all(arg as Promise<unknown>[])));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));

let principal: unknown = null;
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => principal),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "u-admin", organisationId: "org-1" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/status", () => ({
	licenseRequired: jest.fn(() => false),
	licenseAllowsChange: jest.fn(async () => ({ allowed: true })),
}));
jest.mock("@/lib/platform/governance/ais-program/prefill", () => ({
	...jest.requireActual("@/lib/platform/governance/ais-program/prefill"),
	loadProgramFacts: jest.fn(async () => mockFacts),
}));
let mockFacts: unknown = null;

import { GET as OVERVIEW } from "@/app/api/governance/ais-program/route";
import { GET as PROFILE_GET, PUT as PROFILE_PUT } from "@/app/api/governance/ais-program/filing-profile/route";
import { POST as DOC_POST } from "@/app/api/governance/ais-program/documents/route";
import { DELETE as DOC_DELETE, GET as DOC_GET, PATCH as DOC_PATCH } from "@/app/api/governance/ais-program/documents/[id]/route";
import { POST as COMMITTEE_POST } from "@/app/api/governance/ais-program/committees/route";
import { DELETE as COMMITTEE_DELETE, PATCH as COMMITTEE_PATCH } from "@/app/api/governance/ais-program/committees/[id]/route";
import { POST as REVIEW_LINK } from "@/app/api/governance/ais-program/committees/[id]/reviews/route";
import { POST as PERSON_POST } from "@/app/api/governance/ais-program/people/route";
import { DELETE as PERSON_DELETE, PATCH as PERSON_PATCH } from "@/app/api/governance/ais-program/people/[id]/route";
import { POST as TRAINING_POST } from "@/app/api/governance/ais-program/training/route";
import { PATCH as TRAINING_PATCH } from "@/app/api/governance/ais-program/training/[id]/route";
import { DELETE as IMPORT_UNDO, POST as IMPORT } from "@/app/api/governance/ais-program/training/[id]/completions/route";
import { GET as EXHIBIT_GET, PUT as EXHIBIT_PUT } from "@/app/api/governance/ais-program/exhibit-b/route";
import { GET as EXPORT } from "@/app/api/governance/ais-program/exhibit-b/export/route";
import { writeAuditEvent } from "@/lib/audit/record";
import { readAisProgram, readExhibitBAnswers, readFilingProfile } from "@/lib/platform/governance/ais-program";

const READ = ["compliance.read"];
const MANAGE = ["compliance.read", "compliance.soa.manage"];
const REVIEWS = ["compliance.read", "compliance.reviews.manage"];

const as = (permissions: string[], organisationId: string | undefined = "org-1", userId = "u-admin") => {
	principal = { kind: "user", userId, organisationId, roleKey: "custom", permissions: new Set(permissions) };
};
const req = (path: string, method = "GET", body?: unknown, raw?: string) =>
	new Request(`http://localhost/api/governance/ais-program${path}`, {
		method,
		headers: { "content-type": "application/json" },
		body: method === "GET" ? undefined : raw ?? (body === undefined ? undefined : JSON.stringify(body)),
	});
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const json = async (res: Response) => (await res.json()) as Row;
const actions = () => (writeAuditEvent as jest.Mock).mock.calls.map(([r]) => r.action);

async function newDocument(body: Row = {}) {
	as(MANAGE);
	const res = await DOC_POST(req("/documents", "POST", { kind: "program", title: "AI Systems Program", version: "1.0", ...body }));
	return { res, body: await json(res) };
}

beforeEach(() => {
	jest.clearAllMocks();
	for (const key of Object.keys(mockStore)) delete mockStore[key];
	mockFacts = null;
	mockStore.managementReview = [
		{ id: "r".repeat(25), databaseConfigId: "cfg-1", title: "Q3 review", meetingDate: new Date("2026-09-15T00:00:00Z"), status: "held", aisCommitteeId: null },
		{ id: "s".repeat(25), databaseConfigId: "cfg-2", title: "Other org review", meetingDate: new Date("2026-09-15T00:00:00Z"), status: "held", aisCommitteeId: null },
	];
	mockStore.complianceFinding = [
		{ id: "f".repeat(25), databaseConfigId: "cfg-1" },
		{ id: "g".repeat(25), databaseConfigId: "cfg-2" },
	];
});

describe("access", () => {
	it("needs a signed-in caller in an organization, and the read permission to read", async () => {
		principal = null;
		expect((await OVERVIEW(req(""))).status).toBe(401);
		as([], "org-1");
		expect((await OVERVIEW(req(""))).status).toBe(403);
		as(READ);
		const res = await OVERVIEW(req(""));
		expect(res.status).toBe(200);
		expect((await json(res)).data).toMatchObject({ canManage: false, canLinkReviews: false, documents: [], reviews: [] });
	});

	it("refuses every change to a role that may only read, and records the refusal", async () => {
		as(READ);
		expect((await PROFILE_PUT(req("/filing-profile", "PUT", { companyLegalName: "Acme" }))).status).toBe(403);
		expect((await DOC_POST(req("/documents", "POST", { kind: "program", title: "x", version: "1" }))).status).toBe(403);
		expect((await COMMITTEE_POST(req("/committees", "POST", { name: "x" }))).status).toBe(403);
		expect((await PERSON_POST(req("/people", "POST", { kind: "sme", name: "x" }))).status).toBe(403);
		expect((await TRAINING_POST(req("/training", "POST", { title: "x" }))).status).toBe(403);
		expect((await EXHIBIT_PUT(req("/exhibit-b", "PUT", { form: "checklist", itemId: "1", text: "x" }))).status).toBe(403);
		expect(mockStore.aisProgramDocument ?? []).toHaveLength(0);
		expect(actions()).toContain("governance.ais-program.documents.create");
	});

	it("answers malformed JSON with 400 on every mutation", async () => {
		as([...MANAGE, "compliance.reviews.manage"]);
		const id = "c".repeat(25);
		const bad = "{not json";
		expect((await PROFILE_PUT(req("/filing-profile", "PUT", undefined, bad))).status).toBe(400);
		expect((await DOC_POST(req("/documents", "POST", undefined, bad))).status).toBe(400);
		expect((await DOC_PATCH(req(`/documents/${id}`, "PATCH", undefined, bad), ctx(id))).status).toBe(400);
		expect((await COMMITTEE_POST(req("/committees", "POST", undefined, bad))).status).toBe(400);
		expect((await COMMITTEE_PATCH(req(`/committees/${id}`, "PATCH", undefined, bad), ctx(id))).status).toBe(400);
		expect((await REVIEW_LINK(req(`/committees/${id}/reviews`, "POST", undefined, bad), ctx(id))).status).toBe(400);
		expect((await PERSON_POST(req("/people", "POST", undefined, "[1]"))).status).toBe(400);
		expect((await PERSON_PATCH(req(`/people/${id}`, "PATCH", undefined, bad), ctx(id))).status).toBe(400);
		expect((await TRAINING_POST(req("/training", "POST", undefined, bad))).status).toBe(400);
		expect((await TRAINING_PATCH(req(`/training/${id}`, "PATCH", undefined, bad), ctx(id))).status).toBe(400);
		expect((await IMPORT(req(`/training/${id}/completions`, "POST", undefined, bad), ctx(id))).status).toBe(400);
		expect((await EXHIBIT_PUT(req("/exhibit-b", "PUT", undefined, bad))).status).toBe(400);
	});

	it("refuses ids that are not record ids before reading anything", async () => {
		as(MANAGE);
		expect((await DOC_GET(req("/documents/..%2Fx"), ctx("../x"))).status).toBe(400);
		expect((await DOC_DELETE(req("/documents/x", "DELETE"), ctx("x"))).status).toBe(400);
		expect((await COMMITTEE_DELETE(req("/committees/x", "DELETE"), ctx("x"))).status).toBe(400);
		expect((await PERSON_DELETE(req("/people/x", "DELETE"), ctx("x"))).status).toBe(400);
		expect(mockDb.aisProgramDocument.findFirst).not.toHaveBeenCalled();
	});
});

describe("filing profile", () => {
	it("saves once for the organization, validates codes, and is read back by the exporter's read function", async () => {
		as(MANAGE);
		expect((await PROFILE_PUT(req("/filing-profile", "PUT", { naicCompanyCode: "12a45" }))).status).toBe(400);
		const res = await PROFILE_PUT(req("/filing-profile", "PUT", { companyLegalName: "Acme Mutual", naicCompanyCode: "12345", contactEmail: "pat@acme.com" }));
		expect(res.status).toBe(200);
		expect((await json(res)).data.changed).toEqual(["companyLegalName", "naicCompanyCode", "contactEmail"]);
		expect(await readFilingProfile("org-1")).toMatchObject({ companyLegalName: "Acme Mutual", naicCompanyCode: "12345" });
		expect(await readFilingProfile("org-2")).toBeNull();
		as(READ, "org-2");
		expect((await json(await PROFILE_GET(req("/filing-profile")))).data.profile).toBeNull();
	});
});

describe("program documents", () => {
	it("adopts a draft, supersedes the version before on the next adoption, and keeps the approval history", async () => {
		const first = await newDocument({ reviewFrequencyMonths: 12 });
		expect(first.res.status).toBe(201);
		const id1 = first.body.data.document.id;
		expect(first.body.data.document.seriesId).toBe(id1);

		const adopt = (id: string, extra: Row = {}) => DOC_PATCH(req(`/documents/${id}`, "PATCH", { action: "adopt", adoptedOn: "2026-03-01", approvedByBody: "board", approvedByName: "Board of Directors", ...extra }), ctx(id));
		const adopted = await json(await adopt(id1));
		expect(adopted.data.document).toMatchObject({ status: "adopted", adoptedOn: "2026-03-01", nextReviewOn: "2027-03-01", approvedByBody: "board" });
		expect(actions()).toContain("ais_program.document.adopt");

		// An adopted version's identity is what was approved.
		expect((await DOC_PATCH(req(`/documents/${id1}`, "PATCH", { title: "Changed" }), ctx(id1))).status).toBe(409);
		expect((await DOC_PATCH(req(`/documents/${id1}`, "PATCH", { location: "https://dms/ais" }), ctx(id1))).status).toBe(200);
		expect((await DOC_DELETE(req(`/documents/${id1}`, "DELETE"), ctx(id1))).status).toBe(409);

		const second = await newDocument({ seriesId: id1, version: "2.0" });
		expect(second.res.status).toBe(201);
		const id2 = second.body.data.document.id;
		expect(second.body.data.document.seriesId).toBe(id1);
		// One draft per document at a time; the same type as before.
		expect((await newDocument({ seriesId: id1, version: "3.0" })).res.status).toBe(409);
		expect((await newDocument({ seriesId: id1, kind: "model_risk" })).res.status).toBe(400);

		// A committee approval needs the committee, and it must be this organisation's.
		expect((await adopt(id2, { approvedByBody: "committee" })).status).toBe(400);
		expect((await adopt(id2, { approvedByBody: "committee", approvedByCommitteeId: "z".repeat(25) })).status).toBe(404);
		expect((await adopt(id2, { adoptedOn: "2999-01-01" })).status).toBe(400);
		const res2 = await json(await adopt(id2, { adoptedOn: "2026-09-01" }));
		expect(res2.data.superseded).toEqual([id1]);

		const program = await readAisProgram("org-1");
		expect(program.current.map((d) => d.id)).toEqual([id2]);
		const old = program.documents.find((d) => d.id === id1)!;
		expect(old.status).toBe("superseded");
		expect(old.events?.map((e) => e.action)).toEqual(["created", "adopted", "updated", "superseded"]);

		const reviewed = await json(await DOC_PATCH(req(`/documents/${id2}`, "PATCH", { action: "record_review", reviewedOn: "2026-10-01" }), ctx(id2)));
		expect(reviewed.data.document).toMatchObject({ lastReviewedOn: "2026-10-01", nextReviewOn: "2027-10-01" });
		expect((await DOC_PATCH(req(`/documents/${id1}`, "PATCH", { action: "retire" }), ctx(id1))).status).toBe(409);
	});

	it("deletes only drafts, and never finds another organization's document", async () => {
		const { body } = await newDocument();
		const id = body.data.document.id;
		as(MANAGE, "org-2");
		expect((await DOC_GET(req(`/documents/${id}`), ctx(id))).status).toBe(404);
		expect((await DOC_PATCH(req(`/documents/${id}`, "PATCH", { title: "Hijack" }), ctx(id))).status).toBe(404);
		expect((await DOC_DELETE(req(`/documents/${id}`, "DELETE"), ctx(id))).status).toBe(404);
		// One draft per document: the org's own second draft is refused, another organisation's attempt is not found.
		expect((await newDocument({ seriesId: id })).res.status).toBe(409);
		as(MANAGE, "org-2");
		const cross = await DOC_POST(req("/documents", "POST", { kind: "program", title: "x", version: "1", seriesId: id }));
		expect(cross.status).toBe(404);
		as(MANAGE);
		expect((await DOC_DELETE(req(`/documents/${id}`, "DELETE"), ctx(id))).status).toBe(200);
		expect(mockStore.aisProgramDocument.some((d) => d.id === id)).toBe(false);
	});
});

describe("governance", () => {
	it("records a committee, links a management review of the organization only, and unlinks it", async () => {
		as(MANAGE);
		const created = await json(await COMMITTEE_POST(req("/committees", "POST", { name: "AI Governance Committee", boardReporting: "quarterly", lastBoardReportOn: "2026-09-30", members: [{ name: "Ann", role: "chair" }] })));
		const id = created.data.committee.id;
		expect(created.data.committee).toMatchObject({ nextBoardReportDue: "2026-12-30", members: [{ name: "Ann", title: "", role: "chair" }] });

		// Linking changes a review: it needs the reviews permission.
		expect((await REVIEW_LINK(req(`/committees/${id}/reviews`, "POST", { reviewId: "r".repeat(25) }), ctx(id))).status).toBe(403);
		as(REVIEWS);
		expect((await REVIEW_LINK(req(`/committees/${id}/reviews`, "POST", { reviewId: "s".repeat(25) }), ctx(id))).status).toBe(404);
		const linked = await json(await REVIEW_LINK(req(`/committees/${id}/reviews`, "POST", { reviewId: "r".repeat(25) }), ctx(id)));
		expect(linked.data.committee.reviews.map((r: Row) => r.id)).toEqual(["r".repeat(25)]);
		expect(mockStore.managementReview[1].aisCommitteeId).toBeNull();

		as(REVIEWS, "org-2");
		expect((await REVIEW_LINK(req(`/committees/${id}/reviews`, "POST", { reviewId: "s".repeat(25) }), ctx(id))).status).toBe(404);
		as(REVIEWS);
		const unlinked = await json(await REVIEW_LINK(req(`/committees/${id}/reviews`, "POST", { reviewId: "r".repeat(25), linked: false }), ctx(id)));
		expect(unlinked.data.committee.reviews).toEqual([]);
	});

	it("keeps accountable roles and subject-matter experts, and unlinks them when their committee goes", async () => {
		as(MANAGE);
		const c = await json(await COMMITTEE_POST(req("/committees", "POST", { name: "Board" })));
		const committeeId = c.data.committee.id;
		expect((await PERSON_POST(req("/people", "POST", { kind: "sme", name: "Dana", committeeId: "z".repeat(25) }))).status).toBe(404);
		const p = await json(await PERSON_POST(req("/people", "POST", { kind: "sme", name: "Dana Chu", title: "Head of Model Risk", area: "Validation", contact: "dana@acme.com", committeeId })));
		await PERSON_POST(req("/people", "POST", { kind: "accountable_role", name: "Chief Risk Officer" }));
		expect((await COMMITTEE_DELETE(req(`/committees/${committeeId}`, "DELETE"), ctx(committeeId))).status).toBe(200);
		const program = await readAisProgram("org-1");
		expect(program.subjectMatterExperts).toMatchObject([{ id: p.data.person.id, committeeId: null }]);
		expect(program.accountableRoles).toHaveLength(1);
		as(MANAGE, "org-2");
		expect((await PERSON_DELETE(req(`/people/${p.data.person.id}`, "DELETE"), ctx(p.data.person.id))).status).toBe(404);
	});
});

describe("training", () => {
	it("imports completions from CSV, skips what is already recorded, reports bad rows, and undoes an import", async () => {
		as(MANAGE);
		const t = await json(await TRAINING_POST(req("/training", "POST", { title: "AI use basics", audience: "All staff", frequencyMonths: 12, prohibitedPracticesRef: "AI Use Policy §4, p. 7" })));
		const id = t.data.programme.id;
		const csv = "name,email,completed\nAnn Lee,ann@acme.com,2026-01-10\nBo,,2026-01-11\nCy,,never\n";
		expect((await IMPORT(req(`/training/${id}/completions`, "POST", { rows: [] }), ctx(id))).status).toBe(400);
		const first = await json(await IMPORT(req(`/training/${id}/completions`, "POST", { csv }), ctx(id)));
		expect(first.data).toMatchObject({ imported: 2, alreadyRecorded: 0, problemCount: 1, problems: [{ line: 4 }] });
		expect(first.data.programme).toMatchObject({ people: 2, completions: 2, lastCompletedOn: "2026-01-11" });
		const again = await json(await IMPORT(req(`/training/${id}/completions`, "POST", { csv }), ctx(id)));
		expect(again.data).toMatchObject({ imported: 0, alreadyRecorded: 2 });
		// The audit record carries counts, not the people.
		const audit = (writeAuditEvent as jest.Mock).mock.calls.map(([r]) => r).find((r) => r.action === "ais_program.training.import");
		expect(JSON.stringify(audit)).not.toContain("ann@acme.com");

		as(MANAGE, "org-2");
		expect((await IMPORT(req(`/training/${id}/completions`, "POST", { csv }), ctx(id))).status).toBe(404);
		as(MANAGE);
		expect((await IMPORT_UNDO(req(`/training/${id}/completions?batch=nope`, "DELETE"), ctx(id))).status).toBe(400);
		const undo = await IMPORT_UNDO(req(`/training/${id}/completions?batch=${first.data.batchId}`, "DELETE"), ctx(id));
		expect((await json(undo)).data.deleted).toBe(2);
		expect(mockStore.aisTrainingCompletion).toHaveLength(0);
	});
});

describe("Exhibit B", () => {
	it("lists every item with its status, and suggestions only for a role that may answer", async () => {
		as(READ);
		const read = await json(await EXHIBIT_GET(req("/exhibit-b?form=narrative")));
		expect(read.data.items[0]).toMatchObject({ id: "N1", status: "missing", suggestion: null });
		expect(read.data.summary.missing).toBe(read.data.summary.total);
		expect((await EXHIBIT_GET(req("/exhibit-b?form=other"))).status).toBe(400);
		const { loadProgramFacts } = jest.requireMock("@/lib/platform/governance/ais-program/prefill");
		expect(loadProgramFacts).not.toHaveBeenCalled();
	});

	it("saves an answer that points only at the organization's own documents and records", async () => {
		const { body } = await newDocument();
		const docId = body.data.document.id;
		as(MANAGE);
		const put = (b: Row) => EXHIBIT_PUT(req("/exhibit-b", "PUT", { form: "checklist", itemId: "3l", ...b }));
		expect((await put({ evidenceRefs: [{ kind: "finding", ref: "g".repeat(25) }] })).status).toBe(404);
		expect((await put({ documentRefs: [{ documentId: "z".repeat(25) }] })).status).toBe(404);
		const saved = await json(await put({ documentRefs: [{ documentId: docId, section: "§4", page: "7" }], evidenceRefs: [{ kind: "finding", ref: "f".repeat(25) }, { kind: "training" }], text: "Draft", draft: true }));
		expect(saved.data.status).toBe("answered");
		const view = await readExhibitBAnswers("org-1", "checklist");
		expect(view.items.find((i) => i.id === "3l")?.answer).toMatchObject({ draft: true, text: "Draft" });
		expect((await readExhibitBAnswers("org-2", "checklist")).items.find((i) => i.id === "3l")?.status).toBe("missing");
		// Another organisation cannot point at this one's document.
		as(MANAGE, "org-2");
		expect((await put({ documentRefs: [{ documentId: docId, page: "1" }] })).status).toBe(404);
	});

	it("exports the form in every format, under the filing profile's header, and records the access", async () => {
		as(MANAGE);
		await PROFILE_PUT(req("/filing-profile", "PUT", { companyLegalName: "Acme Mutual", naicCompanyCode: "12345" }));
		await EXHIBIT_PUT(req("/exhibit-b", "PUT", { form: "checklist", itemId: "1", text: "Yes." }));
		as(READ);
		expect((await EXPORT(req("/exhibit-b/export?form=checklist&format=docx"))).status).toBe(400);
		const csv = await EXPORT(req("/exhibit-b/export?form=checklist&format=csv"));
		expect(csv.headers.get("Content-Type")).toContain("text/csv");
		expect(await csv.text()).toContain("Yes.");
		const html = await (await EXPORT(req("/exhibit-b/export?form=checklist&format=html"))).text();
		expect(html).toContain("Acme Mutual");
		expect(html).toContain("Exhibit B: (Checklist) AIS Program");
		const jsonFile = JSON.parse(await (await EXPORT(req("/exhibit-b/export?form=narrative&format=json"))).text());
		expect(jsonFile.form).toBe("narrative");
		const pdf = await EXPORT(req("/exhibit-b/export?form=checklist&format=pdf"));
		expect(pdf.headers.get("Content-Type")).toBe("application/pdf");
		// The test environment's Response serialises a Buffer body as JSON; the bytes are inside it.
		const raw = await pdf.text();
		const bytes = raw.startsWith("%PDF") ? Buffer.from(raw, "latin1") : Buffer.from(JSON.parse(raw).data);
		expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
		expect(pdf.headers.get("Content-Disposition")).toMatch(/naic-exhibit-b-checklist_\d{4}-\d{2}-\d{2}\.pdf/);
		expect(actions()).toContain("ais_program.exhibit_b.export");
	});
});
