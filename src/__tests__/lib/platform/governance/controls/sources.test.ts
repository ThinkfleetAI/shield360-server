/**
 * @jest-environment node
 *
 * The reads behind control status: every read is scoped to the one database
 * config, a source that fails is named and left null (never zeros), and the
 * rest of the evidence is still read.
 */
const mockDb = {
	databaseConfig: { findUnique: jest.fn() },
	auditEvent: { count: jest.fn() },
	legalHold: { count: jest.fn() },
	alertRule: { findMany: jest.fn() },
	alertChannel: { findMany: jest.fn() },
	evaluationConfigs: { findUnique: jest.fn() },
	collectorDevice: { groupBy: jest.fn(), count: jest.fn(async () => 5) },
	// SHIELD: developer standards — repository posture on the scanner connectors.
	connectorInstance: { findMany: jest.fn() },
	// SHIELD: Statement of Applicability entries.
	controlApplicability: { findMany: jest.fn() },
	// SHIELD: AI intake.
	aiIntakeRequest: { count: jest.fn() },
	// SHIELD: AI system impact assessments.
	impactAssessment: { findMany: jest.fn(async () => []) },
	// SHIELD: transports.
	transport: { findMany: jest.fn(async () => []) },
	// SHIELD: AI risk register.
	aiRisk: { findMany: jest.fn(async (): Promise<unknown[]> => []) },
	// SHIELD: spend budgets and their overrides (SI RMF 2.0 resource-efficiency / override tracking).
	budget: { findMany: jest.fn(async (): Promise<unknown[]> => []) },
	budgetOverride: { count: jest.fn(async () => 0) },
};
// SHIELD: code security — scans are read by lib/security/code/governance.ts, tested on its own.
jest.mock("@/lib/security/code/governance", () => ({
	readCodeAiComponents: jest.fn(async () => []),
	readCodeScanEvidence: jest.fn(async () => ({ targets: 0, current: 0, stale: [], aiComponents: 0, openSevere: 0, overdue: 0, triageDays: 30, maxAgeDays: 30 })),
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/platform/governance/inventory", () => ({ getInventory: jest.fn() }));
jest.mock("@/lib/platform/governance/approved-models-policy", () => ({ getApprovedModelsPolicy: jest.fn() }));
jest.mock("@/lib/platform/collector/enforcement-store", () => ({ effectiveEnforcementPolicy: jest.fn() }));
jest.mock("@/lib/platform/compliance/violations-feed", () => ({
	FEED_CATEGORIES: ["sensitive_data", "ai_tool", "unapproved_model", "sequence", "prompt_injection"],
	getViolationFeed: jest.fn(),
}));
jest.mock("@/lib/platform/compliance/coding-agents", () => ({ getCodingAgentsCompliance: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/call-counts", () => ({ countGatewayCalls: jest.fn() }));
jest.mock("@/lib/platform/sequence-policies/store", () => ({ listPolicies: jest.fn() }));
// SHIELD: activity provenance.
jest.mock("@/lib/platform/provenance/queries", () => ({ provenanceCoverage: jest.fn(async () => ({ actions: 12, attributed: 12 })) }));
// SHIELD: whether the tenant's organisation records provenance (ProvenanceSetting).
jest.mock("@/lib/platform/provenance/setting", () => ({ provenanceRecordingFor: jest.fn(async () => true) }));
// SHIELD: activity provenance integrity.
jest.mock("@/lib/platform/provenance/verify", () => ({
	verifyProvenance: jest.fn(async () => ({
		ok: true,
		checked: 40,
		firstBrokenSeq: null,
		checkpoints: { checked: 2, valid: 2, failures: [] },
		categories: { ok: 40, erased: 1, expired: 0, writeFailed: 0, tampered: 0, signatureFailures: 0 },
	})),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// SHIELD: data lineage — read through its own module, tested in __tests__/lib/platform/data-lineage.
jest.mock("@/lib/platform/data-lineage/catalog", () => ({
	lineageEvidence: jest.fn(async () => ({ flows: 2, classifications: [{ key: "pii" }], unowned: [], outcomes: { allowed: 1, warned: 0, masked: 1, blocked: 0, error: 0 } })),
}));
// SHIELD: dataset registry — read through its own module, tested in __tests__/lib/platform/datasets.
jest.mock("@/lib/platform/datasets/store", () => ({ listDatasets: jest.fn(async () => []) }));
// SHIELD: third-party vendor oversight — read through its own module, tested in __tests__/lib/platform/governance/vendors.
jest.mock("@/lib/platform/governance/vendors/read", () => ({ readVendorEvidence: jest.fn(async () => ({ standardVersion: null, rows: [] })) }));
// SHIELD: AI account identity — no readings in these environments.
jest.mock("@/lib/platform/ai-accounts/signals", () => ({ readAccountRows: jest.fn(async () => []) }));
// SHIELD: Microsoft 365 Copilot — no connector in these environments unless a test says so.
const mockCopilotEvidence = jest.fn(async () => ({ connectors: 0, auditOn: 0, failing: 0, licensed: 0, interactions: 0, labelled: 0 }));
jest.mock("@/lib/platform/m365-copilot/read", () => ({ copilotEvidence: (...args: unknown[]) => mockCopilotEvidence(...(args as [])) }));
// SHIELD: agent data gateway.
jest.mock("@/lib/platform/data-gateway/store", () => ({
	dataGovernanceEvidence: jest.fn(async () => ({ tables: 0, columns: 0, unconfirmed: 0, authorizations: 0, accesses: 0, denied: 0 })),
}));
// SHIELD: agent authorization — no agents in these environments.
jest.mock("@/lib/platform/agent-authorization/evidence", () => ({
	agentAuthorizationEvidence: jest.fn(async () => ({ agents: 0, enrolled: 0, unenrolled: 0, overdueReviews: 0, killed: 0, reviews: 0, decisions: { allow: 0, deny: 0, needsApproval: 0 }, elevations: { requested: 0, approved: 0, rejected: 0 } })),
}));
// SHIELD: agent identity coverage — read over the inventory this read already has.
jest.mock("@/lib/platform/agent-authorization/coverage", () => ({
	agentOwnershipEvidence: jest.fn(async () => ({ agents: 0, owned: 0, ownerless: 0, orphaned: 0, unlinked: 0, inventoryRead: true, gaps: [] })),
}));

// SHIELD: agent tests red teaming — one target, red-teamed.
jest.mock("@/lib/agent-tests/evidence", () => ({
	redTeamEvidence: jest.fn(async () => ({ targets: 1, redTeamed: 1, missing: 0, criticalFailing: 0, criticalFailures: 0, runs: 2, maxAgeDays: 30 })),
}));

// SHIELD: EU AI Act — the records, and how long traces are kept.
const mockReadEuRaw = jest.fn(async () => ({
	profile: { configured: true, roles: ["deployer"], publicBody: false, outsideEu: false, gpaiSystemicRisk: false, updatedAt: null },
	rows: [],
	screening: { windowRequests: 0, windowScreened: 0, flagged: 0, flaggedApproved: 0 },
	incidents: { total: 0, open: 0, overdue: 0, lateInWindow: 0, reportedInWindow: 0 },
	literacy: { members: 4, covered: 4, percent: 100, targetPercent: 90 },
	assessments: {},
}));
jest.mock("@/lib/platform/governance/eu-ai-act/evidence", () => ({
	...jest.requireActual("@/lib/platform/governance/eu-ai-act/evidence"),
	readEuRaw: (...args: unknown[]) => mockReadEuRaw(...(args as [])),
}));
// SHIELD: compliance per app — the reads narrowed to one app, tested in __tests__/lib/platform/governance/app-compliance.
jest.mock("@/lib/platform/governance/app-compliance/queries", () => ({
	appViolationCounts: jest.fn(async () => ({ sensitive_data: { total: 3, blocked: 1, masked: 2, warned: 0, sentAnyway: 0, notEnforceable: 0, allowed: 0 } })),
	appEvaluationRuns: jest.fn(async () => [{ evaluation: "hallucination", runs: 4, flagged: 0 }]),
}));
jest.mock("@/lib/platform/otlp/retention", () => ({ rawRetentionMs: jest.fn(async () => ({ traces: 30 * 86_400_000, logs: null, metrics: null })) }));

import { readControlEvidence } from "@/lib/platform/governance/controls/sources";
import { redTeamEvidence } from "@/lib/agent-tests/evidence";
import { dataCollector } from "@/lib/platform/common";
import { getInventory } from "@/lib/platform/governance/inventory";
import { getApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";
import { effectiveEnforcementPolicy } from "@/lib/platform/collector/enforcement-store";
import { getViolationFeed } from "@/lib/platform/compliance/violations-feed";
import { getCodingAgentsCompliance } from "@/lib/platform/compliance/coding-agents";
import { countGatewayCalls } from "@/lib/platform/agent-gateway/call-counts";
import { listPolicies } from "@/lib/platform/sequence-policies/store";
import { DEFAULT_ENFORCEMENT_SETTINGS, effectiveSettings, enforcementView } from "@/lib/platform/collector/enforcement-settings";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const NOW = new Date("2026-09-30T12:00:00.000Z");

const asset = (key: string, type: string, patch: Record<string, unknown> = {}) => ({
	key,
	type,
	status: "approved",
	active: true,
	approval: "approved",
	record: null,
	findings: {},
	...patch,
});

beforeEach(() => {
	jest.clearAllMocks();
	mockDb.databaseConfig.findUnique.mockResolvedValue({ projectId: "proj_a", environment: "production", project: { organisationId: "org_a" } });
	mockDb.connectorInstance.findMany.mockResolvedValue([]);
	mockDb.controlApplicability.findMany.mockResolvedValue([]);
	mockDb.aiIntakeRequest.count.mockResolvedValue(0);
	mockDb.auditEvent.count.mockResolvedValue(42);
	mockDb.legalHold.count.mockResolvedValue(1);
	mockDb.alertRule.findMany.mockResolvedValue([{ type: "event", params: { kinds: ["prompt_injection.detected"] }, channelIds: ["ch1"] }]);
	mockDb.alertChannel.findMany.mockResolvedValue([{ id: "ch1" }]);
	mockDb.evaluationConfigs.findUnique.mockResolvedValue({ auto: true });
	mockDb.collectorDevice.groupBy.mockResolvedValue([
		{ kind: "machine", _count: { _all: 3 } },
		{ kind: "browser", _count: { _all: 2 } },
	]);
	mocked(dataCollector).mockResolvedValue({ data: [{ evaluation: "bias", runs: "7", flagged: "1" }] });
	mocked(getInventory).mockResolvedValue({
		lookbackDays: 90,
		summary: { total: 4, unowned: 1 },
		unavailable: [],
		assets: [
			asset("vendor:openai", "vendor", { record: { owner: "Ana", riskRating: "low", reviewedAt: "2026-01-10T00:00:00.000Z" } }),
			asset("vendor:acme", "vendor", { approval: "not_covered", record: { owner: "Ben", reviewedAt: "2025-06-01T00:00:00.000Z" } }),
			// Not seen in the lookback: in the register, but not counted for ownership or review.
			asset("model:idle", "model", { active: false }),
			asset("api_key:k1", "api_key", { findings: { keyIssues: ["stale"] } }),
			asset("tool:old", "tool", { status: "retired" }),
		],
	});
	mocked(getApprovedModelsPolicy).mockResolvedValue({ enabled: true, providers: ["openai"], models: [] });
	const settings = effectiveSettings(DEFAULT_ENFORCEMENT_SETTINGS, { approvedModelsMode: "block" });
	mocked(effectiveEnforcementPolicy).mockResolvedValue({ organisationId: "org_a", settings, view: enforcementView(settings) });
	mocked(getViolationFeed).mockResolvedValue({ byCategory: [{ category: "prompt_injection", total: 2, blocked: 2, masked: 0, warned: 0, sentAnyway: 0, notEnforceable: 0, allowed: 0 }] });
	mocked(getCodingAgentsCompliance).mockResolvedValue({ sessions: 3, permissionsBypassed: 1, captureReduced: 0, subagentFanout: 0 });
	mocked(countGatewayCalls).mockResolvedValue({ total: 10, denied: 2 });
	mocked(listPolicies).mockResolvedValue([
		{ enabled: true, mode: "block" },
		{ enabled: true, mode: "off" },
		{ enabled: false, mode: "warn" },
	]);
});

describe("readControlEvidence", () => {
	// SHIELD: activity provenance recording on (enabled.ts) unless a test says otherwise.
	beforeAll(() => {
		process.env.PROVENANCE_ENABLED = "true";
	});
	afterAll(() => {
		delete process.env.PROVENANCE_ENABLED;
	});

	it("reads every source for the one database config and the period", async () => {
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "7d", NOW);
		expect(unavailable).toEqual([]);
		// SHIELD: code security — the same environment, as of the window's end.
		expect(jest.requireMock("@/lib/security/code/governance").readCodeScanEvidence).toHaveBeenCalledWith("cfg_a", NOW);
		expect(evidence.codeScans).toEqual(expect.objectContaining({ targets: 0 }));
		expect(evidence.window).toEqual({ start: new Date(NOW.getTime() - 7 * 86_400_000), end: NOW });
		expect(getInventory).toHaveBeenCalledWith("cfg_a", NOW);
		// SHIELD: agent identity coverage — the same environment, over the inventory's own assets (no second read).
		const { agentOwnershipEvidence } = jest.requireMock("@/lib/platform/agent-authorization/coverage");
		expect(agentOwnershipEvidence).toHaveBeenCalledWith("cfg_a", expect.any(Array));
		expect(getInventory).toHaveBeenCalledTimes(1);
		expect(evidence.agentOwnership).toMatchObject({ agents: 0, inventoryRead: true });
		expect(getApprovedModelsPolicy).toHaveBeenCalledWith("cfg_a");
		expect(effectiveEnforcementPolicy).toHaveBeenCalledWith("cfg_a");
		expect(mocked(getViolationFeed).mock.calls[0][0]).toBe("cfg_a");
		expect(mocked(getCodingAgentsCompliance).mock.calls[0][0]).toBe("cfg_a");
		expect(mocked(countGatewayCalls).mock.calls[0][0]).toBe("cfg_a");
		expect(listPolicies).toHaveBeenCalledWith("cfg_a");
		expect(mocked(dataCollector).mock.calls[0][2]).toBe("cfg_a");
		expect(mockDb.collectorDevice.groupBy).toHaveBeenCalledWith(
			expect.objectContaining({ where: { databaseConfigId: "cfg_a", revokedAt: null, lastSeenAt: { gte: evidence.window.start } } })
		);
		expect(mockDb.legalHold.count).toHaveBeenCalledWith({ where: { databaseConfigId: "cfg_a", status: "active" } });
		// SHIELD: Statement of Applicability — only this config's entries.
		expect(mockDb.controlApplicability.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ databaseConfigId: "cfg_a" }) }));
		// SHIELD: AI intake — counted in this environment only.
		for (const [args] of mockDb.aiIntakeRequest.count.mock.calls) expect(args.where.databaseConfigId).toBe("cfg_a");
		expect(evidence.intake).toEqual({ total: 0, decided: 0, waiting: 0, overdue: 0, reviewTargetDays: 14 });
		expect(mockDb.evaluationConfigs.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: "cfg_a" } }));
		// The organisation and project come from the config, not from the request.
		expect(mockDb.auditEvent.count).toHaveBeenCalledWith({ where: { organisationId: "org_a", createdAt: { gte: evidence.window.start, lte: NOW } } });
		expect(mockDb.alertRule.findMany).toHaveBeenCalledWith(
			expect.objectContaining({ where: { projectId: "proj_a", organisationId: "org_a", enabled: true, OR: [{ databaseConfigId: null }, { databaseConfigId: "cfg_a" }] } })
		);
		expect(mockDb.alertChannel.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organisationId: "org_a", enabled: true } }));
		// SHIELD: agent tests red teaming — this config's targets, as of the window's end.
		expect(redTeamEvidence).toHaveBeenCalledWith("cfg_a", NOW);
		expect(evidence.agentTests).toEqual({ targets: 1, redTeamed: 1, missing: 0, criticalFailing: 0, criticalFailures: 0, runs: 2, maxAgeDays: 30 });
	});

	// SHIELD: AI risk register — this config's risks only, counted as the risks.managed check reads them.
	it("reads the risk register of the one database config", async () => {
		const day = 86_400_000;
		const risk = (patch: Record<string, unknown>) => ({
			id: `r${Math.random()}`, databaseConfigId: "cfg_a", title: "t", description: "", category: "other", likelihood: 2, impact: 2, status: "open", treatment: "mitigate",
			treatmentPlan: "", owner: "Ana", reviewDate: new Date(NOW.getTime() + 10 * day), assetKeys: [], source: "manual", autoKey: null, evidence: null, evidenceLastAt: null,
			acceptedByUserId: null, acceptedAt: null, acceptanceExpiresAt: null, acceptanceRationale: "", createdByUserId: null, updatedByUserId: null,
			createdAt: NOW, updatedAt: NOW, closedAt: null, ...patch,
		});
		mockDb.aiRisk.findMany.mockResolvedValueOnce([
			risk({}),
			risk({ owner: "" }),
			risk({ reviewDate: new Date(NOW.getTime() - day) }),
			risk({ likelihood: 5, impact: 4, treatment: null }),
			risk({ status: "closed", owner: "" }),
		]);
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "30d", NOW);
		expect(unavailable).toEqual([]);
		expect(mockDb.aiRisk.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: "cfg_a" } }));
		expect(evidence.riskRegister).toEqual({ total: 5, live: 4, unowned: 1, overdueReview: 1, untreatedHigh: 1, acceptanceLapsed: 0 });
	});

	it("names the risk register unavailable when it cannot be read", async () => {
		mockDb.aiRisk.findMany.mockRejectedValueOnce(new Error("connection refused"));
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "30d", NOW);
		expect(unavailable).toEqual(["risk_register"]);
		expect(evidence.riskRegister).toBeNull();
	});

	it("shapes the evidence the checks read", async () => {
		const { evidence } = await readControlEvidence("cfg_a", "30d", NOW);
		expect(evidence.inventory).toEqual(
			expect.objectContaining({
				current: 4,
				rated: 1,
				// Active and not retired: two vendors and the key. One review is within 365 days.
				ownership: { assets: 3, owned: 2 },
				review: { assets: 3, reviewed: 1 },
				vendors: { total: 2, owned: 2, decided: 1 },
				keys: { total: 1, withIssues: 1 },
				keyHygieneRead: true,
			})
		);
		expect(evidence.approvedModels).toEqual({ enabled: true, providers: 1, models: 0 });
		expect(evidence.enforcement).toEqual(expect.objectContaining({ approvedModelsMode: "block", injectionMode: "warn", agentGuard: expect.any(String) }));
		expect(evidence.violations).toEqual({ prompt_injection: expect.objectContaining({ total: 2, blocked: 2 }) });
		expect(evidence.audit).toEqual({ records: 42 });
		// SHIELD: EU AI Act Art. 19, 26(6) — traces kept 30 days, read from the table's TTL.
		expect(evidence.retention).toEqual({ sources: expect.any(Number), activeHolds: 1, traceRetentionDays: 30 });
		expect(evidence.retention!.sources).toBeGreaterThan(1);
		expect(evidence.alerts).toEqual({ rules: 1, channels: 1, coveredKinds: ["prompt_injection.detected"] });
		expect(evidence.evaluations).toEqual({ configured: true, auto: true, byType: [{ evaluation: "bias", runs: 7, flagged: 1 }] });
		expect(evidence.sequencePolicies).toEqual({ total: 3, active: 1, blocking: 1 });
		expect(evidence.gateway).toEqual({ total: 10, denied: 2 });
		expect(evidence.devices).toEqual({ machine: 3, browser: 2, proxy: 0 });
		expect(evidence.provenance).toEqual({
			actions: 12,
			attributed: 12,
			integrity: { ok: true, checked: 40, firstBrokenSeq: null, checkpointsValid: 2, checkpointFailures: 0, erased: 1, expired: 0, writeFailed: 0 },
		});
	});

	// SHIELD: log retention — the shorter of the traces and the log events counts.
	it("reads how long logs are kept as the shorter of the traces and the log events", async () => {
		const { rawRetentionMs } = jest.requireMock("@/lib/platform/otlp/retention") as { rawRetentionMs: jest.Mock };
		rawRetentionMs.mockResolvedValueOnce({ traces: 183 * 86_400_000, logs: 30 * 86_400_000, metrics: null });
		expect((await readControlEvidence("cfg_a", "30d", NOW)).evidence.retention?.traceRetentionDays).toBe(30);
		rawRetentionMs.mockResolvedValueOnce({ traces: 183 * 86_400_000, logs: 183 * 86_400_000, metrics: null });
		expect((await readControlEvidence("cfg_a", "30d", NOW)).evidence.retention?.traceRetentionDays).toBe(183);
		rawRetentionMs.mockResolvedValueOnce({ traces: null, logs: null, metrics: null });
		expect((await readControlEvidence("cfg_a", "30d", NOW)).evidence.retention?.traceRetentionDays).toBeNull();
	});

	it("reads provenance as disabled, without querying it, when recording is switched off", async () => {
		const { provenanceCoverage } = jest.requireMock("@/lib/platform/provenance/queries") as { provenanceCoverage: jest.Mock };
		provenanceCoverage.mockClear();
		process.env.PROVENANCE_ENABLED = "false";
		try {
			const { evidence } = await readControlEvidence("cfg_a", "30d", NOW);
			expect(evidence.provenance).toEqual({ actions: 0, attributed: 0, integrity: null, disabled: true });
			expect(provenanceCoverage).not.toHaveBeenCalled();
		} finally {
			process.env.PROVENANCE_ENABLED = "true";
		}
	});

	it("reads provenance as disabled, without querying it, when the organization does not record it", async () => {
		const { provenanceCoverage } = jest.requireMock("@/lib/platform/provenance/queries") as { provenanceCoverage: jest.Mock };
		const { provenanceRecordingFor } = jest.requireMock("@/lib/platform/provenance/setting") as { provenanceRecordingFor: jest.Mock };
		provenanceCoverage.mockClear();
		provenanceRecordingFor.mockResolvedValueOnce(false);
		const { evidence } = await readControlEvidence("cfg_a", "30d", NOW);
		expect(evidence.provenance).toEqual({ actions: 0, attributed: 0, integrity: null, disabled: true });
		expect(provenanceRecordingFor).toHaveBeenCalledWith("cfg_a");
		expect(provenanceCoverage).not.toHaveBeenCalled();
	});

	it("names a source that fails and leaves it null, and still reads the rest", async () => {
		mocked(getViolationFeed).mockRejectedValue(new Error("ClickHouse timed out"));
		mockDb.auditEvent.count.mockRejectedValue(new Error("connection refused"));
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "30d", NOW);
		expect(unavailable.sort()).toEqual(["audit", "violations"]);
		expect(evidence.violations).toBeNull();
		expect(evidence.audit).toBeNull();
		expect(evidence.inventory).not.toBeNull();
		expect(evidence.codingAgents).not.toBeNull();
	});

	it("SHIELD: reads the EU AI Act records for the config itself, joins them to the inventory and derives which Articles apply", async () => {
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "30d", NOW);
		expect(unavailable).toEqual([]);
		expect(mockReadEuRaw).toHaveBeenCalledWith("cfg_a", evidence.window, NOW);
		expect(evidence.euAiAct?.profile.roles).toEqual(["deployer"]);
		expect(Array.isArray(evidence.euAiAct?.systems)).toBe(true);
		// A deployer only: the provider's Articles are ruled out, AI literacy applies.
		expect(evidence.derivedApplicability?.eu_ai_act?.["Art.16"].applicable).toBe(false);
		expect(evidence.derivedApplicability?.eu_ai_act?.["Art.4"].applicable).toBe(true);
	});

	it("SHIELD: names the EU AI Act records unavailable when they cannot be read, and derives nothing", async () => {
		mockReadEuRaw.mockRejectedValueOnce(new Error("connection refused"));
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "30d", NOW);
		expect(unavailable).toContain("eu_ai_act");
		expect(evidence.euAiAct).toBeNull();
		expect(evidence.derivedApplicability).toBeUndefined();
	});

	it("marks key hygiene unread when the inventory could not read it", async () => {
		mocked(getInventory).mockResolvedValue({ lookbackDays: 90, summary: { total: 0 }, unavailable: ["key hygiene"], assets: [] });
		const { evidence } = await readControlEvidence("cfg_a", "30d", NOW);
		expect(evidence.inventory!.keyHygieneRead).toBe(false);
	});

	it("reads a missing evaluations or gateway table as empty, not as a failure", async () => {
		mocked(dataCollector).mockResolvedValue({ err: new Error("Code: 60. UNKNOWN_TABLE shield360_evaluation") });
		mocked(countGatewayCalls).mockRejectedValue(new Error("Table x doesn't exist"));
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "30d", NOW);
		expect(unavailable).toEqual([]);
		expect(evidence.evaluations!.byType).toEqual([]);
		expect(evidence.gateway).toEqual({ total: 0, denied: 0 });
	});

	it("finds no alert coverage for a config outside any project, without reading another's rules", async () => {
		mockDb.databaseConfig.findUnique.mockResolvedValue(null);
		const { evidence } = await readControlEvidence("cfg_a", "30d", NOW);
		expect(evidence.alerts).toEqual({ rules: 0, channels: 0, coveredKinds: [] });
		expect(mockDb.alertRule.findMany).not.toHaveBeenCalled();
		expect(mockDb.auditEvent.count).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ databaseConfigId: "cfg_a" }) }));
	});

	// SHIELD: developer standards — repository posture.
	it("reads repository posture only for the config's own project and environment", async () => {
		mockDb.databaseConfig.findUnique.mockResolvedValue({ projectId: "proj_a", environment: "staging", project: { organisationId: "org_a" } });
		mockDb.connectorInstance.findMany.mockResolvedValue([
			{
				id: "c1",
				settings: JSON.stringify({ target: "https://github.com/acme/app" }),
				metadata: JSON.stringify({ repoPosture: { at: NOW.toISOString(), ok: false, message: "GitHub rejected the token." } }),
			},
		]);
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "30d", NOW);
		expect(unavailable).toEqual([]);
		expect(mockDb.databaseConfig.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "cfg_a" } }));
		expect(mockDb.connectorInstance.findMany).toHaveBeenCalledWith(
			expect.objectContaining({ where: expect.objectContaining({ projectId: "proj_a", environment: "staging", category: "scanner" }) })
		);
		expect(evidence.repoPosture).toEqual({
			repositories: [{ repoKey: "github.com/acme/app", readAt: NOW.toISOString(), ok: false, message: "GitHub rejected the token.", posture: null }],
		});
	});

	it("reads no repositories, and no connectors, for a config outside any project", async () => {
		mockDb.databaseConfig.findUnique.mockResolvedValue(null);
		const { evidence } = await readControlEvidence("cfg_a", "30d", NOW);
		expect(evidence.repoPosture).toEqual({ repositories: [] });
		expect(mockDb.connectorInstance.findMany).not.toHaveBeenCalled();
	});

	it("names repository posture unavailable when the connectors cannot be read", async () => {
		mockDb.connectorInstance.findMany.mockRejectedValue(new Error("db down"));
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "30d", NOW);
		expect(unavailable).toEqual(["repo_posture"]);
		expect(evidence.repoPosture).toBeNull();
	});

	// SHIELD: Microsoft 365 Copilot.
	it("reads Microsoft 365 Copilot for the config itself over the window, and names it unavailable when it cannot", async () => {
		mockCopilotEvidence.mockResolvedValueOnce({ connectors: 1, auditOn: 1, failing: 0, licensed: 22, interactions: 300, labelled: 12, byApp: [] } as never);
		const first = await readControlEvidence("cfg_a", "30d", NOW);
		expect(first.evidence.m365Copilot).toEqual({ connectors: 1, auditOn: 1, failing: 0, licensed: 22, interactions: 300, labelled: 12 });
		expect(mockCopilotEvidence).toHaveBeenLastCalledWith("cfg_a", expect.objectContaining({ end: NOW }));
		mockCopilotEvidence.mockRejectedValueOnce(new Error("ClickHouse down"));
		const second = await readControlEvidence("cfg_a", "30d", NOW);
		expect(second.unavailable).toContain("m365_copilot");
		expect(second.evidence.m365Copilot).toBeNull();
	});
});

// SHIELD: data lineage.
describe("data lineage evidence", () => {
	it("reads the config's own lineage over the window, as counts and classification keys", async () => {
		const { lineageEvidence } = jest.requireMock("@/lib/platform/data-lineage/catalog");
		const { evidence } = await readControlEvidence("cfg_a", "7d", NOW);
		expect(lineageEvidence).toHaveBeenCalledWith("cfg_a", { start: new Date(NOW.getTime() - 7 * 86_400_000), end: NOW });
		expect(evidence.dataLineage).toEqual({ flows: 2, classifications: 1, unowned: [], blocked: 0, masked: 1 });
	});
});

// SHIELD: dataset registry.
describe("dataset registry evidence", () => {
	it("reads the config's own register, keeping each dataset's status, links and what it lacks — no free text", async () => {
		const { listDatasets } = jest.requireMock("@/lib/platform/datasets/store");
		listDatasets.mockResolvedValueOnce([
			{ id: "ds_1", name: "Tickets", status: "approved", missing: [], systems: [{ key: "otel:support", name: "Support" }], origin: "zendesk export", legalNotes: "DPIA ref 12" },
		]);
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "7d", NOW);
		expect(listDatasets).toHaveBeenCalledWith("cfg_a");
		expect(unavailable).not.toContain("datasets");
		expect(evidence.datasets).toEqual([{ id: "ds_1", name: "Tickets", status: "approved", missing: [], systemKeys: ["otel:support"] }]);
	});

	it("names the register unavailable when it cannot be read", async () => {
		const { listDatasets } = jest.requireMock("@/lib/platform/datasets/store");
		listDatasets.mockRejectedValueOnce(new Error("connection refused"));
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "7d", NOW);
		expect(unavailable).toContain("datasets");
		expect(evidence.datasets).toBeNull();
	});
});

// SHIELD: third-party vendor oversight.
describe("vendor oversight evidence", () => {
	it("reads the config's own records with the inventory's vendors from the one inventory read", async () => {
		const { readVendorEvidence } = jest.requireMock("@/lib/platform/governance/vendors/read");
		const rows = [{ key: "vendor:openai", name: "OpenAI", recorded: true, applies: true, status: "current", dueDiligenceFailing: [], dueDiligenceExpiring: [], termsMissing: [] }];
		readVendorEvidence.mockResolvedValueOnce({ standardVersion: 4, rows });
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "7d", NOW);
		expect(readVendorEvidence).toHaveBeenCalledWith("cfg_a", [expect.objectContaining({ key: "vendor:openai", owner: "Ana" }), expect.objectContaining({ key: "vendor:acme", owner: "Ben" })], NOW);
		expect(getInventory).toHaveBeenCalledTimes(1);
		expect(unavailable).not.toContain("vendors");
		expect(evidence.vendors).toEqual({ standardVersion: 4, rows });
	});

	it("names the vendors unavailable when they cannot be read", async () => {
		const { readVendorEvidence } = jest.requireMock("@/lib/platform/governance/vendors/read");
		readVendorEvidence.mockRejectedValueOnce(new Error("connection refused"));
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "7d", NOW);
		expect(unavailable).toContain("vendors");
		expect(evidence.vendors).toBeNull();
	});
});

// SHIELD: compliance per app, and SDK-only monitoring.
describe("evidence for one app", () => {
	const APP = { kind: "app" as const, assetKey: "otel:abc", serviceName: "checkout-api", name: "Checkout API" };
	beforeEach(() => {
		mocked(getInventory).mockResolvedValue({
			lookbackDays: 90,
			summary: { total: 3, unowned: 1 },
			unavailable: [],
			assets: [
				asset("otel:abc", "application", { record: { owner: "Ana", riskRating: "high", reviewedAt: "2026-09-01T00:00:00.000Z" } }),
				asset("otel:other", "application"),
				asset("vendor:openai", "vendor", { record: { owner: "Ana" } }),
			],
		});
	});

	it("reads guard, injection and evaluation evidence for the app's service name, never the environment's feed", async () => {
		const { appViolationCounts, appEvaluationRuns } = jest.requireMock("@/lib/platform/governance/app-compliance/queries");
		const { evidence, unavailable } = await readControlEvidence("cfg_a", "7d", NOW, undefined, APP);
		for (const source of ["violations", "evaluations", "inventory", "impact_assessments", "risk_register", "eu_ai_act"]) expect(unavailable).not.toContain(source);
		expect(appViolationCounts).toHaveBeenCalledWith("cfg_a", evidence.window, "checkout-api");
		expect(appEvaluationRuns).toHaveBeenCalledWith("cfg_a", evidence.window, "checkout-api");
		expect(getViolationFeed).not.toHaveBeenCalled();
		expect(evidence.violations).toEqual({ sensitive_data: expect.objectContaining({ total: 3 }) });
		expect(evidence.evaluations?.byType).toEqual([{ evaluation: "hallucination", runs: 4, flagged: 0 }]);
		expect(evidence.scope).toEqual(APP);
	});

	it("counts the app's own inventory record, and keeps the environment's vendors", async () => {
		const { evidence } = await readControlEvidence("cfg_a", "7d", NOW, undefined, APP);
		expect(evidence.inventory).toEqual(
			expect.objectContaining({ current: 1, rated: 1, ownership: { assets: 1, owned: 1 }, vendors: expect.objectContaining({ total: 1 }) })
		);
		expect(evidence.inventory?.summary.total).toBe(1);
	});

	it("keeps only the app's impact assessments and linked risks", async () => {
		mockDb.impactAssessment.findMany.mockResolvedValueOnce([
			{ assetKey: "otel:abc", status: "approved", nextReviewDate: null },
			{ assetKey: "otel:other", status: "approved", nextReviewDate: null },
		] as never);
		const { evidence } = await readControlEvidence("cfg_a", "7d", NOW, undefined, APP);
		expect((evidence.impactAssessments ?? []).map((r) => r.assetKey)).toEqual(["otel:abc"]);
	});

	it("is not SDK-only while a computer is enrolled in the organisation, and is when none is", async () => {
		expect((await readControlEvidence("cfg_a", "7d", NOW)).evidence.sdkOnly).toBeUndefined();
		expect(mockDb.collectorDevice.count).toHaveBeenCalledWith({ where: { revokedAt: null, databaseConfig: { project: { organisationId: "org_a" } } } });
		mockDb.collectorDevice.count.mockResolvedValueOnce(0);
		expect((await readControlEvidence("cfg_a", "7d", NOW)).evidence.sdkOnly).toBe(true);
		mockDb.collectorDevice.count.mockRejectedValueOnce(new Error("down"));
		expect((await readControlEvidence("cfg_a", "7d", NOW)).evidence.sdkOnly).toBeUndefined();
	});
});
