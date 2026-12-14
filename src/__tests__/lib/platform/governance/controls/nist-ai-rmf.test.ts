/**
 * @jest-environment node
 *
 * SHIELD: the NIST AI RMF 1.0 pack holds the whole Core (NIST AI 100-1,
 * Tables 1–4): 72 subcategories in 19 categories under four functions, each
 * with its wording, attestable, and evidenced only by checks that exist. Then
 * the coverage and "partly met" read-outs, and the screens' grouping and
 * filters.
 */
import { nistAiRmfPack, POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import { coverageOf, evaluateFramework, isPartial } from "@/lib/platform/governance/controls/evaluate";
import { filterControls, sectionControls, topGroupOf, topGroups } from "@/lib/platform/governance/controls/groups";
import { EVIDENCE_CHECK_IDS, type ControlStatusRow } from "@/lib/platform/governance/controls/types";
import { goodEvidence, goodSoaEntry } from "../../../../../../test-support/controls-evidence";

/** Subcategories per category in AI RMF 1.0. */
const CORE: Record<string, number> = {
	"GOVERN-1": 7, "GOVERN-2": 3, "GOVERN-3": 2, "GOVERN-4": 3, "GOVERN-5": 2, "GOVERN-6": 2,
	"MAP-1": 6, "MAP-2": 3, "MAP-3": 5, "MAP-4": 2, "MAP-5": 2,
	"MEASURE-1": 3, "MEASURE-2": 13, "MEASURE-3": 3, "MEASURE-4": 3,
	"MANAGE-1": 4, "MANAGE-2": 4, "MANAGE-3": 2, "MANAGE-4": 3,
};

describe("the NIST AI RMF pack", () => {
	const pack = nistAiRmfPack;

	it("has every subcategory of the Core, numbered without gaps, and nothing else", () => {
		expect(pack.controls).toHaveLength(72);
		const expected = Object.entries(CORE).flatMap(([category, n]) => Array.from({ length: n }, (_, i) => `${category}.${i + 1}`));
		expect(pack.controls.map((c) => c.control_id)).toEqual(expected);
		expect(new Set(pack.controls.map((c) => c.control_id)).size).toBe(72);
	});

	it("puts each subcategory in its category and each category under its function", () => {
		const groups = pack.groups!;
		expect(topGroups(groups).map((g) => g.id)).toEqual(["GOVERN", "MAP", "MEASURE", "MANAGE"]);
		expect(groups.filter((g) => g.parent).map((g) => g.id)).toEqual(Object.keys(CORE));
		for (const g of groups.filter((x) => x.parent)) expect(g.id.startsWith(`${g.parent}-`)).toBe(true);
		for (const c of pack.controls) expect(c.group).toBe(c.control_id.replace(/\.\d+$/, ""));
	});

	it("carries each subcategory's wording and cites the source document", () => {
		for (const c of pack.controls) {
			expect(c.text && c.text.length).toBeGreaterThan(30);
			expect(c.title.length).toBeLessThan(90);
		}
		expect(pack.controls.find((c) => c.control_id === "MEASURE-2.7")!.text).toBe("AI system security and resilience – as identified in the MAP function – are evaluated and documented.");
		expect(pack.source).toEqual(expect.objectContaining({ document: "NIST AI 100-1", version: "1.0", published: "2023-01", url: "https://doi.org/10.6028/NIST.AI.100-1" }));
	});

	it("is attestable, and names only checks that exist", () => {
		expect(pack.attestable).toBe(true);
		for (const c of pack.controls) for (const id of c.evidence_checks ?? []) expect(EVIDENCE_CHECK_IDS).toContain(id);
	});

	it("leaves organisational subcategories to attestation rather than claiming runtime evidence", () => {
		const attestedOnly = pack.controls.filter((c) => !(c.evidence_checks ?? []).length && !c.finding_categories.length).map((c) => c.control_id);
		for (const id of ["GOVERN-2.2", "GOVERN-2.3", "GOVERN-3.1", "GOVERN-4.1", "GOVERN-5.1", "GOVERN-6.2", "MAP-3.1", "MAP-3.2", "MEASURE-2.12"]) expect(attestedOnly).toContain(id);
	});

	it("is the first pack, so ids stay comparable with exported passports", () => {
		expect(POLICY_PACKS[0]).toBe(pack);
	});
});

describe("coverage and partly met", () => {
	const pack = nistAiRmfPack;
	const attestAll = () => Object.fromEntries(pack.controls.map((c) => [c.control_id, goodSoaEntry(c.control_id, { framework: "nist_ai_rmf" })]));

	it("gives every subcategory a status, split observed and attested only", () => {
		const f = evaluateFramework(pack, { ...goodEvidence(), soa: { nist_ai_rmf: {} } });
		expect(f.coverage).toEqual(expect.objectContaining({ controls: 72, withStatus: 72, decided: 0, notApplicable: 0 }));
		expect(f.coverage!.observed + f.coverage!.attestedOnly).toBe(72);
		expect(f.coverage!.attestedOnly).toBe(f.controls.filter((c) => c.attestedOnly).length);
		// Undecided: no evidence, never met, whatever was observed.
		expect(f.controls.every((c) => c.status === "no_evidence")).toBe(true);
		// Observed checks met but nobody has attested: partly met.
		expect(f.controls.find((c) => c.controlId === "GOVERN-1.6")!.partial).toBe(true);
		expect(f.controls.find((c) => c.controlId === "GOVERN-2.2")!.partial).toBeUndefined();
	});

	it("is met everywhere once attested in a well-governed environment, and not applicable leaves the status", () => {
		const soa = attestAll();
		soa["MEASURE-2.2"] = goodSoaEntry("MEASURE-2.2", { framework: "nist_ai_rmf", applicability: "not_applicable", justification: "No human-subject evaluations." });
		const f = evaluateFramework(pack, { ...goodEvidence(), soa: { nist_ai_rmf: soa } });
		expect(f.controls.filter((c) => c.status !== "met").map((c) => c.controlId)).toEqual(["MEASURE-2.2"]);
		expect(f.controls.find((c) => c.controlId === "MEASURE-2.2")!.status).toBe("not_applicable");
		expect(f.coverage).toEqual(expect.objectContaining({ decided: 72, notApplicable: 1, partial: 0 }));
		expect(f.source!.document).toBe("NIST AI 100-1");
		expect(f.groups).toHaveLength(23);
	});

	it("an observed gap shows through an attestation, as worst status", () => {
		const f = evaluateFramework(pack, { ...goodEvidence(), riskRegister: { total: 3, live: 2, unowned: 1, overdueReview: 0, untreatedHigh: 0, acceptanceLapsed: 0 }, soa: { nist_ai_rmf: attestAll() } });
		const manage12 = f.controls.find((c) => c.controlId === "MANAGE-1.2")!;
		expect(manage12.status).toBe("gap");
		expect(manage12.partial).toBe(true);
		expect(isPartial({ status: "met", checks: [] })).toBe(false);
		expect(coverageOf([]).controls).toBe(0);
	});
});

describe("grouping and filters", () => {
	const f = evaluateFramework(nistAiRmfPack, { ...goodEvidence(), soa: { nist_ai_rmf: {} } });
	const groups = f.groups!;

	it("sections the controls function → category in pack order", () => {
		const sections = sectionControls(f.controls, groups);
		expect(sections).toHaveLength(19);
		expect(sections[0]).toEqual(expect.objectContaining({ top: expect.objectContaining({ id: "GOVERN" }), group: expect.objectContaining({ id: "GOVERN-1" }) }));
		expect(sections[0].controls).toHaveLength(7);
		expect(sections[18].group!.id).toBe("MANAGE-4");
		expect(sectionControls([], groups)).toEqual([]);
		const flat = [{ controlId: "A.1" } as ControlStatusRow];
		expect(sectionControls(flat)).toEqual([{ top: null, group: null, controls: flat }]);
	});

	it("filters by function, evidence basis, status and text", () => {
		expect(topGroupOf({ group: "MAP-3" }, groups)).toBe("MAP");
		expect(filterControls(f.controls, { group: "MAP" }, groups)).toHaveLength(18);
		expect(filterControls(f.controls, { group: "MEASURE" }, groups)).toHaveLength(22);
		const attested = filterControls(f.controls, { evidence: "attested_only" }, groups);
		const observed = filterControls(f.controls, { evidence: "observed" }, groups);
		expect(attested.length + observed.length).toBe(72);
		expect(attested.every((c) => c.attestedOnly)).toBe(true);
		expect(filterControls(f.controls, { search: "  intellectual PROPERTY " }, groups).map((c) => c.controlId)).toEqual(["GOVERN-6.1", "MAP-4.1"]);
		expect(filterControls(f.controls, { search: "manage-4" }, groups)).toHaveLength(3);
		expect(filterControls(f.controls, { status: "met" }, groups)).toHaveLength(0);
	});
});
