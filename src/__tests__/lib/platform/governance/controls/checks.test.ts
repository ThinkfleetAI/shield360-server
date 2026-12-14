/**
 * @jest-environment node
 *
 * The evidence checks behind control status: each answers met, gap or no
 * evidence from the snapshot, says "unavailable" when its source could not be
 * read, and carries its period and links to the evidence.
 */
import {
	CHECKS,
	GOVERNANCE_ALERT_KINDS,
	categoryRollup,
	findingsCheck,
	governanceAlertCoverage,
	meetsTarget,
	sensitiveCoverage,
	type ControlEvidence,
} from "@/lib/platform/governance/controls/checks";
import { CONTROL_TARGETS, EVIDENCE_CHECK_IDS, type EvidenceCheckId } from "@/lib/platform/governance/controls/types";
import { DEFAULT_ENFORCEMENT_SETTINGS, effectiveSettings, sensitiveKey } from "@/lib/platform/collector/enforcement-settings";
import { CONTROLS_REASON_UNAVAILABLE } from "@/constants/messages/en";
import { NOW, counts, goodEvidence } from "../../../../../../test-support/controls-evidence";

const run = (id: EvidenceCheckId, patch: Partial<ControlEvidence> = {}) => CHECKS[id]({ ...goodEvidence(), ...patch });
const inventory = (patch: Partial<NonNullable<ControlEvidence["inventory"]>>) => ({ inventory: { ...goodEvidence().inventory!, ...patch } });
const summary = (patch: Partial<NonNullable<ControlEvidence["inventory"]>["summary"]>) =>
	inventory({ summary: { ...goodEvidence().inventory!.summary, ...patch } });
const enforcement = (patch: Partial<NonNullable<ControlEvidence["enforcement"]>>) => ({ enforcement: { ...goodEvidence().enforcement!, ...patch } });

/** The source each check needs; nulling it must make the check say unavailable. */
const NEEDS: Record<EvidenceCheckId, keyof ControlEvidence> = {
	"inventory.registered": "inventory",
	"inventory.ownership": "inventory",
	"inventory.review": "inventory",
	"inventory.risk_rated": "inventory",
	"inventory.rejected_in_use": "inventory",
	"models.approved_list": "approvedModels",
	"models.unapproved_use": "violations",
	"data_protection.enabled": "enforcement",
	"data_protection.violations": "violations",
	"injection.detection": "enforcement",
	"injection.detections": "violations",
	"audit.active": "audit",
	"retention.configured": "retention",
	"alerting.configured": "alerts",
	"evaluations.running": "evaluations",
	"oversight.sequence_policies": "sequencePolicies",
	"oversight.coding_agents": "codingAgents",
	"third_party.vendors": "inventory",
	"third_party.key_hygiene": "inventory",
	// SHIELD: third-party vendor oversight.
	"third_party.due_diligence": "vendors",
	"third_party.contract_terms": "vendors",
	"provenance.recorded": "provenance",
	"repo.branch_protection": "repoPosture",
	"repo.required_reviews": "repoPosture",
	"repo.codeowners": "repoPosture",
	"repo.secret_scanning": "repoPosture",
	"repo.dependency_alerts": "repoPosture",
	"code.ai_bom": "codeScans",
	"code.findings_triaged": "codeScans",
	"repo.code_scanning": "repoPosture",
	"intake.decisions": "intake",
	// SHIELD: AI system impact assessments.
	"impact.assessed": "impactAssessments",
	// SHIELD: AI account identity.
	"accounts.company_only": "aiAccounts",
	"data.governed_access": "dataGateway",
	// SHIELD: data lineage.
	"data.lineage": "dataLineage",
	// SHIELD: dataset registry.
	"datasets.governed": "datasets",
	// SHIELD: agent authorization.
	"agents.authorized": "agentAuthorization",
	// SHIELD: agent identity coverage.
	"agents.owned": "agentOwnership",
	// SHIELD: transports.
	"transports.controlled": "transports",
	// SHIELD: Microsoft 365 Copilot.
	"copilot.interactions_recorded": "m365Copilot",
	// SHIELD: agent tests red teaming.
	"agent_tests.red_teamed": "agentTests",
	// SHIELD: AI risk register and bias evaluations.
	"risks.managed": "riskRegister",
	"evaluations.bias": "evaluations",
	// SHIELD: SI RMF 2.0 resource-efficiency and override tracking.
	"cost.budgeted": "budgets",
	"override.tracked": "budgets",
	// SHIELD: EU AI Act.
	"logs.retained_six_months": "retention",
	"eu.literacy": "euAiAct",
	"eu.prohibited_screening": "euAiAct",
	"eu.classified": "euAiAct",
	"eu.tech_docs": "euAiAct",
	"eu.fria": "euAiAct",
	"eu.registration": "euAiAct",
	"eu.transparency": "euAiAct",
	"eu.incidents": "euAiAct",
};

describe("every check", () => {
	it.each(EVIDENCE_CHECK_IDS.map((id) => [id]))("%s is met in a well-governed environment, with a title, period and evidence links", (id) => {
		const result = run(id);
		expect(result).toEqual(
			expect.objectContaining({ id, status: "met", period: expect.objectContaining({ end: NOW.toISOString() }) })
		);
		expect(result.title).not.toBe(id);
		expect(result.reason.length).toBeGreaterThan(10);
		expect(result.evidence.length).toBeGreaterThan(0);
		for (const link of result.evidence) expect(link.href).toMatch(/^\/[a-z]/);
		expect(result.sources.length).toBeGreaterThan(0);
	});

	it("links only to pages that exist", () => {
		// Every page of the app, route groups dropped, dynamic segments as patterns.
		const fs = require("node:fs") as typeof import("node:fs");
		const path = require("node:path") as typeof import("node:path");
		const appDir = path.join(__dirname, "../../../../../app");
		const pages: RegExp[] = [];
		const walk = (dir: string, segments: string[]) => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				if (entry.isDirectory()) {
					if (entry.name === "api" && !segments.length) continue;
					walk(path.join(dir, entry.name), /^\(.*\)$/.test(entry.name) ? segments : [...segments, entry.name]);
				} else if (/^page\.(tsx|ts|jsx|js)$/.test(entry.name)) {
					const pattern = segments.map((s) => (/^\[.*\]$/.test(s) ? "[^/]+" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/");
					pages.push(new RegExp(`^/${pattern}$`));
				}
			}
		};
		walk(appDir, []);
		const hrefs = new Set(EVIDENCE_CHECK_IDS.flatMap((id) => run(id).evidence.map((link) => link.href.split(/[?#]/)[0])));
		for (const href of Array.from(hrefs)) expect([href, pages.some((p) => p.test(href))]).toEqual([href, true]);
	});

	it.each(EVIDENCE_CHECK_IDS.map((id) => [id]))("%s says no evidence, unavailable, when its source could not be read", (id) => {
		const result = run(id, { [NEEDS[id]]: null } as Partial<ControlEvidence>);
		expect(result.status).toBe("no_evidence");
		expect(result.reason).toBe(CONTROLS_REASON_UNAVAILABLE);
	});

	it("covers the window for period checks and the inventory's lookback for inventory checks", () => {
		expect(run("audit.active").period.start).toBe(new Date(NOW.getTime() - 30 * 86_400_000).toISOString());
		expect(run("inventory.ownership").period.start).toBe(new Date(NOW.getTime() - 90 * 86_400_000).toISOString());
	});
});

describe("inventory checks", () => {
	it("say no evidence for an empty register", () => {
		const empty = { ...summary({ total: 0, active: 0 }), ...{} };
		expect(CHECKS["inventory.registered"]({ ...goodEvidence(), ...empty }).status).toBe("no_evidence");
		expect(run("inventory.ownership", inventory({ ownership: { assets: 0, owned: 0 } })).status).toBe("no_evidence");
		expect(run("inventory.review", inventory({ review: { assets: 0, reviewed: 0 } })).status).toBe("no_evidence");
	});

	it("find a gap below the ownership and review targets, and for any lapsed decision, with the counts", () => {
		const owned = run("inventory.ownership", inventory({ ownership: { assets: 10, owned: 7 } }));
		expect(owned.status).toBe("gap");
		expect(owned.counts).toEqual({ assets: 10, owned: 7, unowned: 3, percentOwned: 70, targetPercent: 90 });
		expect(owned.reason).toContain("70% owned, target 90%");
		expect(run("inventory.review", inventory({ review: { assets: 10, reviewed: 7 } })).status).toBe("gap");
		const lapsed = run("inventory.review", summary({ decisionsExpired: 1 }));
		expect(lapsed.status).toBe("gap");
		expect(lapsed.counts).toEqual(expect.objectContaining({ decisionsExpired: 1, percentReviewed: 100, targetPercent: 80, reviewMaxAgeDays: 365 }));
		expect(run("inventory.risk_rated", inventory({ rated: 4 })).counts).toEqual(expect.objectContaining({ unrated: 6, percentRated: 40 }));
		expect(run("inventory.risk_rated", inventory({ rated: 4 })).status).toBe("gap");
		expect(run("inventory.rejected_in_use", summary({ rejectedInUse: 1 })).status).toBe("gap");
	});

	it("check vendors for an owner and a decision, and keys for hygiene findings", () => {
		expect(run("third_party.vendors", inventory({ vendors: { total: 3, owned: 1, decided: 3 } })).status).toBe("gap");
		expect(run("third_party.vendors", inventory({ vendors: { total: 0, owned: 0, decided: 0 } })).status).toBe("no_evidence");
		expect(run("third_party.key_hygiene", inventory({ keys: { total: 3, withIssues: 1 } })).status).toBe("gap");
		expect(run("third_party.key_hygiene", inventory({ keys: { total: 0, withIssues: 0 } })).status).toBe("no_evidence");
		const unread = run("third_party.key_hygiene", inventory({ keyHygieneRead: false }));
		expect(unread).toEqual(expect.objectContaining({ status: "no_evidence", reason: CONTROLS_REASON_UNAVAILABLE }));
	});
});

describe("approved models", () => {
	it("finds a gap when the list is off or not enforced, and is met when the proxy enforces it", () => {
		expect(run("models.approved_list", { approvedModels: { enabled: false, providers: 0, models: 0 } }).status).toBe("gap");
		const notEnforced = run("models.approved_list", enforcement({ approvedModelsMode: "off" }));
		expect(notEnforced.status).toBe("gap");
		expect(notEnforced.counts.enforced).toBe(0);
		expect(run("models.approved_list").counts).toEqual({ providers: 2, models: 3, enforced: 1, blocking: 1 });
		expect(run("models.approved_list", { enforcement: null }).status).toBe("no_evidence");
	});

	it("finds a gap when use outside the list went ahead, and says it is not checked when the list is off", () => {
		// Warned as the policy says is not a gap; going ahead after a warning is.
		expect(run("models.unapproved_use", { violations: { unapproved_model: counts({ total: 3, blocked: 1, warned: 2 }) } }).status).toBe("met");
		expect(run("models.unapproved_use", { violations: { ai_tool: counts({ total: 2, sentAnyway: 1, blocked: 1 }) } }).counts).toEqual({ events: 2, stopped: 1, warned: 0, through: 1 });
		expect(run("models.unapproved_use", { violations: { ai_tool: counts({ total: 2, sentAnyway: 1, blocked: 1 }) } }).status).toBe("gap");
		expect(run("models.unapproved_use", { violations: {}, approvedModels: { enabled: false, providers: 0, models: 0 } }).status).toBe("no_evidence");
		expect(run("models.unapproved_use", { violations: {} }).status).toBe("met");
		// "allowed" is not a violation.
		expect(run("models.unapproved_use", { violations: { ai_tool: counts({ total: 5, allowed: 5 }) } }).counts.events).toBe(0);
	});
});

describe("data protection and prompt injection", () => {
	const browserOff = enforcement({ sensitive: goodEvidence().enforcement!.sensitive.map((c) => (c.channel === "browser" ? { ...c, kindsOn: 0, strongest: "off" as const } : c)) });
	const allOff = enforcement({ sensitive: goodEvidence().enforcement!.sensitive.map((c) => ({ ...c, kindsOn: 0, strongest: "off" as const })) });

	it("finds a gap for a channel in use with protection off", () => {
		const partial = run("data_protection.enabled", browserOff);
		expect(partial.status).toBe("gap");
		expect(partial.reason).toContain("browser extension");
		expect(partial.counts).toEqual(expect.objectContaining({ channels: 3, channelsOn: 2, channelsInUse: 3, browserKinds: 0 }));
		expect(run("data_protection.enabled", allOff).status).toBe("gap");
		expect(run("data_protection.violations", { ...allOff, violations: {} }).status).toBe("no_evidence");
	});

	it("treats a channel not in use as not applicable", () => {
		const idle = run("data_protection.enabled", { ...browserOff, devices: { machine: 5, browser: 0, proxy: 1 } });
		expect(idle.status).toBe("met");
		expect(idle.reason).toContain("Not applicable for browser extension");
		const nothing = run("data_protection.enabled", { ...allOff, devices: { machine: 0, browser: 0, proxy: 0 }, codingAgents: { sessions: 0, permissionsBypassed: 0, captureReduced: 0, subagentFanout: 0 } });
		expect(nothing.status).toBe("not_applicable");
	});

	it("counts coding agents as in use when sessions were recorded, without a collector", () => {
		const codingOff = enforcement({ sensitive: goodEvidence().enforcement!.sensitive.map((c) => (c.channel === "coding_agents" ? { ...c, kindsOn: 0, strongest: "off" as const } : c)) });
		expect(run("data_protection.enabled", { ...codingOff, devices: { machine: 0, browser: 4, proxy: 1 } }).status).toBe("gap");
	});

	it("keeps an off channel a gap, and says so, when use cannot be read", () => {
		const unknown = run("data_protection.enabled", { ...browserOff, devices: null });
		expect(unknown.status).toBe("gap");
		expect(unknown.reason).toContain("could not be read");
	});

	it("finds a gap when sensitive data or an injection got through", () => {
		// Blocked or warned as the policy says: the control works. Sent anyway: a gap.
		expect(run("data_protection.violations", { violations: { sensitive_data: counts({ total: 3, blocked: 1, warned: 2 }) } }).status).toBe("met");
		const sent = run("data_protection.violations", { violations: { sensitive_data: counts({ total: 3, blocked: 1, warned: 1, sentAnyway: 1 }) } });
		expect(sent.status).toBe("gap");
		expect(sent.counts).toEqual({ events: 3, stopped: 1, warned: 1, through: 1 });
		expect(run("data_protection.violations", { violations: { sensitive_data: counts({ total: 1, notEnforceable: 1 }) } }).status).toBe("gap");
		expect(run("data_protection.violations", { violations: {} }).status).toBe("met");
		expect(run("injection.detections", { violations: { prompt_injection: counts({ total: 2, warned: 1, blocked: 1 }) } }).counts).toEqual({ detections: 2, blocked: 1, warned: 1, through: 0 });
		expect(run("injection.detections", { violations: { prompt_injection: counts({ total: 2, warned: 1, blocked: 1 }) } }).status).toBe("met");
		expect(run("injection.detections", { violations: { prompt_injection: counts({ total: 2, notEnforceable: 1, blocked: 1 }) } }).status).toBe("gap");
		expect(run("injection.detections", { violations: {}, ...enforcement({ injectionMode: "off", gatewayInjectionMode: "off" }) }).status).toBe("no_evidence");
	});

	it("needs injection detection on for coding agents and the gateway", () => {
		const off = run("injection.detection", enforcement({ gatewayInjectionMode: "off" }));
		expect(off.status).toBe("gap");
		expect(off.reason).toContain("MCP gateway");
	});

	it("reads each channel's coverage from the effective central policy", () => {
		const defaults = sensitiveCoverage(effectiveSettings(DEFAULT_ENFORCEMENT_SETTINGS));
		expect(defaults.every((c) => c.kindsOn === 0)).toBe(true);
		const on = sensitiveCoverage(effectiveSettings(DEFAULT_ENFORCEMENT_SETTINGS, { [sensitiveKey("all", "default")]: "mask" }));
		expect(on.find((c) => c.channel === "browser")).toEqual(expect.objectContaining({ kindsOn: 12, strongest: "mask" }));
		// The default policy keeps coding agents off on their own layer, so "all" does not reach them…
		expect(on.find((c) => c.channel === "coding_agents")).toEqual(expect.objectContaining({ kindsOn: 0, strongest: "off" }));
		// …until their own default is set; the kinds they leave off by default stay off.
		const coding = sensitiveCoverage(effectiveSettings(DEFAULT_ENFORCEMENT_SETTINGS, { [sensitiveKey("coding_agents", "default")]: "block" }));
		expect(coding.find((c) => c.channel === "coding_agents")).toEqual(expect.objectContaining({ kindsOn: 8, strongest: "block" }));
	});
});

describe("audit, retention, alerting, evaluations and oversight", () => {
	it("audit needs records in the period", () => {
		expect(run("audit.active", { audit: { records: 0 } }).status).toBe("gap");
	});

	it("retention reports sources and holds", () => {
		expect(run("retention.configured").counts).toEqual({ sources: 14, activeHolds: 1 });
	});

	it("alerting needs a governance kind routed to a channel", () => {
		expect(run("alerting.configured", { alerts: { rules: 0, channels: 0, coveredKinds: [] } }).status).toBe("gap");
	});

	it("evaluations: met when they ran, a gap when not configured, no evidence when configured but idle", () => {
		expect(run("evaluations.running").counts).toEqual({ runs: 70, flagged: 3, types: 2, runs_hallucination: 50, runs_bias: 20 });
		expect(run("evaluations.running", { evaluations: { configured: false, auto: false, byType: [] } }).status).toBe("gap");
		expect(run("evaluations.running", { evaluations: { configured: true, auto: true, byType: [] } }).status).toBe("no_evidence");
	});

	// SHIELD: bias evaluations (NIST AI RMF MEASURE 2.11).
	it("bias: met when a bias evaluation ran, a gap when evaluations are off, no evidence when none ran", () => {
		const met = run("evaluations.bias");
		expect(met.status).toBe("met");
		expect(met.counts).toEqual({ runs: 20, flagged: 1 });
		expect(met.reason).toContain("not that the output is fair");
		expect(run("evaluations.bias", { evaluations: { configured: true, auto: true, byType: [{ evaluation: "Bias", runs: 3, flagged: 0 }] } }).status).toBe("met");
		expect(run("evaluations.bias", { evaluations: { configured: true, auto: true, byType: [{ evaluation: "hallucination", runs: 9, flagged: 0 }] } }).status).toBe("no_evidence");
		expect(run("evaluations.bias", { evaluations: { configured: false, auto: false, byType: [] } }).status).toBe("gap");
	});

	// SHIELD: AI risk register (NIST AI RMF MANAGE 1).
	it("risks: no evidence for an empty register, a gap naming what is wrong, met otherwise", () => {
		const base = { total: 6, live: 4, unowned: 0, overdueReview: 0, untreatedHigh: 0, acceptanceLapsed: 0 };
		expect(run("risks.managed").status).toBe("met");
		expect(run("risks.managed", { riskRegister: undefined }).status).toBe("no_evidence");
		expect(run("risks.managed", { riskRegister: { ...base, total: 0, live: 0 } }).status).toBe("no_evidence");
		const gap = run("risks.managed", { riskRegister: { ...base, unowned: 1, untreatedHigh: 2 } });
		expect(gap.status).toBe("gap");
		expect(gap.reason).toContain("1 live risk has no owner");
		expect(gap.reason).toContain("2 high or critical risks have no treatment");
		expect(run("risks.managed", { riskRegister: { ...base, overdueReview: 1 } }).status).toBe("gap");
		expect(run("risks.managed", { riskRegister: { ...base, acceptanceLapsed: 1 } }).status).toBe("gap");
		expect(gap.counts).toEqual({ risks: 6, live: 4, unowned: 1, overdueReview: 0, untreatedHigh: 2, acceptanceLapsed: 0 });
	});

	// SHIELD: SI RMF 2.0 MEASURE 2.12 (resource-efficiency) — spend budgets.
	it("cost.budgeted: met when a budget measures spend, gap when none, unavailable when unread", () => {
		const base = { total: 5, enforcing: 3, perEntity: 4, scopes: 3, overrideRequests: 2, overrideDecisions: 2 };
		const met = run("cost.budgeted");
		expect(met.status).toBe("met");
		expect(met.reason).toContain("5 spend budgets");
		expect(met.counts).toEqual({ total: 5, enforcing: 3, perEntity: 4, scopes: 3 });
		expect(run("cost.budgeted", { budgets: { ...base, total: 0, enforcing: 0, perEntity: 0, scopes: 0 } }).status).toBe("gap");
		expect(run("cost.budgeted", { budgets: null }).status).toBe("no_evidence");
	});

	// SHIELD: SI RMF 2.0 MEASURE 3.3 (feedback, appeal and override) — spend-control overrides.
	it("override.tracked: met when overrides were requested, no_evidence when none or no budgets", () => {
		const base = { total: 5, enforcing: 3, perEntity: 4, scopes: 3, overrideRequests: 2, overrideDecisions: 2 };
		const met = run("override.tracked");
		expect(met.status).toBe("met");
		expect(met.reason).toContain("2 override requests");
		expect(met.counts).toEqual({ total: 5, overrideRequests: 2, overrideDecisions: 2 });
		expect(run("override.tracked", { budgets: { ...base, overrideRequests: 0, overrideDecisions: 0 } }).status).toBe("no_evidence");
		expect(run("override.tracked", { budgets: { ...base, total: 0 } }).status).toBe("no_evidence");
		expect(run("override.tracked", { budgets: null }).status).toBe("no_evidence");
	});

	it("oversight: sequence policies on, and coding agents not bypassing permission prompts", () => {
		expect(run("oversight.sequence_policies", { sequencePolicies: { total: 6, active: 0, blocking: 0 } }).status).toBe("gap");
		expect(run("oversight.coding_agents", { codingAgents: { sessions: 10, permissionsBypassed: 2, captureReduced: 0, subagentFanout: 0 } }).status).toBe("gap");
		expect(run("oversight.coding_agents", { codingAgents: { sessions: 0, permissionsBypassed: 0, captureReduced: 0, subagentFanout: 0 } }).status).toBe("no_evidence");
	});
});

describe("governance alert coverage", () => {
	it("counts enabled rules that raise or route governance kinds to an enabled channel", () => {
		const coverage = governanceAlertCoverage(
			[
				{ type: "event", params: { kinds: ["prompt_injection.detected", "budget.threshold"] }, channelIds: ["ch1"] },
				{ type: "guard_blocked", params: {}, channelIds: ["ch2"] },
				// A spend rule is not governance.
				{ type: "spend_over", params: {}, channelIds: ["ch1"] },
				// A disabled channel delivers nothing.
				{ type: "evaluation_failures", params: {}, channelIds: ["off"] },
				{ type: "not-a-rule", params: {}, channelIds: ["ch1"] },
			],
			["ch1", "ch2"]
		);
		expect(coverage).toEqual({ rules: 2, channels: 2, coveredKinds: ["guard.blocked", "prompt_injection.detected"] });
	});

	it("treats an event rule for every kind as covering every governance kind", () => {
		const coverage = governanceAlertCoverage([{ type: "event", params: { kinds: ["*"] }, channelIds: ["ch1"] }], ["ch1"]);
		expect(coverage.coveredKinds).toEqual([...GOVERNANCE_ALERT_KINDS]);
	});
});

describe("per-trace findings, rolled up", () => {
	it("rolls up the categories the environment records, and leaves trace-only categories out", () => {
		expect(categoryRollup(goodEvidence(), "span_error")).toBe("untracked");
		expect(categoryRollup(goodEvidence(), "policy")).toEqual({ observed: 5, through: 0 });
		expect(categoryRollup({ ...goodEvidence(), gateway: null }, "tool_misuse")).toBe("unavailable");
	});

	it("is not applicable when only trace-level categories are mapped", () => {
		expect(findingsCheck(goodEvidence(), ["span_error", "generation_health"]).status).toBe("not_applicable");
	});

	it("is met when findings were all stopped, a gap when some went through, and unavailable when nothing could be read", () => {
		const stopped = findingsCheck(goodEvidence(), ["prompt_injection", "policy"]);
		expect(stopped.status).toBe("met");
		expect(stopped.counts).toEqual({ prompt_injection: 2, prompt_injection_through: 0, policy: 5, policy_through: 0 });
		expect(stopped.evidence.map((e) => e.href)).toEqual(["/compliance/prompt-injection", "/detections/violations"]);
		const through = findingsCheck({ ...goodEvidence(), codingAgents: { sessions: 5, permissionsBypassed: 1, captureReduced: 2, subagentFanout: 0 } }, ["coding_agent"]);
		expect(through.status).toBe("gap");
		expect(through.counts).toEqual({ coding_agent: 3, coding_agent_through: 1 });
		const unread = findingsCheck({ ...goodEvidence(), violations: null }, ["prompt_injection", "span_error"]);
		expect(unread).toEqual(expect.objectContaining({ status: "no_evidence", reason: CONTROLS_REASON_UNAVAILABLE }));
	});
});

// SHIELD: activity provenance.
describe("provenance.recorded", () => {
	it("is met when nearly every agent action names its agent and authority", () => {
		expect(run("provenance.recorded", { provenance: { actions: 100, attributed: 95 } }).status).toBe("met");
	});
	it("is a gap when too many actions are unattributed", () => {
		const result = run("provenance.recorded", { provenance: { actions: 100, attributed: 94 } });
		expect(result.status).toBe("gap");
		expect(result.counts).toEqual(expect.objectContaining({ actions: 100, attributed: 94, unattributed: 6 }));
	});
	it("is a gap when agents were active and nothing was recorded", () => {
		expect(run("provenance.recorded", { provenance: { actions: 0, attributed: 0 } }).status).toBe("gap");
	});
	it("says no evidence when no agent was active", () => {
		expect(
			run("provenance.recorded", { provenance: { actions: 0, attributed: 0 }, codingAgents: { sessions: 0, permissionsBypassed: 0, captureReduced: 0, subagentFanout: 0 }, gateway: { total: 0, denied: 0 } }).status
		).toBe("no_evidence");
	});
	// SHIELD: activity provenance recording switched off (PROVENANCE_ENABLED).
	it("is not applicable, not a gap, when recording is not enabled, even with agents active", () => {
		const result = run("provenance.recorded", { provenance: { actions: 0, attributed: 0, integrity: null, disabled: true } });
		expect(result.status).toBe("not_applicable");
		expect(result.reason).toContain("not enabled");
	});
	it("stays met with records lost on write, and reports them as a warning", () => {
		const result = run("provenance.recorded", {
			provenance: { actions: 100, attributed: 99, integrity: { ok: true, checked: 120, firstBrokenSeq: null, checkpointsValid: 3, checkpointFailures: 0, writeFailed: 5 } },
		});
		expect(result.status).toBe("met");
		expect(result.reason).toContain("5 records were reserved on the chain but could not be stored");
		expect(result.counts).toEqual(expect.objectContaining({ writeFailed: 5 }));
	});
	// SHIELD: activity provenance integrity.
	it("reports integrity verified for the period", () => {
		const result = run("provenance.recorded", {
			provenance: { actions: 100, attributed: 99, integrity: { ok: true, checked: 140, firstBrokenSeq: null, checkpointsValid: 3, checkpointFailures: 0 } },
		});
		expect(result.status).toBe("met");
		expect(result.reason).toContain("Integrity verified: 140 records");
		expect(result.counts).toEqual(expect.objectContaining({ integrityChecked: 140, checkpointsValid: 3, checkpointFailures: 0 }));
	});
	it("stays met with lawfully erased and expired records, and says so", () => {
		const result = run("provenance.recorded", {
			provenance: { actions: 100, attributed: 99, integrity: { ok: true, checked: 120, firstBrokenSeq: null, checkpointsValid: 3, checkpointFailures: 0, erased: 4, expired: 16 } },
		});
		expect(result.status).toBe("met");
		expect(result.reason).toContain("4 lawfully erased (audited)");
		expect(result.reason).toContain("16 expired by the retention policy");
		expect(result.counts).toEqual(expect.objectContaining({ erased: 4, expired: 16 }));
	});
	it("is a gap when the chain is broken or a checkpoint does not verify, however well attributed", () => {
		const broken = run("provenance.recorded", {
			provenance: { actions: 100, attributed: 100, integrity: { ok: false, checked: 140, firstBrokenSeq: "57", checkpointsValid: 2, checkpointFailures: 1 } },
		});
		expect(broken.status).toBe("gap");
		expect(broken.reason).toContain("broken at record 57");
		const forged = run("provenance.recorded", {
			provenance: { actions: 100, attributed: 100, integrity: { ok: false, checked: 140, firstBrokenSeq: null, checkpointsValid: 2, checkpointFailures: 1 } },
		});
		expect(forged.reason).toContain("1 signed provenance checkpoints did not verify");
	});
});

describe("targets", () => {
	it("are one constants object with the documented defaults", () => {
		expect(CONTROL_TARGETS).toEqual({
			ownedPercent: 90,
			reviewedPercent: 80,
			reviewMaxAgeDays: 365,
			rejectedInUseMax: 0,
			decisionsExpiredMax: 0,
			provenanceAttributedPercent: 95,
			// SHIELD: developer standards.
			requiredApprovalsMin: 1,
			repoPostureMaxAgeDays: 7,
			codeScanningMaxAgeDays: 30,
			logRetentionMinDays: 183,
			// SHIELD: agent tests red teaming.
			redTeamMaxAgeDays: 30,
		});
	});

	it("meet a percentage target exactly, without rounding up", () => {
		expect(meetsTarget(9, 10, 90)).toBe(true);
		expect(meetsTarget(899, 1000, 90)).toBe(false);
		expect(meetsTarget(0, 0, 90)).toBe(false);
	});

	it.each([
		[89, "gap"],
		[90, "met"],
		[100, "met"],
	])("ownership at %i%% of 100 active assets is %s", (owned, status) => {
		const result = run("inventory.ownership", inventory({ ownership: { assets: 100, owned } }));
		expect(result.status).toBe(status);
		expect(result.reason).toContain(`${owned}% owned, target 90%`);
	});

	it("shows 89.9% as 89%, never as the target", () => {
		const result = run("inventory.ownership", inventory({ ownership: { assets: 1000, owned: 899 } }));
		expect(result.status).toBe("gap");
		expect(result.reason).toContain("89% owned, target 90%");
	});

	it.each([
		[79, "gap"],
		[80, "met"],
	])("review at %i%% of 100 active assets is %s", (reviewed, status) => {
		const result = run("inventory.review", inventory({ review: { assets: 100, reviewed } }));
		expect(result.status).toBe(status);
		expect(result.reason).toContain(`${reviewed}% reviewed, target 80%`);
	});

	it("keeps any rejected asset in use, and any lapsed decision, a gap", () => {
		expect(run("inventory.rejected_in_use", summary({ rejectedInUse: 1 })).status).toBe("gap");
		expect(run("inventory.review", { ...inventory({ review: { assets: 100, reviewed: 100 } }), ...summary({ decisionsExpired: 1 }) }).status).toBe("gap");
	});
});

// SHIELD: AI intake — requests are evidence that new AI is decided before it is used.
describe("intake.decisions", () => {
	const intake = (patch: Partial<NonNullable<ControlEvidence["intake"]>>) => ({ intake: { ...goodEvidence().intake!, ...patch } });

	it("is not applicable while nobody has asked for anything through intake, so it never marks a control down", () => {
		expect(run("intake.decisions", intake({ total: 0, decided: 0, waiting: 0 })).status).toBe("not_applicable");
		expect(run("intake.decisions", { intake: undefined }).status).toBe("not_applicable");
	});

	it("is a gap while a request has waited past the review target, with the counts behind it", () => {
		const result = run("intake.decisions", intake({ waiting: 2, overdue: 1 }));
		expect(result.status).toBe("gap");
		expect(result.counts).toEqual({ requests: 6, decided: 4, waiting: 2, overdue: 1 });
		expect(result.reason).toMatch(/14 days/);
		expect(result.evidence[0].href).toBe("/compliance/ai-requests");
	});

	it("backs the ISO/IEC 42001 deployment, responsible and intended use, and suppliers controls", () => {
		const { POLICY_PACKS } = jest.requireActual("@/lib/platform/governance/policy-packs");
		const iso = POLICY_PACKS.find((p: { framework: string }) => p.framework === "iso_42001");
		const backed = iso.controls.filter((c: { evidence_checks?: string[] }) => (c.evidence_checks ?? []).includes("intake.decisions")).map((c: { control_id: string }) => c.control_id);
		expect(backed.sort()).toEqual(["A.10.3", "A.6.2.5", "A.9.2", "A.9.4"]);
	});
});

// SHIELD: AI account identity — AI tools used through the company's accounts (ISO/IEC 42001 A.9.2, A.10.3).
describe("accounts.company_only", () => {
	const accounts = (patch: Partial<NonNullable<ControlEvidence["aiAccounts"]>>) => ({ aiAccounts: { ...goodEvidence().aiAccounts!, ...patch } });

	it("is not applicable before any computer has reported its AI accounts", () => {
		expect(run("accounts.company_only", accounts({ total: 0, company: 0 })).status).toBe("not_applicable");
		expect(run("accounts.company_only", { aiAccounts: undefined }).status).toBe("not_applicable");
	});

	it("is a gap while a personal or another organization's account is in use, with counts and no names", () => {
		const result = run("accounts.company_only", accounts({ total: 7, company: 4, personal: 2, otherOrg: 1, riskPeople: 2 }));
		expect(result.status).toBe("gap");
		expect(result.counts).toEqual({ readings: 7, company: 4, personal: 2, otherOrg: 1, unknown: 0, people: 2 });
		expect(result.reason).toBe("3 AI account readings are personal or another organization's, held by 2 people.");
		expect(result.evidence[0].href).toBe("/visibility/ai-accounts");
	});

	it("is met when every account seen is the company's, and says how many could not be classified", () => {
		expect(run("accounts.company_only", accounts({ total: 6, company: 5, unknown: 1 })).reason).toBe("Every AI account seen is the company's (5); 1 could not be classified.");
	});

	it("backs the ISO/IEC 42001 responsible use and suppliers controls", () => {
		const { POLICY_PACKS } = jest.requireActual("@/lib/platform/governance/policy-packs");
		const iso = POLICY_PACKS.find((p: { framework: string }) => p.framework === "iso_42001");
		const backed = iso.controls.filter((c: { evidence_checks?: string[] }) => (c.evidence_checks ?? []).includes("accounts.company_only")).map((c: { control_id: string }) => c.control_id);
		expect(backed.sort()).toEqual(["A.10.3", "A.9.2"]);
	});
});

// SHIELD: transports — releases between environments are evidence of deployment change control.
describe("transports.controlled", () => {
	const transports = (patch: Partial<NonNullable<ControlEvidence["transports"]>>) => ({ transports: { ...goodEvidence().transports!, ...patch } });

	it("is not applicable while the environment has no transports, so it never marks a control down", () => {
		expect(run("transports.controlled", transports({ total: 0, released: 0, rolledBack: 0, waiting: 0 })).status).toBe("not_applicable");
		expect(run("transports.controlled", { transports: undefined }).status).toBe("not_applicable");
	});

	it("is a gap when a release had no second person's approval, or a transport waited past the target", () => {
		const unapproved = run("transports.controlled", transports({ unapprovedReleases: 1 }));
		expect(unapproved.status).toBe("gap");
		expect(unapproved.counts).toMatchObject({ transports: 5, released: 3, unapproved: 1 });
		const overdue = run("transports.controlled", transports({ overdue: 2 }));
		expect(overdue.status).toBe("gap");
		expect(overdue.reason).toMatch(/14 days/);
		expect(overdue.evidence[0].href).toBe("/compliance/transports");
	});

	it("is met with releases approved by a second person", () => {
		expect(run("transports.controlled", {}).status).toBe("met");
	});

	it("backs ISO/IEC 42001 A.6.2.5 deployment", () => {
		const { POLICY_PACKS } = jest.requireActual("@/lib/platform/governance/policy-packs");
		const iso = POLICY_PACKS.find((p: { framework: string }) => p.framework === "iso_42001");
		const backed = iso.controls.filter((c: { evidence_checks?: string[] }) => (c.evidence_checks ?? []).includes("transports.controlled")).map((c: { control_id: string }) => c.control_id);
		expect(backed).toEqual(["A.6.2.5"]);
	});
});

// SHIELD: data lineage.
describe("data.lineage", () => {
	it("is not applicable while no flow was traced, a gap while a sensitive classification seen has no owner, and met otherwise", () => {
		expect(run("data.lineage", { dataLineage: { flows: 0, classifications: 0, unowned: [], blocked: 0, masked: 0 } }).status).toBe("not_applicable");
		expect(run("data.lineage", { dataLineage: undefined }).status).toBe("not_applicable");
		const gap = run("data.lineage", { dataLineage: { flows: 4, classifications: 3, unowned: ["email", "pii"], blocked: 1, masked: 0 } });
		expect(gap.status).toBe("gap");
		expect(gap.reason).toContain("email, pii");
		expect(gap.counts).toEqual({ flows: 4, classifications: 3, unowned: 2, blocked: 1, masked: 0 });
		const met = run("data.lineage");
		expect(met.status).toBe("met");
		expect(met.evidence).toEqual([expect.objectContaining({ href: "/compliance/data-lineage" })]);
	});

	it("backs ISO/IEC 42001 A.7.2 and A.7.5, EU AI Act Art. 10 and NIST AI RMF MEASURE-2.10", () => {
		const { CONTROL_EVIDENCE } = require("@/lib/platform/governance/controls/mapping");
		const { POLICY_PACKS } = require("@/lib/platform/governance/policy-packs");
		// SHIELD: EU AI Act — the pack declares its own checks now.
		expect(CONTROL_EVIDENCE["eu-ai-act"]).toBeUndefined();
		const eu = POLICY_PACKS.find((p: { framework: string }) => p.framework === "eu_ai_act");
		expect(eu.controls.find((c: { control_id: string }) => c.control_id === "Art.10").evidence_checks).toContain("data.lineage");
		const nist = POLICY_PACKS.find((p: { framework: string }) => p.framework === "nist_ai_rmf");
		expect(nist.controls.find((c: { control_id: string }) => c.control_id === "MEASURE-2.10").evidence_checks).toContain("data.lineage");
		const iso = POLICY_PACKS.find((p: { framework: string }) => p.framework === "iso_42001");
		for (const id of ["A.7.2", "A.7.5"]) expect(iso.controls.find((c: { control_id: string }) => c.control_id === id).evidence_checks).toContain("data.lineage");
	});
});

// SHIELD: dataset registry.
import type { DatasetCheckRow } from "@/lib/platform/datasets/evidence";

describe("datasets.governed", () => {
	const row = (patch: Partial<DatasetCheckRow> = {}): DatasetCheckRow => ({ id: "ds_x", name: "Eval set", status: "approved", missing: [], systemKeys: ["otel:support"], ...patch });

	it("is met when every dataset feeding an in-scope system is complete and approved, ignoring retired ones", () => {
		const met = run("datasets.governed");
		expect(met.status).toBe("met");
		expect(met.counts).toMatchObject({ inScope: 1, governed: 1, gaps: 0, systems: 1 });
		expect(met.evidence).toEqual([expect.objectContaining({ href: "/compliance/datasets" })]);
	});

	it("is not applicable when no registered dataset feeds an in-scope system", () => {
		expect(run("datasets.governed", { datasets: [] }).status).toBe("not_applicable");
		expect(run("datasets.governed", { datasets: undefined }).status).toBe("not_applicable");
		expect(run("datasets.governed", { datasets: [row({ systemKeys: ["tool:cursor"], missing: ["owner"] })] }).status).toBe("not_applicable");
	});

	it("names each in-scope dataset with what it lacks, unapproved ones included", () => {
		const gap = run("datasets.governed", { datasets: [row({ name: "Tickets", missing: ["owner", "license"] }), row({ name: "FAQ", status: "proposed" }), row({ name: "Good" })] });
		expect(gap.status).toBe("gap");
		expect(gap.counts).toMatchObject({ inScope: 3, governed: 1, gaps: 2 });
		expect(gap.reason).toContain("Tickets (owner, license)");
		expect(gap.reason).toContain("FAQ (approval)");
	});

	it("counts a system classified high-risk under the EU AI Act as in scope", () => {
		const e = goodEvidence();
		const highRisk = { ...e.euAiAct!.systems[0], assetKey: "tool:scorer", riskClass: "high_risk" as const };
		const result = CHECKS["datasets.governed"]({ ...e, euAiAct: { ...e.euAiAct!, systems: [highRisk] }, datasets: [row({ systemKeys: ["tool:scorer"], missing: ["quality"] })] });
		expect(result.status).toBe("gap");
	});

	it("is unavailable without the inventory, which decides what is in scope", () => {
		expect(run("datasets.governed", { inventory: null }).status).toBe("no_evidence");
	});

	it("backs EU AI Act Art. 10, ISO/IEC 42001 A.7.2–A.7.6 and NIST AI RMF MAP-2.3, MAP-4.1, MAP-4.2 and MEASURE-2.1", () => {
		const { euAiActPack } = jest.requireActual("@/lib/platform/governance/policy-packs/eu-ai-act");
		const { iso42001Pack } = jest.requireActual("@/lib/platform/governance/policy-packs/iso-42001");
		const { nistAiRmfPack } = jest.requireActual("@/lib/platform/governance/policy-packs/nist-ai-rmf");
		const checks = (pack: { controls: { control_id: string; evidence_checks?: string[] }[] }, id: string) => pack.controls.find((c) => c.control_id === id)!.evidence_checks;
		expect(checks(euAiActPack, "Art.10")).toContain("datasets.governed");
		for (const id of ["A.7.2", "A.7.3", "A.7.4", "A.7.5", "A.7.6"]) expect(checks(iso42001Pack, id)).toContain("datasets.governed");
		for (const id of ["MAP-2.3", "MAP-4.1", "MAP-4.2", "MEASURE-2.1"]) expect(checks(nistAiRmfPack, id)).toContain("datasets.governed");
	});
});

// SHIELD: third-party vendor oversight.
import type { VendorCheckRow } from "@/lib/platform/governance/vendors/assess";

describe("third_party.due_diligence and third_party.contract_terms", () => {
	const row = (patch: Partial<VendorCheckRow> = {}): VendorCheckRow => ({
		key: "vendor:acme",
		name: "Acme",
		recorded: true,
		applies: true,
		status: "current",
		dueDiligenceFailing: [],
		dueDiligenceExpiring: [],
		termsMissing: [],
		...patch,
	});
	const vendors = (rows: VendorCheckRow[], standardVersion: number | null = 3) => ({ vendors: { standardVersion, rows } });

	it("are met when every vendor in scope is current and has both terms, naming the standard version", () => {
		const dd = run("third_party.due_diligence");
		expect(dd.status).toBe("met");
		expect(dd.counts).toMatchObject({ vendors: 1, current: 1, gaps: 0, standardVersion: 2 });
		expect(dd.reason).toContain("procurement standard version 2");
		expect(dd.evidence).toEqual([expect.objectContaining({ href: "/compliance/vendors" })]);
		expect(run("third_party.contract_terms").status).toBe("met");
	});

	it("are not applicable with no vendor in scope, and absent evidence reads as none", () => {
		expect(run("third_party.due_diligence", vendors([row({ applies: false })])).status).toBe("not_applicable");
		expect(run("third_party.due_diligence", { vendors: undefined }).status).toBe("not_applicable");
		expect(run("third_party.contract_terms", vendors([])).status).toBe("not_applicable");
	});

	it("name vendors with missing or expired due diligence, and unrecorded vendors seen in traffic", () => {
		const gap = run("third_party.due_diligence", vendors([row({ name: "Milliman", dueDiligenceFailing: ["questionnaire", "assurance_report"] }), row({ name: "Mistral", recorded: false, dueDiligenceFailing: ["questionnaire"] }), row()], null));
		expect(gap.status).toBe("gap");
		expect(gap.counts).toMatchObject({ vendors: 3, gaps: 2, unrecorded: 1, standardVersion: 0 });
		expect(gap.reason).toContain("Milliman (Questionnaire, SOC 2 or ISO report)");
		expect(gap.reason).toContain("Mistral (Seen in AI traffic, not recorded)");
		expect(gap.reason).toContain("default baseline");
	});

	it("stay met while evidence is only expiring, and say so", () => {
		const met = run("third_party.due_diligence", vendors([row({ status: "expiring", dueDiligenceExpiring: ["insurance"] })]));
		expect(met.status).toBe("met");
		expect(met.counts).toMatchObject({ expiring: 1 });
		expect(met.reason).toContain("expiring soon");
	});

	it("find a gap for any contract without audit rights or the duty to cooperate", () => {
		const gap = run("third_party.contract_terms", vendors([row({ name: "Acme", termsMissing: ["regulatory_cooperation"] }), row({ name: "Beta", termsMissing: ["audit_rights", "regulatory_cooperation"] })]));
		expect(gap.status).toBe("gap");
		expect(gap.counts).toMatchObject({ vendors: 2, gaps: 2, noAuditRights: 1, noCooperation: 2 });
		expect(gap.reason).toContain("Beta (Audit rights, Regulatory cooperation)");
	});

	it("are unavailable without the inventory, which lists the vendors seen in traffic", () => {
		expect(run("third_party.due_diligence", { inventory: null }).status).toBe("no_evidence");
		expect(run("third_party.contract_terms", { inventory: null }).status).toBe("no_evidence");
	});

	it("back ISO/IEC 42001 A.10.3, NIST AI RMF GOVERN-6.1 and MANAGE-3.1, and SOC 2 CC9.2", () => {
		const { iso42001Pack } = jest.requireActual("@/lib/platform/governance/policy-packs/iso-42001");
		const { nistAiRmfPack } = jest.requireActual("@/lib/platform/governance/policy-packs/nist-ai-rmf");
		const { soc2SecureDevelopmentPack: soc2Pack } = jest.requireActual("@/lib/platform/governance/policy-packs/soc2");
		const checks = (pack: { controls: { control_id: string; evidence_checks?: string[] }[] }, id: string) => pack.controls.find((c) => c.control_id === id)!.evidence_checks;
		expect(checks(iso42001Pack, "A.10.3")).toEqual(expect.arrayContaining(["third_party.due_diligence", "third_party.contract_terms"]));
		expect(checks(nistAiRmfPack, "GOVERN-6.1")).toEqual(expect.arrayContaining(["third_party.due_diligence", "third_party.contract_terms"]));
		expect(checks(nistAiRmfPack, "MANAGE-3.1")).toContain("third_party.due_diligence");
		expect(checks(soc2Pack, "CC9.2")).toEqual(expect.arrayContaining(["third_party.due_diligence", "third_party.contract_terms"]));
	});
});
