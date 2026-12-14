/**
 * @jest-environment node
 *
 * SHIELD: the NIST SI RMF 2.0 pack maps the Initial Public Draft (SP 2400-101
 * ipd, Tables 2–5): 72 subcategories in 19 categories under four functions,
 * with the draft's own titles and wording. It is DRAFT-GATED — kept out of the
 * active POLICY_PACKS so it never affects live scoring — but structurally valid
 * and ready to flip live when the source is finalized. Ids stay 1:1 with the
 * AI RMF 1.0 pack so crosswalks and exported passports remain comparable.
 */
import {
	nistSiRmfPack,
	nistAiRmfPack,
	POLICY_PACKS,
	DRAFT_POLICY_PACKS,
	GOVERNANCE_POLICY_PACK,
	listDraftPolicyPacks,
} from "@/lib/platform/governance/policy-packs";
import { evaluateFramework } from "@/lib/platform/governance/controls/evaluate";
import { topGroups } from "@/lib/platform/governance/controls/groups";
import { EVIDENCE_CHECK_IDS } from "@/lib/platform/governance/controls/types";
import { goodEvidence } from "../../../../../../test-support/controls-evidence";

/** Subcategories per category in SI RMF 2.0 (same distribution as AI RMF 1.0). */
const CORE: Record<string, number> = {
	"GOVERN-1": 7, "GOVERN-2": 3, "GOVERN-3": 2, "GOVERN-4": 3, "GOVERN-5": 2, "GOVERN-6": 2,
	"MAP-1": 6, "MAP-2": 3, "MAP-3": 5, "MAP-4": 2, "MAP-5": 2,
	"MEASURE-1": 3, "MEASURE-2": 13, "MEASURE-3": 3, "MEASURE-4": 3,
	"MANAGE-1": 4, "MANAGE-2": 4, "MANAGE-3": 2, "MANAGE-4": 3,
};

describe("the NIST SI RMF 2.0 draft pack", () => {
	const pack = nistSiRmfPack;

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
		expect(groups).toHaveLength(23);
		for (const c of pack.controls) expect(c.group).toBe(c.control_id.replace(/\.\d+$/, ""));
	});

	it("carries the 2.0 titles and wording and cites the draft document", () => {
		for (const c of pack.controls) {
			expect(c.text && c.text.length).toBeGreaterThan(30);
			expect(c.title.length).toBeLessThan(90);
		}
		// A 2.0-specific rename: MEASURE-2.7 is now "Measuring security and resiliency".
		const m27 = pack.controls.find((c) => c.control_id === "MEASURE-2.7")!;
		expect(m27.title).toBe("Measuring security and resiliency");
		expect(m27.text).toContain("withstand attacks");
		// New-in-2.0 named subcategories exist.
		expect(pack.controls.find((c) => c.control_id === "GOVERN-1.6")!.title).toBe("Building the SI inventory");
		expect(pack.controls.find((c) => c.control_id === "MANAGE-4.3")!.title).toBe("Incident response");
		expect(pack.source).toEqual(expect.objectContaining({ document: "NIST SP 2400-101 ipd", published: "2026-12" }));
		expect(pack.source!.url).toContain("NIST.SP.2400-101.ipd.pdf");
	});

	it("is marked draft and names only checks that exist", () => {
		expect(pack.draft).toBe(true);
		expect(pack.attestable).toBe(true);
		for (const c of pack.controls) for (const id of c.evidence_checks ?? []) expect(EVIDENCE_CHECK_IDS).toContain(id);
	});

	it("keeps ids 1:1 with the AI RMF 1.0 pack so crosswalks stay comparable", () => {
		const ai = new Set(nistAiRmfPack.controls.map((c) => c.control_id));
		const si = new Set(pack.controls.map((c) => c.control_id));
		expect(si).toEqual(ai);
	});
});

describe("SI RMF 2.0 is draft-gated (no effect on live scoring)", () => {
	it("is NOT in the active POLICY_PACKS and IS in DRAFT_POLICY_PACKS", () => {
		expect(POLICY_PACKS).not.toContain(nistSiRmfPack);
		expect(POLICY_PACKS.map((p) => p.framework)).not.toContain("nist_si_rmf");
		expect(DRAFT_POLICY_PACKS).toContain(nistSiRmfPack);
		expect(listDraftPolicyPacks()).toEqual([
			expect.objectContaining({ id: "nist-si-rmf", framework: "nist_si_rmf", control_count: 72 }),
		]);
	});

	it("contributes no entries to the live finding matcher", () => {
		expect(GOVERNANCE_POLICY_PACK.some((e) => e.framework === "nist_si_rmf")).toBe(false);
	});

	it("is nonetheless structurally usable, so it can flip live when finalized", () => {
		const f = evaluateFramework(nistSiRmfPack, { ...goodEvidence(), soa: { nist_si_rmf: {} } });
		expect(f.coverage).toEqual(expect.objectContaining({ controls: 72, withStatus: 72 }));
		expect(f.groups).toHaveLength(23);
	});
});
