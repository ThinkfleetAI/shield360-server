/**
 * @jest-environment node
 *
 * SHIELD: developer standards — the repository posture checks, and the
 * secure-development packs they back. A failing repository is a gap; one
 * that could not be read, or not recently, is no evidence; met only when
 * every current repository was read and passes.
 */
import { CHECKS, REPO_VERDICTS, type ControlEvidence } from "@/lib/platform/governance/controls/checks";
import { evaluateFramework } from "@/lib/platform/governance/controls/evaluate";
import { EVIDENCE_CHECK_IDS, type EvidenceCheckId } from "@/lib/platform/governance/controls/types";
import { POLICY_PACKS, iso27001SecureDevelopmentPack, nistSsdfPack, soc2SecureDevelopmentPack } from "@/lib/platform/governance/policy-packs";
import type { RepoPosture } from "@/lib/platform/ai-code/repo-posture";
import { NOW, goodEvidence, goodPosture, goodRepo } from "../../../../../../test-support/controls-evidence";

type Repo = NonNullable<ControlEvidence["repoPosture"]>["repositories"][number];
const withRepos = (...repositories: Repo[]): ControlEvidence => ({ ...goodEvidence(), repoPosture: { repositories } });
const run = (id: EvidenceCheckId, ...repositories: Repo[]) => CHECKS[id](withRepos(...repositories));
const REPO_IDS = EVIDENCE_CHECK_IDS.filter((id) => id.startsWith("repo.")) as Array<keyof typeof REPO_VERDICTS>;
const protection = (patch: Partial<NonNullable<RepoPosture["protection"]>>) => ({ protection: { ...goodPosture().protection!, ...patch } });

describe("repository posture checks", () => {
	it.each(REPO_IDS.map((id) => [id]))("%s says no evidence when no repository is connected", (id) => {
		const result = run(id);
		expect(result.status).toBe("no_evidence");
		expect(result.reason).toMatch(/No GitHub repository is connected/);
		expect(result.sources).toEqual(["repo_posture"]);
	});

	it.each([
		["repo.branch_protection", protection({ protected: false, sources: [] })],
		["repo.branch_protection", protection({ forcePushBlocked: false })],
		["repo.branch_protection", protection({ deletionBlocked: false })],
		["repo.required_reviews", protection({ requiredApprovals: 0 })],
		["repo.required_reviews", protection({ protected: false, requiredApprovals: null })],
		["repo.codeowners", { codeowners: { present: false, errors: 0 } }],
		["repo.codeowners", { codeowners: { present: true, errors: 2 } }],
		["repo.secret_scanning", { secretScanning: { enabled: false, pushProtection: null } }],
		["repo.dependency_alerts", { dependencyAlerts: { enabled: false, securityUpdates: null, openCriticalHigh: null } }],
		["repo.code_scanning", { codeScanning: { analyses: 0, lastAnalysisAt: null, tools: [] } }],
		["repo.code_scanning", { codeScanning: { analyses: 3, lastAnalysisAt: new Date(NOW.getTime() - 31 * 86_400_000).toISOString(), tools: ["CodeQL"] } }],
	] as Array<[EvidenceCheckId, Partial<RepoPosture>]>)("%s is a gap for a failing repository (%#), and names it", (id, patch) => {
		const result = run(id, goodRepo("github.com/acme/app"), goodRepo("github.com/acme/legacy", patch));
		expect(result.status).toBe("gap");
		expect(result.reason).toContain("acme/legacy");
		expect(result.reason).not.toContain("acme/app");
		expect(result.counts).toEqual(expect.objectContaining({ repositories: 2, passing: 1, failing: 1, unreadable: 0, notCurrent: 0 }));
	});

	it("says no evidence when a facet could not be read, naming the repository and why", () => {
		const result = run("repo.secret_scanning", goodRepo("github.com/acme/app"), goodRepo("github.com/acme/api", { secretScanning: null, unreadable: { secret_scanning: "forbidden" } }));
		expect(result.status).toBe("no_evidence");
		expect(result.reason).toContain("acme/api");
		expect(result.reason).toMatch(/permission/);
		// Unknown approvals are not zero approvals.
		expect(run("repo.required_reviews", goodRepo("github.com/acme/app", protection({ requiredApprovals: null }))).status).toBe("no_evidence");
	});

	it("says no evidence for a repository not read in the last 7 days, or whose read failed", () => {
		const stale = { ...goodRepo("github.com/acme/app"), readAt: new Date(NOW.getTime() - 8 * 86_400_000).toISOString() };
		expect(run("repo.codeowners", stale).status).toBe("no_evidence");
		expect(run("repo.codeowners", stale).reason).toMatch(/last 7 days/);
		const failed = { repoKey: "github.com/acme/app", readAt: NOW.toISOString(), ok: false, message: "GitHub rejected the token.", posture: null };
		expect(run("repo.codeowners", failed).status).toBe("no_evidence");
		const never = { repoKey: "github.com/acme/app", readAt: null, ok: false, posture: null };
		expect(run("repo.codeowners", never).counts.notCurrent).toBe(1);
	});

	it("is a gap when one repository fails even though another could not be read", () => {
		const result = run("repo.secret_scanning", goodRepo("github.com/acme/a", { secretScanning: { enabled: false, pushProtection: null } }), goodRepo("github.com/acme/b", { secretScanning: null }));
		expect(result.status).toBe("gap");
		expect(result.reason).toContain("acme/b");
	});

	it("leaves archived repositories out", () => {
		const result = run("repo.code_scanning", goodRepo("github.com/acme/app"), goodRepo("github.com/acme/old", { archived: true, codeScanning: null }));
		expect(result.status).toBe("met");
		expect(result.counts).toEqual(expect.objectContaining({ repositories: 1, archived: 1 }));
	});

	it("shortens a long list of repositories", () => {
		const off = { secretScanning: { enabled: false, pushProtection: null } };
		const result = run("repo.secret_scanning", ...["a", "b", "c", "d", "e"].map((n) => goodRepo(`github.com/acme/${n}`, off)));
		expect(result.reason).toContain("acme/a, acme/b, acme/c and 2 more");
	});

	it("counts what an auditor asks about", () => {
		const repos = [goodRepo("github.com/acme/app"), goodRepo("github.com/acme/api", { dependencyAlerts: { enabled: true, securityUpdates: false, openCriticalHigh: 4 } })];
		expect(run("repo.dependency_alerts", ...repos).counts).toEqual(expect.objectContaining({ openCriticalHigh: 4, securityUpdates: 1 }));
		expect(run("repo.required_reviews", ...repos).counts).toEqual(expect.objectContaining({ codeOwnerReviews: 2, targetApprovals: 1 }));
		expect(run("repo.secret_scanning", ...repos).counts).toEqual(expect.objectContaining({ pushProtection: 2 }));
	});

	it("says unavailable when the connectors could not be read, and for evidence built before posture existed", () => {
		expect(CHECKS["repo.branch_protection"]({ ...goodEvidence(), repoPosture: null }).reason).toMatch(/Unavailable/);
		const { repoPosture: _unused, ...older } = goodEvidence();
		expect(CHECKS["repo.branch_protection"](older as ControlEvidence).status).toBe("no_evidence");
	});
});

describe("secure-development packs", () => {
	it("are registered with unique control ids that follow each framework's numbering", () => {
		for (const [pack, pattern] of [
			[nistSsdfPack, /^(PO|PS|PW|RV)\.\d$/],
			[soc2SecureDevelopmentPack, /^CC\d\.\d$/],
			[iso27001SecureDevelopmentPack, /^A\.8\.\d{1,2}$/],
		] as const) {
			expect(POLICY_PACKS).toContain(pack);
			const ids = pack.controls.map((c) => c.control_id);
			expect(new Set(ids).size).toBe(ids.length);
			for (const id of ids) expect(id).toMatch(pattern);
			// Environment checks only: no per-trace categories, so trace reports are unchanged.
			for (const c of pack.controls) expect(c.finding_categories).toEqual([]);
		}
		expect(iso27001SecureDevelopmentPack.controls.map((c) => c.control_id)).toEqual(expect.arrayContaining(["A.8.25", "A.8.26", "A.8.28", "A.8.29"]));
	});

	it("turn a repository without required reviews into a change-management gap in every framework", () => {
		const evidence = withRepos(goodRepo("github.com/acme/app"), goodRepo("github.com/acme/api", protection({ requiredApprovals: 0 })));
		const status = (pack: typeof nistSsdfPack, id: string) => evaluateFramework(pack, evidence).controls.find((c) => c.controlId === id)!.status;
		expect(status(soc2SecureDevelopmentPack, "CC8.1")).toBe("gap");
		expect(status(iso27001SecureDevelopmentPack, "A.8.32")).toBe("gap");
		expect(status(nistSsdfPack, "PW.7")).toBe("gap");
		// A control that does not depend on reviews is unaffected.
		expect(status(soc2SecureDevelopmentPack, "CC9.2")).toBe("met");
	});

	it("say no evidence for repository-backed controls until a repository is connected", () => {
		const controls = evaluateFramework(iso27001SecureDevelopmentPack, withRepos()).controls;
		expect(controls.find((c) => c.controlId === "A.8.29")!.status).toBe("no_evidence");
		expect(controls.find((c) => c.controlId === "A.8.26")!.status).toBe("met");
	});
});
