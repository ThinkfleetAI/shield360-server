/**
 * @jest-environment node
 *
 * From checks to controls: the status rule (gap > no evidence > met, not
 * applicable left out), the mapping of every framework control to checks,
 * the ISO/IEC 42001 pack, and the exportable report shape.
 */
import {
	buildControlsExport,
	buildControlsReport,
	checkRunner,
	evaluateFramework,
	evidenceChecksOf,
	summarise,
	worstStatus,
} from "@/lib/platform/governance/controls/evaluate";
import { CONTROL_EVIDENCE } from "@/lib/platform/governance/controls/mapping";
import { parseControlsQuery } from "@/lib/platform/governance/controls";
import { EVIDENCE_CHECK_IDS } from "@/lib/platform/governance/controls/types";
import { DRAFT_POLICY_PACKS, POLICY_PACKS, iso42001Pack, policyControlsForFindings } from "@/lib/platform/governance/policy-packs";
import { CONTROLS_DISCLAIMER } from "@/constants/messages/en";
import { NOW, counts, goodEvidence } from "../../../../../../test-support/controls-evidence";

jest.mock("@/lib/platform/governance/controls/sources", () => ({ readControlEvidence: jest.fn() }));

describe("status rule", () => {
	it("takes the worst applicable status and ignores not applicable", () => {
		expect(worstStatus(["met", "no_evidence", "met"])).toBe("no_evidence");
		expect(worstStatus(["met", "gap", "no_evidence"])).toBe("gap");
		expect(worstStatus(["met", "not_applicable"])).toBe("met");
		expect(worstStatus(["not_applicable"])).toBe("not_applicable");
		expect(worstStatus([])).toBe("not_applicable");
	});

	it("counts controls by status", () => {
		expect(summarise([{ status: "met" }, { status: "gap" }, { status: "gap" }, { status: "not_applicable" }])).toEqual({
			met: 1,
			gap: 2,
			no_evidence: 0,
			not_applicable: 1,
			total: 4,
		});
	});
});

describe("mapping", () => {
	it("maps every control of every pack to at least one known evidence check, or to its attestation", () => {
		for (const pack of POLICY_PACKS) {
			for (const control of pack.controls) {
				const checks = evidenceChecksOf(pack, control);
				// SHIELD: a control of an attestable framework is backed by its attestation at least.
				expect({ control: `${pack.id}/${control.control_id}`, mapped: checks.length > 0 || !!pack.attestable }).toEqual({ control: `${pack.id}/${control.control_id}`, mapped: true });
				for (const id of checks) expect(EVIDENCE_CHECK_IDS).toContain(id);
			}
		}
	});

	it("maps only controls that exist", () => {
		for (const [packId, controls] of Object.entries(CONTROL_EVIDENCE)) {
			const pack = POLICY_PACKS.find((p) => p.id === packId);
			expect(pack).toBeDefined();
			for (const controlId of Object.keys(controls)) expect(pack!.controls.map((c) => c.control_id)).toContain(controlId);
		}
	});

	it("uses every evidence check somewhere", () => {
		// SHIELD: include draft packs — their checks (e.g. cost.budgeted, override.tracked for SI RMF 2.0) are real and wired, just not yet live-scored.
		const used = new Set([...POLICY_PACKS, ...DRAFT_POLICY_PACKS].flatMap((pack) => pack.controls.flatMap((c) => evidenceChecksOf(pack, c))));
		expect(EVIDENCE_CHECK_IDS.filter((id) => !used.has(id))).toEqual([]);
	});
});

describe("ISO/IEC 42001 pack", () => {
	it("is registered with Annex A control ids, unique and in Annex A's numbering", () => {
		expect(POLICY_PACKS).toContain(iso42001Pack);
		expect(iso42001Pack.framework).toBe("iso_42001");
		const ids = iso42001Pack.controls.map((c) => c.control_id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const id of ids) expect(id).toMatch(/^A\.(2|3|4|5|6|7|8|9|10)\.\d+(\.\d+)?$/);
		for (const area of ["A.2", "A.4", "A.5", "A.6", "A.7", "A.8", "A.9", "A.10"]) expect(ids.some((id) => id.startsWith(`${area}.`))).toBe(true);
	});

	it("contributes to the per-trace report like the other packs", () => {
		const controls = policyControlsForFindings([{ id: "1", category: "prompt_injection", severity: "major", summary: "", detail: "", span_refs: [] }]);
		expect(controls.some((c) => c.framework === "iso_42001" && c.control_id === "A.6.2.6")).toBe(true);
	});
});

describe("evaluateFramework", () => {
	it("gives each control a stable id, its checks and the worst status, sharing each check across controls", () => {
		const evidence = { ...goodEvidence(), audit: { records: 0 } };
		const eu = evaluateFramework(POLICY_PACKS.find((p) => p.id === "eu-ai-act")!, evidence);
		const art12 = eu.controls.find((c) => c.controlId === "Art.12")!;
		expect(art12.id).toBe("eu-ai-act/Art.12");
		// SHIELD: EU AI Act — attestable: the attestation comes first.
		expect(art12.checks.map((c) => c.id)).toEqual(["soa.attestation", "audit.active", "retention.configured", "provenance.recorded", "findings.rollup"]);
		expect(art12.status).toBe("gap");
		expect(eu.controls.find((c) => c.controlId === "Art.13")!.status).toBe("met");
		expect(eu.summary.total).toBe(eu.controls.length);
		expect(eu.name).toBe("EU AI Act");
	});

	it("runs a check once however many controls name it", () => {
		const evidence = goodEvidence();
		const run = checkRunner(evidence);
		expect(run("audit.active")).toBe(run("audit.active"));
	});

	it("is met everywhere in a well-governed environment, and no evidence when every source failed", () => {
		for (const pack of POLICY_PACKS) {
			const good = evaluateFramework(pack, goodEvidence());
			expect(good.controls.filter((c) => c.status !== "met").map((c) => c.id)).toEqual([]);
		}
		const nothing = {
			...goodEvidence(),
			inventory: null,
			approvedModels: null,
			enforcement: null,
			violations: null,
			audit: null,
			retention: null,
			alerts: null,
			evaluations: null,
			sequencePolicies: null,
			codingAgents: null,
			gateway: null,
			devices: null,
			provenance: null,
			repoPosture: null,
			soa: null,
		};
		for (const pack of POLICY_PACKS) {
			expect(new Set(evaluateFramework(pack, nothing).controls.map((c) => c.status))).toEqual(new Set(["no_evidence"]));
		}
	});

	it("lets a rolled-up finding that got through make a control a gap", () => {
		const evidence = { ...goodEvidence(), violations: { ...goodEvidence().violations, prompt_injection: counts({ total: 1, notEnforceable: 1 }) } };
		const owasp = evaluateFramework(POLICY_PACKS.find((p) => p.id === "owasp-asi")!, evidence);
		expect(owasp.controls.find((c) => c.controlId === "ASI01")!.status).toBe("gap");
	});
});

describe("report and export", () => {
	it("carries the period, generated-at, disclaimer, every framework's counts and the selected framework", () => {
		const report = buildControlsReport(goodEvidence(), "30d", "iso_42001", ["gateway"]);
		expect(report).toEqual(
			expect.objectContaining({
				schemaVersion: 1,
				generatedAt: NOW.toISOString(),
				period: { id: "30d", start: new Date(NOW.getTime() - 30 * 86_400_000).toISOString(), end: NOW.toISOString() },
				disclaimer: CONTROLS_DISCLAIMER,
				targets: expect.objectContaining({ ownedPercent: 90, reviewedPercent: 80 }),
				unavailable: ["gateway"],
			})
		);
		expect(report.frameworks.map((f) => f.id)).toEqual(POLICY_PACKS.map((p) => p.framework));
		expect(report.frameworks.every((f) => !("controls" in f))).toBe(true);
		expect(report.framework.id).toBe("iso_42001");
		expect(report.framework.controls).toHaveLength(iso42001Pack.controls.length);
	});

	it("exports every framework in full, or only the one asked for, with the environment", () => {
		const all = buildControlsExport(goodEvidence(), "7d", null, [], "cfg_a");
		expect(all.frameworks.map((f) => f.id)).toEqual(POLICY_PACKS.map((p) => p.framework));
		expect(all.environment).toEqual({ databaseConfigId: "cfg_a" });
		expect(all.frameworks[0].controls[0].checks[0]).toEqual(
			expect.objectContaining({ id: expect.any(String), status: expect.any(String), reason: expect.any(String), period: expect.any(Object), evidence: expect.any(Array) })
		);
		expect(buildControlsExport(goodEvidence(), "7d", "owasp_asi", [], "cfg_a").frameworks.map((f) => f.id)).toEqual(["owasp_asi"]);
	});
});

describe("query", () => {
	it("defaults the period, accepts known values and refuses unknown ones", () => {
		expect(parseControlsQuery(new URLSearchParams(""))).toEqual([null, { framework: null, period: "30d" }]);
		expect(parseControlsQuery(new URLSearchParams("framework=iso_42001&period=90d"))).toEqual([null, { framework: "iso_42001", period: "90d" }]);
		expect(parseControlsQuery(new URLSearchParams("framework=sox"))[0]).toEqual(expect.any(String));
		expect(parseControlsQuery(new URLSearchParams("period=1y"))[0]).toEqual(expect.any(String));
		// The environment is never a parameter.
		expect(parseControlsQuery(new URLSearchParams("databaseConfigId=cfg_b"))).toEqual([null, { framework: null, period: "30d" }]);
	});
});
