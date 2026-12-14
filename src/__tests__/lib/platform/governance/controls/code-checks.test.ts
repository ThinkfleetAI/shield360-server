/**
 * @jest-environment node
 *
 * SHIELD: code security — the code checks and the ISO/IEC 42001 controls they
 * back. No scan, or none recent, is no evidence; a severe finding left open
 * past the triage window is a gap; the AI components of current scans are
 * the tooling resources A.4.4 asks to be documented.
 */
import { CHECKS, type ControlEvidence } from "@/lib/platform/governance/controls/checks";
import { iso42001Pack } from "@/lib/platform/governance/policy-packs";
import { goodEvidence } from "../../../../../../test-support/controls-evidence";

type Code = NonNullable<ControlEvidence["codeScans"]>;
const code = (patch: Partial<Code>): ControlEvidence => ({ ...goodEvidence(), codeScans: { ...goodEvidence().codeScans!, ...patch } });

describe("code.ai_bom", () => {
	it("is met with current scans, naming targets that are not current", () => {
		const r = CHECKS["code.ai_bom"](code({ targets: 3, current: 2, stale: ["legacy · legacy"], aiComponents: 5 }));
		expect(r.status).toBe("met");
		expect(r.reason).toContain("5 AI components");
		expect(r.reason).toContain("legacy · legacy");
		expect(r.counts).toEqual({ targets: 3, current: 2, stale: 1, aiComponents: 5, maxAgeDays: 30 });
		expect(r.evidence.map((l) => l.href)).toEqual(["/security/vulnerabilities?tab=code", "/compliance/ai-inventory"]);
	});

	it("says no evidence without scans, or without a recent one", () => {
		expect(CHECKS["code.ai_bom"]({ ...goodEvidence(), codeScans: undefined }).status).toBe("no_evidence");
		const stale = CHECKS["code.ai_bom"](code({ targets: 1, current: 0, stale: ["orders · orders"] }));
		expect(stale.status).toBe("no_evidence");
		expect(stale.reason).toContain("orders · orders");
	});
});

describe("code.findings_triaged", () => {
	it("is a gap when a severe finding is open past the triage window", () => {
		const r = CHECKS["code.findings_triaged"](code({ openSevere: 4, overdue: 2 }));
		expect(r.status).toBe("gap");
		expect(r.reason).toMatch(/2 critical or high vulnerabilities, code findings or committed secrets have been open for more than 30 days/);
	});

	it("is met when nothing severe is overdue", () => {
		expect(CHECKS["code.findings_triaged"](code({ openSevere: 0, overdue: 0 })).reason).toMatch(/no open critical or high/);
		expect(CHECKS["code.findings_triaged"](code({ openSevere: 3, overdue: 0 })).status).toBe("met");
	});
});

describe("ISO/IEC 42001", () => {
	const checks = (id: string) => iso42001Pack.controls.find((c) => c.control_id === id)?.evidence_checks ?? [];
	it("backs A.4.4 with the AI-BOM and A.6.2.4 with triage, and nothing else with code checks", () => {
		expect(checks("A.4.4")).toContain("code.ai_bom");
		expect(checks("A.6.2.4")).toContain("code.findings_triaged");
		const others = iso42001Pack.controls.filter((c) => !["A.4.4", "A.6.2.4"].includes(c.control_id));
		for (const c of others) expect((c.evidence_checks ?? []).filter((id) => id.startsWith("code."))).toEqual([]);
	});
});
