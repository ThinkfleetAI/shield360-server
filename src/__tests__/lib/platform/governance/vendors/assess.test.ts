/**
 * @jest-environment node
 *
 * Third-party vendor oversight, the pure parts: what a request may set and
 * what it is refused; when each requirement of the procurement standard is
 * met, expiring, expired or missing; the vendor list joined to the vendors
 * the AI inventory saw; what the controls read; and the summary exporters read.
 */
import {
	DEFAULT_STANDARD,
	VENDOR_DEFAULTS,
	addMonths,
	manualVendorKey,
	nextReviewOf,
	parseStandardInput,
	parseVendorFilters,
	parseVendorInput,
	type StandardInForce,
	type Vendor,
} from "@/lib/platform/governance/vendors/types";
import {
	UNRECORDED_FACTS,
	assessVendor,
	buildVendorRows,
	filterVendorRows,
	oversightSummary,
	requirementState,
	summariesForAsset,
	summariseVendorRows,
	vendorEvidence,
	type InventoryVendor,
} from "@/lib/platform/governance/vendors/assess";

const NOW = new Date("2026-10-28T12:00:00.000Z");
const keep = (s: string) => s;
const STANDARD: StandardInForce = {
	version: 2,
	requirements: ["questionnaire", "assurance_report", "model_documentation", "insurance", "risk_rated", "review_current", "contract_current", "audit_rights", "regulatory_cooperation"],
	materialOnly: false,
	questionnaireMaxAgeMonths: 12,
	expiringWithinDays: 60,
	effectiveDate: "2026-01-01",
};

function vendor(patch: Partial<Vendor> = {}): Vendor {
	return {
		...VENDOR_DEFAULTS,
		id: "vnd0000000001",
		vendorKey: "vendor:acme",
		name: "Acme AI",
		origin: "manual",
		assetKeys: [],
		nextReviewAt: "2027-06-01",
		createdByUserId: null,
		updatedByUserId: null,
		createdAt: NOW.toISOString(),
		updatedAt: NOW.toISOString(),
		category: "ai_provider",
		questionnaireDate: "2026-06-01",
		questionnaireResult: "satisfactory",
		assuranceReports: [{ type: "soc2_type2", periodStart: "2025-07-01", periodEnd: "2026-06-30", expiresAt: null }],
		modelDocsReceivedAt: "2026-05-01",
		insuranceCoverage: "Cyber and E&O",
		insuranceExpiresAt: "2027-09-30",
		riskRating: "medium",
		riskReason: "Prices policies for one line.",
		contractStart: "2026-01-01",
		contractEnd: "2028-12-31",
		auditRights: true,
		regulatoryCooperation: true,
		lastReviewedAt: "2026-06-01",
		...patch,
	};
}

describe("vendor input", () => {
	it("takes the fields a person sets, reports which changed, and ignores the server's", () => {
		const parsed = parseVendorInput({ name: " Milliman ", category: "professional_services", professionalService: "actuarial", auditRights: true, id: "x", databaseConfigId: "other", vendorKey: "vendor:x" }, keep);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.value).toMatchObject({ name: "Milliman", category: "professional_services", professionalService: "actuarial", auditRights: true });
		expect(parsed.value).not.toHaveProperty("databaseConfigId");
		expect(parsed.changed).toEqual(expect.arrayContaining(["name", "category", "professionalService", "auditRights"]));
	});

	it("refuses the first field that is not valid", () => {
		expect(parseVendorInput({ name: "A", category: "bank" }, keep)).toEqual({ ok: false, field: "category" });
		expect(parseVendorInput({ name: "A", contractStart: "2026-02-30" }, keep)).toEqual({ ok: false, field: "contractStart" });
		expect(parseVendorInput({ name: "A", contractStart: "2027-01-01", contractEnd: "2026-01-01" }, keep)).toEqual({ ok: false, field: "contractEnd" });
		expect(parseVendorInput({ name: "A", auditRights: "yes" }, keep)).toEqual({ ok: false, field: "auditRights" });
		expect(parseVendorInput({ name: "A", systems: [{ assetKey: "not a key" }] }, keep)).toEqual({ ok: false, field: "systems" });
		expect(parseVendorInput({ name: "A", assuranceReports: [{ type: "soc2_type2", periodStart: "2026-06-01", periodEnd: "2026-01-01" }] }, keep)).toEqual({ ok: false, field: "assuranceReports" });
		expect(parseVendorInput({ name: "A", reviewCadenceMonths: 0 }, keep)).toEqual({ ok: false, field: "reviewCadenceMonths" });
		expect(parseVendorInput({ name: "A", findingIds: ["../x"] }, keep)).toEqual({ ok: false, field: "findingIds" });
		expect(parseVendorInput({ name: "  " }, keep)).toEqual({ ok: false, field: "name" });
		expect(parseVendorInput([], keep)).toEqual({ ok: false, field: "body" });
	});

	it("keeps a professional service only for a professional service provider, systems once each, and documents as references", () => {
		const parsed = parseVendorInput(
			{
				name: "Acme",
				category: "data_provider",
				professionalService: "audit",
				systems: [{ assetKey: "model:pricing-glm-v3", role: "operates", purchased: true }, { assetKey: "model:pricing-glm-v3" }],
				documents: [{ kind: "contract", name: "MSA", location: "https://user:pw@docs.example/msa.pdf?token=abc", date: "2026-01-01" }],
			},
			keep
		);
		expect(parsed.ok && parsed.value.professionalService).toBe("");
		expect(parsed.ok && parsed.value.systems).toEqual([{ assetKey: "model:pricing-glm-v3", role: "operates", purchased: true, builtForCompany: null, modifiable: null }]);
		expect(parsed.ok && parsed.value.documents[0].location).toBe("https://docs.example/msa.pdf");
	});

	it("scrubs free text with the server's redactor", () => {
		const parsed = parseVendorInput({ name: "Acme", services: "key sk-123" }, (s) => s.replace(/sk-\d+/, "[redacted]"));
		expect(parsed.ok && parsed.value.services).toBe("key [redacted]");
	});

	it("keys a vendor added by hand from its name, as the inventory keys vendors", () => {
		expect(manualVendorKey("Milliman, Inc.")).toBe("vendor:millimaninc");
		expect(manualVendorKey("!!!")).toBeNull();
	});

	it("reads the list filters it knows and drops the rest", () => {
		expect(parseVendorFilters(new URLSearchParams("status=missing&category=data_provider&asset=model:x&unrecorded=1&q=acme&tenant=other"))).toEqual({ status: "missing", category: "data_provider", asset: "model:x", unrecorded: true, q: "acme" });
		expect(parseVendorFilters(new URLSearchParams("status=bogus"))).toEqual({});
	});

	it("parses a standard draft, keeping requirements in the catalog's order", () => {
		const parsed = parseStandardInput({ requirements: ["audit_rights", "questionnaire", "audit_rights"], questionnaireMaxAgeMonths: 24, effectiveDate: "2026-11-01" }, keep);
		expect(parsed.ok && parsed.value.requirements).toEqual(["questionnaire", "audit_rights"]);
		expect(parseStandardInput({ requirements: ["vibes"] }, keep)).toEqual({ ok: false, field: "requirements" });
		expect(parseStandardInput({ expiringWithinDays: 0 }, keep)).toEqual({ ok: false, field: "expiringWithinDays" });
	});
});

describe("days", () => {
	it("adds months, clamped to the month's end, and dates the next review from the last", () => {
		expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
		expect(addMonths("2026-06-30", 12)).toBe("2027-06-30");
		expect(nextReviewOf("2026-06-01", 6)).toBe("2026-12-01");
		expect(nextReviewOf(null, 6)).toBeNull();
	});
});

describe("requirements", () => {
	const today = "2026-10-28";
	const state = (r: Parameters<typeof requirementState>[0], patch: Partial<Vendor> = {}) => requirementState(r, vendor(patch), STANDARD, today);

	it("are met by a fully governed AI vendor", () => {
		const a = assessVendor(vendor(), STANDARD, NOW);
		expect(a.status).toBe("current");
		expect(a.failing).toEqual([]);
		expect(a.results.every((r) => r.state === "met")).toBe(true);
	});

	it("date a questionnaire by the standard's maximum age, and refuse an unsatisfactory one", () => {
		expect(state("questionnaire", { questionnaireDate: "2025-10-01" })).toEqual({ requirement: "questionnaire", state: "expired", expiresAt: "2026-10-01" });
		expect(state("questionnaire", { questionnaireDate: "2025-12-01" }).state).toBe("expiring");
		expect(state("questionnaire", { questionnaireResult: "unsatisfactory" }).state).toBe("missing");
		expect(state("questionnaire", { questionnaireDate: null }).state).toBe("missing");
	});

	it("count an assurance report current for twelve months after its period, unless it says otherwise", () => {
		expect(state("assurance_report").expiresAt).toBe("2027-06-30");
		expect(state("assurance_report", { assuranceReports: [{ type: "iso27001", periodStart: null, periodEnd: null, expiresAt: "2026-10-27" }] }).state).toBe("expired");
		expect(state("assurance_report", { assuranceReports: [{ type: "iso27001", periodStart: null, periodEnd: null, expiresAt: null }] }).state).toBe("missing");
		// The latest report decides.
		expect(
			state("assurance_report", {
				assuranceReports: [
					{ type: "soc2_type1", periodStart: null, periodEnd: null, expiresAt: "2026-01-01" },
					{ type: "soc2_type2", periodStart: null, periodEnd: null, expiresAt: "2027-12-01" },
				],
			}).state
		).toBe("met");
	});

	it("ask for model documentation and model change notice only from vendors that provide AI", () => {
		expect(state("model_documentation", { category: "professional_services", modelDocsReceivedAt: null }).state).toBe("not_applicable");
		expect(state("model_documentation", { category: "professional_services", modelDocsReceivedAt: null, assetKeys: ["model:x"] }).state).toBe("missing");
		expect(state("model_change_notice", { category: "data_provider" }).state).toBe("not_applicable");
	});

	it("need contract terms recorded as yes; not recorded or no is missing", () => {
		expect(state("audit_rights", { auditRights: null }).state).toBe("missing");
		expect(state("audit_rights", { auditRights: false }).state).toBe("missing");
		expect(state("regulatory_cooperation").state).toBe("met");
	});

	it("treat a contract that renews automatically as in force, and an ended one as expired", () => {
		expect(state("contract_current", { contractEnd: "2026-09-30" }).state).toBe("expired");
		expect(state("contract_current", { contractEnd: "2026-09-30", autoRenews: true }).state).toBe("met");
		expect(state("contract_current", { contractStart: null, contractEnd: null }).state).toBe("missing");
	});

	it("judge the vendor missing on any missing or expired requirement, expiring when only something lapses soon", () => {
		expect(assessVendor(vendor({ insuranceExpiresAt: "2026-11-15" }), STANDARD, NOW)).toMatchObject({ status: "expiring", expiring: ["insurance"], nextExpiry: "2026-11-15" });
		expect(assessVendor(vendor({ riskReason: "" }), STANDARD, NOW)).toMatchObject({ status: "missing", failing: ["risk_rated"] });
		expect(assessVendor(vendor({ nextReviewAt: "2026-10-01" }), STANDARD, NOW)).toMatchObject({ status: "missing", failing: ["review_current"] });
	});

	it("leave exempt and offboarded vendors, and immaterial ones under a material-only standard, out of scope", () => {
		expect(assessVendor(vendor({ status: "exempt", riskReason: "" }), STANDARD, NOW)).toMatchObject({ status: "not_applicable", applies: false, failing: [] });
		expect(assessVendor(vendor({ riskReason: "" }), { ...STANDARD, materialOnly: true }, NOW).status).toBe("not_applicable");
		expect(assessVendor(vendor({ riskReason: "", material: true }), { ...STANDARD, materialOnly: true }, NOW).status).toBe("missing");
	});

	it("judge a vendor seen in traffic with nothing recorded against the default baseline as missing everything", () => {
		const a = assessVendor(UNRECORDED_FACTS, DEFAULT_STANDARD, NOW);
		expect(a.status).toBe("missing");
		expect(a.failing).toEqual([...DEFAULT_STANDARD.requirements]);
	});
});

describe("the vendor list", () => {
	const seen = (key: string, name: string, patch: Partial<InventoryVendor> = {}): InventoryVendor => ({ key, name, owner: "", status: "approved", active: true, lastSeen: null, ...patch });

	it("joins records to the inventory's vendors, adds the unrecorded ones and leaves retired unrecorded ones out", () => {
		const rows = buildVendorRows(
			[vendor({ vendorKey: "vendor:openai", name: "OpenAI", systems: [{ assetKey: "model:gpt", role: "supplies", purchased: false, builtForCompany: false, modifiable: false }], assetKeys: ["model:gpt"] }), vendor({ id: "vnd0000000002", vendorKey: "vendor:milliman", name: "Milliman", category: "professional_services" })],
			[seen("vendor:openai", "OpenAI", { owner: "Ana" }), seen("vendor:mistral", "Mistral"), seen("vendor:old", "Old", { status: "retired" })],
			STANDARD,
			NOW
		);
		expect(rows.map((r) => [r.vendorKey, !!r.vendor, r.inventory?.owner ?? null])).toEqual([
			["vendor:milliman", true, null],
			["vendor:mistral", false, ""],
			["vendor:openai", true, "Ana"],
		]);
		expect(summariseVendorRows(rows)).toMatchObject({ total: 3, current: 2, missing: 1, unrecorded: 1 });
		expect(filterVendorRows(rows, { unrecorded: true }).map((r) => r.vendorKey)).toEqual(["vendor:mistral"]);
		expect(filterVendorRows(rows, { asset: "model:gpt" }).map((r) => r.vendorKey)).toEqual(["vendor:openai"]);
		expect(filterVendorRows(rows, { status: "missing" }).map((r) => r.vendorKey)).toEqual(["vendor:mistral"]);
		expect(filterVendorRows(rows, { q: "MILLI" }).map((r) => r.vendorKey)).toEqual(["vendor:milliman"]);
	});

	it("flags an active vendor whose review day has passed", () => {
		const [row] = buildVendorRows([vendor({ nextReviewAt: "2026-10-01" })], [], STANDARD, NOW);
		expect(row.reviewOverdue).toBe(true);
	});

	it("gives the controls the due diligence failing and the audit and cooperation terms missing, without free text", () => {
		const rows = buildVendorRows([vendor({ regulatoryCooperation: false, questionnaireDate: null, riskReason: "secret reason" })], [seen("vendor:mistral", "Mistral")], STANDARD, NOW);
		const e = vendorEvidence(rows, STANDARD);
		expect(e.standardVersion).toBe(2);
		expect(e.rows).toEqual([
			expect.objectContaining({ key: "vendor:acme", recorded: true, dueDiligenceFailing: ["questionnaire"], termsMissing: ["regulatory_cooperation"] }),
			expect.objectContaining({ key: "vendor:mistral", recorded: false, termsMissing: ["audit_rights", "regulatory_cooperation"] }),
		]);
		expect(JSON.stringify(e)).not.toContain("secret reason");
	});

	it("summarizes each vendor for exporters, and finds the vendors behind an AI system", () => {
		const rows = buildVendorRows(
			[vendor({ systems: [{ assetKey: "model:pricing-glm-v3", role: "supplies", purchased: true, builtForCompany: true, modifiable: false }], assetKeys: ["model:pricing-glm-v3"] })],
			[seen("vendor:mistral", "Mistral")],
			STANDARD,
			NOW
		);
		const summaries = rows.map((r) => oversightSummary(r, STANDARD));
		expect(summaries[0]).toMatchObject({
			vendorKey: "vendor:acme",
			recorded: true,
			contract: { auditRights: true, regulatoryCooperation: true, end: "2028-12-31" },
			dueDiligence: { status: "current", standardVersion: 2, questionnaire: { date: "2026-06-01", result: "satisfactory" } },
			review: { nextReviewAt: "2027-06-01", overdue: false },
		});
		expect(summaries[1]).toMatchObject({ vendorKey: "vendor:mistral", recorded: false, dueDiligence: { status: "missing" } });
		expect(summariesForAsset(summaries, "model:pricing-glm-v3").map((s) => s.vendorKey)).toEqual(["vendor:acme"]);
		expect(summariesForAsset(summaries, "vendor:mistral").map((s) => s.vendorKey)).toEqual(["vendor:mistral"]);
		expect(summariesForAsset(summaries, "model:internal")).toEqual([]);
	});
});
