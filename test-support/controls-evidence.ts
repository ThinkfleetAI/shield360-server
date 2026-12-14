import type { ControlEvidence } from "@/lib/platform/governance/controls/checks";
import type { FeedCounts } from "@/lib/platform/compliance/violations-feed";
import type { RepoPosture } from "@/lib/platform/ai-code/repo-posture";
import type { SoaEntry } from "@/lib/platform/governance/controls/types";
import { iso42001Pack } from "@/lib/platform/governance/policy-packs/iso-42001";
import { nistAiRmfPack } from "@/lib/platform/governance/policy-packs/nist-ai-rmf";
// SHIELD: EU AI Act.
import { euAiActPack } from "@/lib/platform/governance/policy-packs/eu-ai-act";
import { usFederalAiPack } from "@/lib/platform/governance/policy-packs/us-federal-ai";
import { ANNEX_IV_ITEMS, type EuSystem } from "@/lib/platform/governance/eu-ai-act/types";
import type { EuEvidence } from "@/lib/platform/governance/eu-ai-act/evidence";

export const NOW = new Date("2026-09-30T12:00:00.000Z");

export const counts = (patch: Partial<FeedCounts> = {}): FeedCounts => ({
	total: 0,
	blocked: 0,
	masked: 0,
	warned: 0,
	sentAnyway: 0,
	notEnforceable: 0,
	allowed: 0,
	...patch,
});

/** An environment where every check is met. */
export function goodEvidence(): ControlEvidence {
	return {
		now: NOW,
		window: { start: new Date(NOW.getTime() - 30 * 86_400_000), end: NOW },
		inventory: {
			lookbackDays: 90,
			summary: {
				total: 10,
				active: 8,
				byType: {} as never,
				notApproved: 0,
				unreviewed: 0,
				highRisk: 1,
				unowned: 0,
				rejectedInUse: 0,
				decisionsExpired: 0,
			},
			current: 10,
			rated: 10,
			ownership: { assets: 8, owned: 8 },
			review: { assets: 8, reviewed: 8 },
			vendors: { total: 2, owned: 2, decided: 2 },
			keys: { total: 3, withIssues: 0 },
			keyHygieneRead: true,
			// SHIELD: AI system impact assessments — two systems need one.
			impactScope: ["otel:support", "gateway:triage"],
		},
		approvedModels: { enabled: true, providers: 2, models: 3 },
		enforcement: {
			approvedModelsMode: "block",
			sensitive: [
				{ channel: "browser", kindsOn: 12, kindsTotal: 12, strongest: "block" },
				{ channel: "proxy", kindsOn: 12, kindsTotal: 12, strongest: "mask" },
				{ channel: "coding_agents", kindsOn: 8, kindsTotal: 12, strongest: "block" },
			],
			injectionMode: "block",
			gatewayInjectionMode: "warn",
			agentGuard: "block",
		},
		violations: {
			sensitive_data: counts({ total: 4, blocked: 3, masked: 1 }),
			prompt_injection: counts({ total: 2, blocked: 2 }),
			unapproved_model: counts({ total: 1, blocked: 1 }),
		},
		audit: { records: 120 },
		retention: { sources: 14, activeHolds: 1, traceRetentionDays: 400 },
		alerts: { rules: 2, channels: 1, coveredKinds: ["guard.sensitive_data", "prompt_injection.detected"] },
		evaluations: { configured: true, auto: true, byType: [{ evaluation: "hallucination", runs: 50, flagged: 2 }, { evaluation: "bias", runs: 20, flagged: 1 }] },
		sequencePolicies: { total: 6, active: 4, blocking: 1 },
		codingAgents: { sessions: 30, permissionsBypassed: 0, captureReduced: 0, subagentFanout: 1 },
		gateway: { total: 100, denied: 3 },
		devices: { machine: 5, browser: 4, proxy: 1 },
		// SHIELD: activity provenance.
		provenance: { actions: 400, attributed: 398 },
		// SHIELD: developer standards.
		repoPosture: { repositories: [goodRepo("github.com/acme/app"), goodRepo("github.com/acme/api")] },
		// SHIELD: code security — two targets scanned this month, nothing severe left open past triage.
		codeScans: { targets: 2, current: 2, stale: [], aiComponents: 3, openSevere: 1, overdue: 0, triageDays: 30, maxAgeDays: 30 },
		// SHIELD: Statement of Applicability — every ISO/IEC 42001 control applicable, owned, evidenced and reviewed.
		soa: {
			iso_42001: Object.fromEntries(iso42001Pack.controls.map((c) => [c.control_id, goodSoaEntry(c.control_id)])),
			// SHIELD: NIST AI RMF — every subcategory attested.
			nist_ai_rmf: Object.fromEntries(nistAiRmfPack.controls.map((c) => [c.control_id, goodSoaEntry(c.control_id, { framework: "nist_ai_rmf" })])),
			// SHIELD: EU AI Act — every Article attested the same way.
			eu_ai_act: Object.fromEntries(euAiActPack.controls.map((c) => [c.control_id, goodSoaEntry(c.control_id, { framework: "eu_ai_act" })])),
			// SHIELD: US federal (OMB, CISA) — every requirement attested the same way.
			us_federal_ai: Object.fromEntries(usFederalAiPack.controls.map((c) => [c.control_id, goodSoaEntry(c.control_id, { framework: "us_federal_ai" })])),
		},
		// SHIELD: EU AI Act — every record in order.
		euAiAct: goodEuEvidence(),
		// SHIELD: AI intake — requests decided, one waiting within the review target.
		intake: { total: 6, decided: 4, waiting: 1, overdue: 0, reviewTargetDays: 14 },
		// SHIELD: transports — released with a second person's approval, one waiting within the target.
		transports: { total: 5, released: 3, rolledBack: 1, waiting: 1, overdue: 0, unapprovedReleases: 0, reviewTargetDays: 14 },
		// SHIELD: AI account identity — every account seen is the company's.
		aiAccounts: { total: 5, company: 5, personal: 0, otherOrg: 0, unknown: 0, riskPeople: 0 },
		// SHIELD: Microsoft 365 Copilot — connected, interactions recorded.
		m365Copilot: { connectors: 1, auditOn: 1, failing: 0, licensed: 40, interactions: 320, labelled: 12 },
		// SHIELD: agent data gateway.
		dataGateway: { tables: 4, columns: 24, unconfirmed: 0, authorizations: 2, accesses: 12, denied: 3 },
		dataLineage: { flows: 9, classifications: 4, unowned: [], blocked: 2, masked: 5 },
		// SHIELD: dataset registry — one approved, complete dataset feeds an in-scope system; a retired one is ignored.
		datasets: [
			{ id: "ds_1", name: "Support tickets 2025", status: "approved", missing: [], systemKeys: ["otel:support"] },
			{ id: "ds_2", name: "Old FAQ", status: "retired", missing: ["owner"], systemKeys: ["otel:support"] },
		],
		// SHIELD: third-party vendor oversight — one vendor current against standard version 2; an offboarded one is out of scope.
		vendors: {
			standardVersion: 2,
			rows: [
				{ key: "vendor:openai", name: "OpenAI", recorded: true, applies: true, status: "current", dueDiligenceFailing: [], dueDiligenceExpiring: [], termsMissing: [] },
				{ key: "vendor:oldco", name: "OldCo", recorded: true, applies: false, status: "not_applicable", dueDiligenceFailing: ["questionnaire"], dueDiligenceExpiring: [], termsMissing: ["audit_rights"] },
			],
		},
		// SHIELD: agent authorization — every live agent enrolled, none overdue.
		agentAuthorization: { agents: 3, enrolled: 3, unenrolled: 0, overdueReviews: 0, reviews: 2, decisions: { allow: 40, deny: 3, needsApproval: 1 } },
		// SHIELD: agent tests red teaming — both targets red-teamed within the window, no critical test failing.
		agentTests: { targets: 2, redTeamed: 2, missing: 0, criticalFailing: 0, criticalFailures: 0, runs: 4, maxAgeDays: 30 },
		// SHIELD: AI risk register — risks recorded, every live one owned, reviewed on time and treated.
		riskRegister: { total: 6, live: 4, unowned: 0, overdueReview: 0, untreatedHigh: 0, acceptanceLapsed: 0 },
		budgets: { total: 5, enforcing: 3, perEntity: 4, scopes: 3, overrideRequests: 2, overrideDecisions: 2 },
		// SHIELD: agent identity coverage — three gateway agents and two coding agents, each with an active owner.
		agentOwnership: { agents: 5, owned: 5, ownerless: 0, orphaned: 0, unlinked: 0, inventoryRead: true, gaps: [] },
		// SHIELD: AI system impact assessments — both in-scope systems approved, reviews not yet due.
		impactAssessments: [
			{ assetKey: "otel:support", status: "approved", nextReviewDate: new Date(NOW.getTime() + 200 * 86_400_000).toISOString().slice(0, 10) },
			{ assetKey: "gateway:triage", status: "approved", nextReviewDate: new Date(NOW.getTime() + 30 * 86_400_000).toISOString().slice(0, 10) },
		],
	};
}

/** SHIELD: Statement of Applicability — an applicable control with an owner, evidence and a review thirty days ago. */
export function goodSoaEntry(controlId: string, patch: Partial<SoaEntry> = {}): SoaEntry {
	const lastReviewedAt = new Date(NOW.getTime() - 30 * 86_400_000).toISOString();
	return {
		framework: "iso_42001",
		controlId,
		applicability: "applicable",
		justification: "",
		owner: "AI governance team",
		evidenceRef: "https://wiki.example.com/ai/controls",
		reviewCadenceDays: 365,
		lastReviewedAt,
		reviewedBy: "Internal audit",
		reviewDueAt: new Date(Date.parse(lastReviewedAt) + 365 * 86_400_000).toISOString(),
		updatedAt: lastReviewedAt,
		...patch,
	};
}

/** SHIELD: developer standards — a repository whose settings meet every posture check, read a day ago. */
export function goodPosture(repoKey = "github.com/acme/app", patch: Partial<RepoPosture> = {}): RepoPosture {
	return {
		schemaVersion: 1,
		repoKey,
		branch: "main",
		readAt: new Date(NOW.getTime() - 86_400_000).toISOString(),
		archived: false,
		visibility: "private",
		protection: {
			protected: true,
			sources: ["classic"],
			requiredApprovals: 1,
			dismissStaleReviews: true,
			codeOwnerReviews: true,
			requiredStatusChecks: 2,
			enforceAdmins: true,
			forcePushBlocked: true,
			deletionBlocked: true,
		},
		codeowners: { present: true, errors: 0 },
		secretScanning: { enabled: true, pushProtection: true },
		dependencyAlerts: { enabled: true, securityUpdates: true, openCriticalHigh: 0 },
		codeScanning: { analyses: 5, lastAnalysisAt: new Date(NOW.getTime() - 2 * 86_400_000).toISOString(), tools: ["CodeQL"] },
		unreadable: {},
		...patch,
	};
}

export function goodRepo(repoKey: string, patch: Partial<RepoPosture> = {}) {
	return { repoKey, readAt: new Date(NOW.getTime() - 86_400_000).toISOString(), ok: true, posture: goodPosture(repoKey, patch) };
}

/** SHIELD: EU AI Act — one AI system as the evidence carries it. */
export function euSystem(patch: Partial<EuSystem> = {}): EuSystem {
	return {
		assetKey: "otel:support",
		assetName: "support-bot",
		assetType: "application",
		inInventory: true,
		purpose: "Answers customer questions",
		riskRated: true,
		riskClass: "minimal",
		systemRole: "deployer",
		annexIiiArea: null,
		annexI: false,
		creditOrInsurance: false,
		rationale: "",
		transparency: {},
		euDatabaseId: "",
		docRefs: {},
		reviewedAt: null,
		updatedAt: null,
		...patch,
	};
}

/**
 * SHIELD: EU AI Act — a provider and deployer whose records are all in order:
 * a high-risk system it provides (documented and registered), a high-risk
 * credit-scoring system it deploys (with a complete FRIA), a chatbot that
 * tells people it is AI, one incident reported in time, every member trained.
 */
export function goodEuEvidence(): EuEvidence {
	const docRefs = Object.fromEntries(ANNEX_IV_ITEMS.map((i) => [i, `https://docs.example.com/annex-iv/${i}`]));
	return {
		profile: { configured: true, roles: ["provider", "deployer"], publicBody: false, outsideEu: false, gpaiSystemicRisk: false, updatedAt: NOW.toISOString() },
		systems: [
			euSystem({ assetKey: "otel:support", assetName: "support-bot", riskClass: "limited", transparency: { interacts: true, informed: true } }),
			euSystem({ assetKey: "otel:hiring", assetName: "cv-screener", riskClass: "high_risk", systemRole: "provider", annexIiiArea: "employment", euDatabaseId: "EU-DB-0001", docRefs }),
			euSystem({ assetKey: "gateway:triage", assetName: "credit-triage", riskClass: "high_risk", systemRole: "deployer", annexIiiArea: "essential_services", creditOrInsurance: true }),
		],
		screening: { windowRequests: 2, windowScreened: 2, flagged: 1, flaggedApproved: 0 },
		incidents: { total: 1, open: 0, overdue: 0, lateInWindow: 0, reportedInWindow: 1 },
		literacy: { members: 10, covered: 10, percent: 100, targetPercent: 90 },
		assessments: {
			"otel:hiring": { oversight: true, friaMissing: [] },
			"gateway:triage": { oversight: true, friaMissing: [] },
		},
	};
}
