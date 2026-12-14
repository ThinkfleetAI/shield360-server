/**
 * @jest-environment node
 *
 * SHIELD: internal audits and management reviews in the evidence package:
 * internal-audits.json/csv and management-reviews.json/csv are listed and
 * hashed in the manifest, filtered to the period, with a leading = + - @
 * defused in the CSVs; report.html has a section for each and escapes what
 * people typed.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { assemblePackage, type AssembledPackage, type EvidenceContext } from "@/lib/platform/governance/evidence-package/build";
import { auditsInPeriod, internalAuditsCsv, managementReviewsCsv, reviewsInPeriod, type EvidenceAudit, type EvidenceReview } from "@/lib/platform/governance/management-system/evidence";
import { emptyConclusionCounts } from "@/lib/platform/governance/management-system/types";
import { zipBuffer } from "@/lib/platform/governance/evidence-package/zip";
import { fakeEvidence, unzip } from "../../../../../../test-support/evidence-package";

const NOW = new Date("2026-10-10T12:00:00.000Z");
const ctx: EvidenceContext = { tenantId: "cfg_a", organisationId: "org_a", userId: "user_a", environment: { projectId: "proj_a", name: "production", projectName: "Payments" } };
const query = { framework: "iso_42001" as const, from: "2026-07-01", to: "2026-09-29" };

const audit = (patch: Partial<EvidenceAudit> = {}): EvidenceAudit => ({
	id: "caudit000000000000000001",
	title: "=HYPERLINK(\"http://x\") <script>alert(1)</script>",
	framework: "iso_42001",
	controlIds: ["A.2.2", "A.6.2.7"],
	scope: "Approvals",
	criteria: "ISO/IEC 42001",
	plannedDate: "2026-08-01",
	leadAuditorUserId: "user_lead",
	leadAuditorName: "",
	independenceConflicts: [],
	independenceOverrideReason: "",
	status: "reported",
	summary: "+1 major nonconformity",
	startedAt: "2026-08-01T09:00:00.000Z",
	startedByUserId: "user_lead",
	reportedAt: "2026-08-20T09:00:00.000Z",
	reportedByUserId: "user_lead",
	createdByUserId: "user_a",
	createdAt: "2026-07-01T00:00:00.000Z",
	updatedAt: "2026-08-20T09:00:00.000Z",
	overdue: false,
	controlsInScope: 2,
	conclusionCounts: { ...emptyConclusionCounts(), conforms: 1, major_nc: 1 },
	controls: [
		{ controlId: "A.2.2", title: "AI policy" },
		{ controlId: "A.6.2.7", title: "Technical documentation" },
	],
	conclusions: [
		{ controlId: "A.2.2", conclusion: "conforms", note: "", findingId: null, updatedAt: "2026-08-10T00:00:00.000Z" },
		{ controlId: "A.6.2.7", conclusion: "major_nc", note: "-missing records", findingId: "cfinding000000000000000001", updatedAt: "2026-08-10T00:00:00.000Z" },
	],
	...patch,
});

const review = (patch: Partial<EvidenceReview> = {}): EvidenceReview => ({
	id: "creview000000000000000001",
	title: "2026 management review",
	periodFrom: "2025-09-01",
	periodTo: "2026-08-31",
	meetingDate: "2026-09-15",
	attendeeUserIds: ["user_a", "user_b"],
	externalAttendees: ["@Board chair"],
	status: "signed_off",
	issuesChanges: "",
	interestedParties: "",
	improvementOpportunities: "",
	heldAt: "2026-09-15T10:00:00.000Z",
	heldByUserId: "user_a",
	signedOffAt: "2026-09-16T10:00:00.000Z",
	signedOffByUserId: "user_a",
	createdByUserId: "user_a",
	createdAt: "2026-09-01T00:00:00.000Z",
	updatedAt: "2026-09-16T10:00:00.000Z",
	actionCounts: { total: 1, open: 1, done: 0, cancelled: 0, overdue: 0 },
	actions: [{ id: "caction000000000000000001", category: "resources", description: "Fund a second auditor", owner: "CFO", dueDate: "2026-12-31", status: "open", findingId: null, completedAt: null, overdue: false, createdAt: "2026-09-15T10:00:00.000Z", updatedAt: "2026-09-15T10:00:00.000Z" }],
	inputPack: null,
	...patch,
});

describe("the evidence package", () => {
	const evidence = { ...fakeEvidence(), internalAudits: [audit()], managementReviews: [review()] };
	let pkg: AssembledPackage;
	let files: Map<string, Buffer>;
	beforeAll(async () => {
		pkg = await assemblePackage(ctx, query, evidence as never, null, NOW, "evp_test0002");
		files = unzip(zipBuffer(pkg.entries, NOW));
	});
	const text = (path: string) => Buffer.from(files.get(path)!).toString("utf8");

	it("lists and hashes the internal audit and management review files", () => {
		const listed = pkg.manifest.files.map((f) => f.path);
		for (const path of ["internal-audits.json", "internal-audits.csv", "management-reviews.json", "management-reviews.csv"]) {
			expect(listed).toContain(path);
			expect(files.has(path)).toBe(true);
		}
		expect(JSON.parse(text("internal-audits.json"))).toEqual({ period: { from: "2026-07-01", to: "2026-09-29" }, audits: [expect.objectContaining({ id: "caudit000000000000000001", conclusions: expect.any(Array) })] });
		expect(JSON.parse(text("management-reviews.json")).reviews[0]).toEqual(expect.objectContaining({ id: "creview000000000000000001", actions: [expect.objectContaining({ description: "Fund a second auditor" })] }));
		expect(text("README.txt")).toContain("internal-audits.csv");
	});

	it("defuses spreadsheet formulas in the CSVs", () => {
		const audits = text("internal-audits.csv");
		expect(audits.split("\r\n")).toHaveLength(4);
		expect(audits).toContain(`"'=HYPERLINK(""http://x"") <script>alert(1)</script>"`);
		expect(audits).toContain("'+1 major nonconformity");
		expect(audits).toContain("'-missing records");
		expect(audits).not.toMatch(/(^|,)=HYPERLINK/m);
		expect(text("management-reviews.csv")).toContain("'@Board chair");
	});

	it("has a section for each in report.html, escaping what people typed", () => {
		const html = text("report.html");
		expect(html).toContain("Internal audits");
		expect(html).toContain("Management reviews");
		expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(html).not.toContain("<script>alert(1)</script>");
		expect(html).toContain("2026 management review");
	});
});

describe("the period", () => {
	it("takes audits planned or reported in it, and reviews that met in it", () => {
		const audits = [
			audit({ id: "a1", plannedDate: "2026-06-01", reportedAt: "2026-07-02T00:00:00.000Z" }),
			audit({ id: "a2", plannedDate: "2026-09-29", reportedAt: null }),
			audit({ id: "a3", plannedDate: "2026-06-01", reportedAt: "2026-06-30T00:00:00.000Z" }),
			audit({ id: "a4", plannedDate: "2026-09-30", reportedAt: null }),
		];
		expect(auditsInPeriod(audits, query.from, query.to).map((a) => a.id)).toEqual(["a1", "a2"]);
		const reviews = [review({ id: "r1", meetingDate: "2026-07-01" }), review({ id: "r2", meetingDate: "2026-09-30" })];
		expect(reviewsInPeriod(reviews, query.from, query.to).map((r) => r.id)).toEqual(["r1"]);
	});

	it("still writes a row for an audit or review with nothing under it", () => {
		expect(internalAuditsCsv([audit({ controls: [], conclusions: [] })]).split("\r\n")).toHaveLength(3);
		expect(managementReviewsCsv([review({ actions: [] })]).split("\r\n")).toHaveLength(3);
	});
});
