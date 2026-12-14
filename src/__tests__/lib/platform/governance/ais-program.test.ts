/**
 * @jest-environment node
 *
 * SHIELD: NAIC AIS Program — the pure parts: Exhibit B's items in the
 * Supplement's order and words, how an answer's status is worked out, the
 * input parsers, the training CSV import, the drafts Shield360 writes from
 * the organisation's settings, and the exports (report model, CSV, JSON).
 */
import getMessage from "@/constants/messages";
import {
	CHECKLIST_ITEMS,
	NARRATIVE_ITEMS,
	answerStatus,
	itemText,
	storedEvidenceRefs,
	summarise,
} from "@/lib/platform/governance/ais-program/exhibit-b";
import { exhibitBCsv, exhibitBJson, exhibitBReport, headerDetails, type ExhibitBExport } from "@/lib/platform/governance/ais-program/export";
import { parseAnswer, parseCommittee, parseDocumentCreate, parseDocumentStep, parseFilingProfile, parsePerson, parseProgramme } from "@/lib/platform/governance/ais-program/input";
import { currentDocuments, draftText, suggestionsFor, type ProgramFacts } from "@/lib/platform/governance/ais-program/prefill";
import { completionDay, csvRecords, parseCompletionsCsv } from "@/lib/platform/governance/ais-program/training-import";
import { addMonths, nextBoardReport, reviewState, type DocumentView } from "@/lib/platform/governance/ais-program/types";

const ID = "c".repeat(25);
const ID2 = "d".repeat(25);

describe("Exhibit B items", () => {
	it("lists the Checklist's items 1, 2, 2a–2c and 3a–3p in order, with 3 as a heading", () => {
		expect(CHECKLIST_ITEMS.map((i) => i.id)).toEqual(["1", "2", "2a", "2b", "2c", "3", ..."abcdefghijklmnop".split("").map((c) => `3${c}`)]);
		expect(CHECKLIST_ITEMS.filter((i) => i.heading).map((i) => i.id)).toEqual(["3"]);
	});

	it("carries the Supplement's words for every item of both forms", () => {
		for (const item of CHECKLIST_ITEMS) expect(itemText("checklist", item.id)).not.toBe("");
		for (const item of NARRATIVE_ITEMS) expect(itemText("narrative", item.id)).not.toBe("");
		expect(itemText("checklist", "3j")).toBe("Considers consumer complaints resulting from AI Systems and whether they are identified, tracked, and addressed");
		expect(itemText("checklist", "3d")).toBe("Determined “materiality” and what threshold was used for assessing AI Systems risk and determined the company’s risk assessment processes for its use of AI Systems.");
		expect(itemText("narrative", "N18a")).toBe("Discover unsanctioned AI use");
		expect(itemText("narrative", "N18b")).toBe("Prevent nonpublic personal information from entering unapproved AI models");
		expect(itemText("narrative", "N18c")).toBe("Govern enterprise assistants that have AI capabilities and support many low- and medium-risk uses");
		expect(itemText("narrative", "N18d")).toBe("Decide when a general-purpose tool with AI capabilities becomes a high-risk use because of the workflow in which it is deployed.");
		expect(itemText("narrative", "N6")).toContain("Please include a detailed list of subject matter experts");
	});

	it("gives every sub-item a parent that comes before it", () => {
		for (const list of [CHECKLIST_ITEMS, NARRATIVE_ITEMS]) {
			list.forEach((item, i) => {
				if (item.parent) expect(list.slice(0, i).some((p) => p.id === item.parent)).toBe(true);
			});
		}
	});
});

describe("answerStatus", () => {
	const base = { documentRefs: [], evidenceRefs: [], text: "", draft: false };
	it("is missing with nothing, partial with evidence only, a bare document or a draft, answered otherwise", () => {
		expect(answerStatus(null)).toBe("missing");
		expect(answerStatus(base)).toBe("missing");
		expect(answerStatus({ ...base, evidenceRefs: [{ kind: "controls", ref: "", label: "" }] })).toBe("partial");
		expect(answerStatus({ ...base, documentRefs: [{ documentId: ID, section: "", page: "" }] })).toBe("partial");
		expect(answerStatus({ ...base, text: "Drafted", draft: true })).toBe("partial");
		expect(answerStatus({ ...base, text: "Confirmed" })).toBe("answered");
		expect(answerStatus({ ...base, documentRefs: [{ documentId: ID, section: "", page: "7" }] })).toBe("answered");
		expect(summarise(["answered", "partial", "missing", "missing"])).toEqual({ answered: 1, partial: 1, missing: 2, total: 4 });
	});

	it("drops stored evidence of a kind it does not know", () => {
		expect(storedEvidenceRefs([{ kind: "controls", ref: "" }, { kind: "nope", ref: "x" }, null])).toEqual([{ kind: "controls", ref: "", label: "" }]);
	});
});

describe("dates", () => {
	it("adds months clamped to the month's end, and works out review and board-report states", () => {
		expect(addMonths(new Date("2026-01-31T00:00:00Z"), 1).toISOString().slice(0, 10)).toBe("2026-02-28");
		const now = new Date("2026-10-28T12:00:00Z");
		expect(reviewState("adopted", new Date("2026-10-27T00:00:00Z"), now)).toBe("overdue");
		expect(reviewState("adopted", new Date("2026-11-10T00:00:00Z"), now)).toBe("due_soon");
		expect(reviewState("adopted", new Date("2027-06-01T00:00:00Z"), now)).toBe("ok");
		expect(reviewState("draft", new Date("2026-10-01T00:00:00Z"), now)).toBeNull();
		expect(nextBoardReport("quarterly", new Date("2026-09-30T00:00:00Z"))?.toISOString().slice(0, 10)).toBe("2026-12-30");
		expect(nextBoardReport("as_needed", new Date("2026-09-30T00:00:00Z"))).toBeNull();
	});
});

describe("input parsers", () => {
	it("reads a filing profile and refuses codes that are not digits and a bad email", () => {
		expect(parseFilingProfile({ companyLegalName: " Acme Mutual ", naicCompanyCode: "12345" })).toEqual([null, { companyLegalName: "Acme Mutual", naicCompanyCode: "12345" }]);
		expect(parseFilingProfile({ naicCompanyCode: "12-345" })[0]).toMatch(/digits/);
		expect(parseFilingProfile({ contactEmail: "not an email" })[0]).toMatch(/not valid/);
		expect(parseFilingProfile([])[0]).toBe(getMessage().MALFORMED_INPUTS);
	});

	it("needs a document's type, title and version, and reads its sections", () => {
		expect(parseDocumentCreate({ title: "x", version: "1" })[0]).toMatch(/Type/);
		expect(parseDocumentCreate({ kind: "nope", title: "x", version: "1" })[0]).toMatch(/not valid/);
		const [err, doc] = parseDocumentCreate({ kind: "program", title: "AIS Program", version: "1.0", reviewFrequencyMonths: 12, sections: [{ label: "Scope", section: "§1", page: 3 }, { label: "" }] });
		expect(err).toBeNull();
		expect(doc?.sections).toEqual([{ id: "s1", label: "Scope", section: "§1", page: "3" }]);
		expect(parseDocumentCreate({ kind: "program", title: "x", version: "1", reviewFrequencyMonths: 0 })[0]).toMatch(/whole number/);
		expect(parseDocumentCreate({ kind: "program", title: "x", version: "1", seriesId: "../etc" })[0]).toMatch(/not valid/);
	});

	it("reads the document steps, and needs the approver for an adoption", () => {
		expect(parseDocumentStep({ action: "adopt", adoptedOn: "2026-10-01", approvedByBody: "board" })[0]).toMatch(/Approver/);
		expect(parseDocumentStep({ action: "adopt", adoptedOn: "2026-02-30", approvedByBody: "board", approvedByName: "Board" })[0]).toMatch(/not valid/);
		expect(parseDocumentStep({ action: "adopt", adoptedOn: "2026-10-01", approvedByBody: "board", approvedByName: "Board of Directors" })[1]).toMatchObject({ action: "adopt", approvedByCommitteeId: null });
		expect(parseDocumentStep({ action: "record_review", reviewedOn: "2026-10-01" })[1]).toMatchObject({ action: "record_review" });
		expect(parseDocumentStep({ action: "explode" })[0]).toMatch(/not valid/);
		expect(parseDocumentStep({})[0]).toBe(getMessage().AIS_NOTHING_TO_CHANGE);
	});

	it("reads committees, people and programs", () => {
		const [, c] = parseCommittee({ name: "AI Committee", members: [{ name: "Ann", role: "chair" }, { name: "Bo", role: "boss" }, { name: "" }], boardReporting: "quarterly" }, true);
		expect(c?.members).toEqual([
			{ name: "Ann", title: "", role: "chair" },
			{ name: "Bo", title: "", role: "member" },
		]);
		expect(parseCommittee({ boardReporting: "weekly" }, false)[0]).toMatch(/not valid/);
		expect(parsePerson({ kind: "sme", name: "Dana" }, true)[1]).toEqual({ kind: "sme", name: "Dana" });
		expect(parsePerson({ kind: "boss", name: "Dana" }, true)[0]).toMatch(/not valid/);
		expect(parseProgramme({ title: "AI basics", frequencyMonths: null }, true)[1]).toEqual({ title: "AI basics", frequencyMonths: null });
	});

	it("reads an Exhibit B answer: a real item, the organization's references, no duplicates", () => {
		expect(parseAnswer({ form: "checklist", itemId: "3" })[0]).toBe(getMessage().NAIC_ITEM_INVALID);
		expect(parseAnswer({ form: "other", itemId: "1" })[0]).toMatch(/not valid/);
		expect(parseAnswer({ form: "checklist", itemId: "1", documentRefs: [{ documentId: "x" }] })[0]).toMatch(/Documents/);
		expect(parseAnswer({ form: "checklist", itemId: "1", evidenceRefs: [{ kind: "finding", ref: "nope" }] })[0]).toMatch(/Evidence/);
		const [err, a] = parseAnswer({
			form: "narrative",
			itemId: "N18a",
			documentRefs: [{ documentId: ID, page: 4 }],
			evidenceRefs: [{ kind: "coverage" }, { kind: "coverage" }, { kind: "finding", ref: ID2, label: "F-1" }],
			text: "We use Shield360.",
			draft: true,
		});
		expect(err).toBeNull();
		expect(a).toEqual({
			form: "narrative",
			itemId: "N18a",
			documentRefs: [{ documentId: ID, section: "", page: "4" }],
			evidenceRefs: [
				{ kind: "coverage", ref: "", label: "" },
				{ kind: "finding", ref: ID2, label: "F-1" },
			],
			text: "We use Shield360.",
			draft: true,
		});
		// A draft without text is not a draft.
		expect(parseAnswer({ form: "checklist", itemId: "1", draft: true })[1]?.draft).toBe(false);
	});
});

describe("training completions CSV", () => {
	it("reads quoted fields and line endings", () => {
		expect(csvRecords('a,"b, c"\r\n"d ""e""",f\n')).toEqual([
			["a", "b, c"],
			['d "e"', "f"],
		]);
	});

	it("takes ISO and US days, refuses others", () => {
		expect(completionDay("2026-03-04")).toBe("2026-03-04");
		expect(completionDay("2026-03-04T10:00:00Z")).toBe("2026-03-04");
		expect(completionDay("3/4/2026")).toBe("2026-03-04");
		expect(completionDay("2026-02-30")).toBeNull();
		expect(completionDay("yesterday")).toBeNull();
	});

	it("reads rows by their header, reports bad rows by line, and drops repeats in the file", () => {
		const csv = ["Employee Name,Email,Completion Date", "Ann Lee,ANN@acme.com,2026-01-10", "Bo,,01/11/2026", ",,2026-01-12", "Cy,bad,2026-01-12", "Di,,soon", "Ann Lee,ann@acme.com,2026-01-10", "Ed,,2099-01-01"].join("\n");
		const [err, parsed] = parseCompletionsCsv(csv, new Date("2026-10-28T00:00:00Z"));
		expect(err).toBeNull();
		expect(parsed?.rows).toEqual([
			{ person: "Ann Lee", email: "ann@acme.com", personKey: "ann@acme.com", completedOn: "2026-01-10" },
			{ person: "Bo", email: "", personKey: "bo", completedOn: "2026-01-11" },
		]);
		expect(parsed?.problems.map((p) => p.line)).toEqual([4, 5, 6, 8]);
		expect(parsed?.duplicatesInFile).toBe(1);
	});

	it("refuses a file without the columns it needs, or an empty one", () => {
		expect(parseCompletionsCsv("who,when\nAnn,2026-01-01")[0]).toBe(getMessage().AIS_IMPORT_HEADER);
		expect(parseCompletionsCsv("   ")[0]).toBe(getMessage().AIS_IMPORT_EMPTY);
	});
});

const doc = (over: Partial<DocumentView> = {}): DocumentView => ({
	id: ID,
	seriesId: ID,
	kind: "program",
	title: "AI Systems Program",
	version: "2.0",
	status: "adopted",
	adoptedOn: "2026-03-01",
	approvedByBody: "board",
	approvedByName: "Board of Directors",
	approvedByCommitteeId: null,
	governs: "all AI Systems used in insurance operations",
	reviewFrequencyMonths: 12,
	nextReviewOn: "2027-03-01",
	lastReviewedOn: null,
	location: "https://dms.example/ais",
	sections: [],
	review: "ok",
	createdAt: "2026-03-01T00:00:00.000Z",
	updatedAt: "2026-03-01T00:00:00.000Z",
	...over,
});

const facts = (over: Partial<ProgramFacts> = {}): ProgramFacts => ({
	documents: [doc()],
	committees: [],
	people: [],
	training: [],
	environments: 2,
	coverage: { machine: 40, browser: 120, proxy: 1, ide: 5 },
	enforcement: {
		saved: true,
		npi: {
			browser: { ssn: "block", payment_card: "block", iban: "mask", email: "warn", phone: "off" },
			proxy: { ssn: "block", payment_card: "block", iban: "block", email: "off", phone: "off" },
			coding_agents: { ssn: "block", payment_card: "block", iban: "off", email: "off", phone: "off" },
		},
		customKinds: 2,
		aiToolsDefault: "warn",
		vendors: { allow: 3, warn: 1, block: 4 },
		warnOverride: true,
		fileUploadScan: true,
		personalAiAccounts: "warn",
		approvedModelsMode: "block",
		failClosed: false,
	},
	aiSoftwareEnvironments: 2,
	approvedModelsEnvironments: 1,
	companyAccounts: { tenants: 2, domains: 1 },
	intake: { total: 12, approved: 8, rejected: 2, open: 2, highRiskApproved: 1, withSensitiveData: 5 },
	inventory: { records: 30, approved: 20, rejected: 5, highRisk: 3 },
	impact: { total: 4, approved: 3 },
	risks: { total: 9, open: 4 },
	reviews: { held: 2, last: "2026-09-15" },
	audits: { reported: 1, last: "2026-06-30" },
	findings: { open: 3 },
	changeControl: { requireApproval: true },
	transports: { released: 6 },
	...over,
});

describe("Shield360's drafts", () => {
	it("describes the organization's actual coverage, guard levels and intake for the four AI-use questions", () => {
		const discovery = draftText("narrative", "N18a", facts());
		expect(discovery).toContain("40 computers");
		expect(discovery).toContain("120 browsers");
		expect(discovery).toContain("In 2 of 2 environments the collector also looks for installed AI applications");
		expect(discovery).toContain("is warned about");

		const npi = draftText("narrative", "N18b", facts());
		expect(npi).toContain("Social Security numbers and payment card numbers blocked");
		expect(npi).toContain("bank account numbers (IBAN) masked");
		expect(npi).toContain("2 kinds of its own sensitive data");
		expect(npi).toContain("models that are not on the approved list are blocked");
		expect(npi).not.toContain("defaults apply");
		expect(draftText("narrative", "N18b", facts({ enforcement: { ...facts().enforcement, saved: false } }))).toContain("defaults apply");

		const assistants = draftText("narrative", "N18c", facts());
		expect(assistants).toContain("3 allowed, 1 warned about, 4 blocked; any other is warned about");
		expect(assistants).toContain("12 requests, 8 approved");

		const highRisk = draftText("narrative", "N18d", facts());
		expect(highRisk).toContain("1 request was approved as high risk");
		expect(highRisk).toContain("3 inventory entries are rated high risk");
	});

	it("drafts item 1 from the adopted program document, and nothing when there is none", () => {
		const text = draftText("checklist", "1", facts());
		expect(text).toContain('"AI Systems Program" (version 2.0), adopted on 2026-03-01 and approved by Board of Directors');
		expect(text).toContain("reviewed every 12 months");
		expect(draftText("checklist", "1", facts({ documents: [doc({ status: "draft" })] }))).toBe("");
		expect(draftText("checklist", "3j", facts())).toBe("");
	});

	it("suggests documents of the item's kinds and its evidence pages; headings get none", () => {
		const s = suggestionsFor("checklist", facts({ documents: [doc(), doc({ id: ID2, seriesId: ID2, kind: "vendor_procurement", title: "Vendors" })] }));
		expect(s.has("3")).toBe(false);
		expect(s.get("3m")?.documentRefs).toEqual([{ documentId: ID2, section: "", page: "" }]);
		expect(s.get("3m")?.evidenceRefs.map((e) => e.kind)).toEqual(["intake"]);
		expect(s.get("1")?.documentRefs).toEqual([{ documentId: ID, section: "", page: "" }]);
	});

	it("takes the adopted version of a document over a newer draft, and leaves out retired ones", () => {
		const adopted = doc();
		const draft = doc({ id: ID2, status: "draft", createdAt: "2026-09-01T00:00:00.000Z" });
		const retired = doc({ id: "e".repeat(25), seriesId: "e".repeat(25), status: "retired" });
		expect(currentDocuments([draft, adopted, retired]).map((d) => d.id)).toEqual([ID]);
	});
});

describe("Exhibit B export", () => {
	const data: ExhibitBExport = {
		form: "checklist",
		generatedAt: "2026-10-28T00:00:00.000Z",
		dateCompleted: "2026-10-28",
		profile: { companyLegalName: "Acme Mutual", groupName: "Acme Group", naicCompanyCode: "12345", naicGroupCode: "0123", contactName: "Pat Doe", contactTitle: "CRO", contactEmail: "pat@acme.com", contactPhone: "", updatedAt: null },
		items: [
			{ id: "1", ref: "1", parent: null, heading: false, question: itemText("checklist", "1"), status: "answered", documentRefs: [{ documentId: ID, section: "§2", page: "3", title: "AI Systems Program", version: "2.0" }], evidenceRefs: [], text: "", draft: false, updatedAt: null },
			{ id: "3", ref: "3", parent: null, heading: true, question: itemText("checklist", "3"), status: null, documentRefs: [], evidenceRefs: [], text: "", draft: false, updatedAt: null },
			{ id: "3i", ref: "3i", parent: "3", heading: false, question: itemText("checklist", "3i"), status: "partial", documentRefs: [], evidenceRefs: [{ kind: "policies", ref: "", label: "Enforcement policy" }], text: "=Drafted text, with a comma", draft: true, updatedAt: null },
		],
		summary: { answered: 1, partial: 1, missing: 0, total: 2 },
		documents: [doc()],
		subjectMatterExperts: [{ id: ID, kind: "sme", name: "Dana Chu", title: "Head of Model Risk", area: "Validation", contact: "dana@acme.com", committeeId: null, updatedAt: "" }],
	};

	it("puts the Supplement's header first, from the filing profile", () => {
		expect(headerDetails("checklist", data.profile, "2026-10-28")).toEqual([
			{ label: "Group and Company Legal Name(s)", value: "Acme Mutual / Acme Group" },
			{ label: "NAIC Group and Company Code(s)", value: "CoCode 12345 / Group 0123" },
			{ label: "Company Contact Name", value: "Pat Doe, CRO" },
			{ label: "Email", value: "pat@acme.com" },
			{ label: "Date Form Completed", value: "2026-10-28" },
		]);
		expect(headerDetails("narrative", null, "2026-10-28")[0]).toEqual({ label: "Group and Company Legal Name", value: "Not set" });
	});

	it("lays the checklist out in the Supplement's columns, marking drafts, with the documents and experts after it", () => {
		const model = exhibitBReport(data);
		expect(model.title).toBe("Exhibit B: (Checklist) AIS Program");
		const [table, documents, experts] = model.sections;
		expect(table.table?.headers).toEqual(getMessage().NAIC_CHECKLIST_HEADERS);
		expect(table.table?.rows[0][2]).toBe("AI Systems Program v2.0 — §2, p. 3");
		expect(String(table.table?.rows[2][3])).toContain("[Draft — not yet confirmed]");
		expect(String(table.table?.rows[2][3])).toContain("Shield360 records: Enforcement policy.");
		expect(documents.table?.rows[0][0]).toBe("AI Systems Program");
		expect(experts.table?.rows).toEqual([["Dana Chu", "Head of Model Risk", "Validation", "dana@acme.com"]]);
	});

	it("writes a CSV row per item, defusing formulas, and JSON with everything", () => {
		const csv = exhibitBCsv(data).split("\r\n");
		expect(csv[0]).toBe("form,ref,item_id,question,status,documents,evidence,response,draft,updated_at");
		expect(csv).toHaveLength(5);
		expect(csv[3]).toContain(`"'=Drafted text, with a comma"`);
		const json = JSON.parse(exhibitBJson(data));
		expect(json.exhibit).toBe("B");
		expect(json.items).toHaveLength(3);
		expect(json.profile.naicCompanyCode).toBe("12345");
	});
});
