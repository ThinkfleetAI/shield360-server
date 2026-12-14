/**
 * @jest-environment node
 */
// SHIELD: background telemetry query results are purged with the organisation
// and on erasure; what that does is tested in telemetry/query-jobs.test.ts.
const mockPurgeQueryJobResults = jest.fn(async (..._args: unknown[]) => 2);
jest.mock("@/lib/platform/telemetry/query-jobs/run", () => ({
	purgeQueryJobResults: (...a: unknown[]) => mockPurgeQueryJobResults(...a),
}));
jest.mock("server-only", () => ({}));

const mockPrisma = {
	organisation: { findUnique: jest.fn(), update: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn() },
	databaseConfig: { findMany: jest.fn(), count: jest.fn(), deleteMany: jest.fn() },
	project: { findMany: jest.fn(), deleteMany: jest.fn() },
	legalHold: { findMany: jest.fn(), updateMany: jest.fn() },
	organisationUser: { findMany: jest.fn(), count: jest.fn() },
	dataExport: { findMany: jest.fn() },
	auditEvent: { deleteMany: jest.fn() },
	organisationTombstone: { create: jest.fn() },
	user: { delete: jest.fn() },
	$transaction: jest.fn(),
	$queryRawUnsafe: jest.fn(),
} as Record<string, any>;
for (const name of [
	"aPIKeys", "openGround", "databaseConfigInvitedUser", "clickhouseMigrations", "evaluationConfigs", "pricingConfigs", "computeClusterRate",
	"externalSecretStore", "agentGrant", "agentIdentity", "gatewayUserConnection", "toolResource", "gatewayWorkspace", "databaseConfigUser", "telemetrySource",
	"projectEnvironment", "role",
	// SHIELD: agent data gateway.
	"dataAuthorization", "dataDictionaryTable", "dataAccessRecord",
	// SHIELD: agent authorization.
	"agentAuthorizationDecision", "agentAccessReview", "agentElevationRequest", "agentAuthorizationProfile", "agentModelKey", "edgeDevice", "edgeDevicePairing", "agentKillRecord", "agentBlueprint", "agentMandatePayment", "agentMandate", "inboundAgentDecision", "inboundAgentPolicy", "agentPassport", "agentSigningKey", "agentSigner",
	// SHIELD: Copilot integration.
	"agentOAuthToken", "gatewayApproval", "gatewayApprovalRule",
	// SHIELD: Shield Protect.
	"agentActionPolicy", "gatewayActionReservation", "gatewayAction",
	// SHIELD: cost per end customer.
	"endCustomerUsagePush", "endCustomerRevenue", "endCustomer", "endCustomerSettings", "aiSecurityAppPolicy", "aiSecurityToolPin", "retentionPurgeJob",
	// SHIELD: runtime protection.
	"raspSetting", "virtualPatchProtection", "virtualPatchProtectionStat", "virtualPatchVerification", "securityJourneyItem", "securityJourneyComment", "containmentPolicy", "virtualPatchDraft", "raspEnvironmentDefaults", "raspQueueDecision", "raspCustomRule", "collectorProtection",
	"raspVulnerabilityStatus", "raspLearningSuggestion", "raspLearningSettings", "raspBehaviorProfile", "raspBehaviorObservation", "raspBehaviorEntry", "ingestSpool",
	// SHIELD: Shield360 Edge.
	"hostDetection", "hostAction", "hostBlockResult", "hostAgent", "hostAgentSettings", "edgeEnrollmentToken", "edgeInstance", "edgeSettings", "edgeFirewallSettings", "edgeNetworkFirewallSettings", "edgeHoneypotSettings", "edgeCrawlerSettings", "edgeContextKey", "edgeUsageHour", "edgeFlaggedClient", "capturedCredential",
	// SHIELD: response rules.
	"responseAction", "responseAllowEntry", "responseRule", "responseRuleRun", "responseSettings", "organisationNetwork", "commandCenterAcknowledgement",
	// SHIELD: Defend.
	"defendEvent", "defendApp", "defendSettings", "uploadProtectionSetting", "uploadScannerStatus",
	// SHIELD: SOAR playbooks, threat intel and risk scoring.
	"securityPlaybook", "securityPlaybookSettings", "threatIntelMatch", "threatIntelIndicator", "threatIntelFeed", "securityEntityRisk", "securityAutomationState", "agentRogueScore", "agentRogueScoreHistory", "agentContainment", "attackChain", "aiDefenseRun", "aiDefenseSettings", "redTeamTarget", "redTeamSettings",
	// SHIELD: behavior learning.
	"behaviorProfile", "behaviorAnomaly", "behaviorPattern", "behaviorLearnState", "behaviorProtectSettings",
	// SHIELD: account protection.
	"accountProtectionConfig",
]) {
	mockPrisma[name] = { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) };
}
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));

const writeAuditEvent = jest.fn();
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: (...a: unknown[]) => writeAuditEvent(...a) }));
jest.mock("@/lib/scheduler/lease", () => ({
	withLease: async (_n: string, _t: number, task: () => Promise<unknown>) => ({ ran: true, result: await task() }),
}));

const chCommand = jest.fn();
const chRows = jest.fn();
jest.mock("@/lib/offboarding/clickhouse", () => ({
	chCommand: (...a: unknown[]) => chCommand(...a),
	chRows: (...a: unknown[]) => chRows(...a),
	adminTarget: () => ({ host: "clickhouse", port: "8123", database: "default", username: "admin", password: "x" }),
}));
const removeArchive = jest.fn();
jest.mock("@/lib/offboarding/storage", () => ({ removeArchive: (...a: unknown[]) => removeArchive(...a) }));

import { deleteOrganisationData, runDueDeletions } from "@/lib/offboarding/deletion";
import { POSTGRES_MODELS, type ModelClass } from "@/lib/offboarding/postgres-models";

const NOW = new Date("2026-10-30T00:00:00Z");
const DUE_ORG = {
	id: "org1",
	terminatedAt: new Date("2026-09-30T00:00:00Z"),
	terminationReason: "owner_closed",
	deletionScheduledFor: new Date("2026-10-30T00:00:00Z"),
	deletionBlockedReason: null,
};
const TENANT_CONFIG = {
	id: "cfg1",
	host: "clickhouse",
	port: "8123",
	database: "shield360_t_proja",
	username: "t_proja",
	password: "x",
	query: null,
	projectId: "projA",
};

const env = { ...process.env };
beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...env, SHIELD360_EDITION: "cloud", INIT_DB_PASSWORD: "admin", INIT_DB_HOST: "clickhouse" };
	mockPrisma.organisation.findUnique.mockResolvedValue(DUE_ORG);
	mockPrisma.organisation.update.mockResolvedValue({});
	mockPrisma.organisation.deleteMany.mockResolvedValue({ count: 1 });
	mockPrisma.databaseConfig.findMany.mockImplementation(async (args: { select: Record<string, boolean> }) =>
		args.select.host ? [TENANT_CONFIG] : [{ id: "cfg1" }]
	);
	mockPrisma.databaseConfig.count.mockResolvedValue(0);
	mockPrisma.databaseConfig.deleteMany.mockResolvedValue({ count: 1 });
	mockPrisma.project.findMany.mockResolvedValue([{ id: "projA" }]);
	mockPrisma.project.deleteMany.mockResolvedValue({ count: 1 });
	mockPrisma.legalHold.findMany.mockResolvedValue([]);
	mockPrisma.legalHold.updateMany.mockResolvedValue({ count: 0 });
	mockPrisma.organisationUser.findMany.mockResolvedValue([{ userId: "u1" }]);
	mockPrisma.organisationUser.count.mockResolvedValue(0);
	mockPrisma.dataExport.findMany.mockResolvedValue([{ storageKey: "cexport1234567.tar.gz" }]);
	mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
		fn({ $queryRawUnsafe: mockPrisma.$queryRawUnsafe, auditEvent: { deleteMany: async () => ({ count: 7 }) } })
	);
	mockPrisma.organisationTombstone.create.mockResolvedValue({});
	mockPrisma.user.delete.mockResolvedValue({});
	chCommand.mockResolvedValue(undefined);
	chRows.mockResolvedValue([]);
});
afterAll(() => {
	process.env = env;
});

describe("deleteOrganisationData", () => {
	it("skips an organization with an active legal hold, records why, and touches nothing", async () => {
		mockPrisma.legalHold.findMany.mockResolvedValue([{ id: "hold1" }]);
		const outcome = await deleteOrganisationData("org1", NOW);
		expect(outcome).toEqual({ status: "held", holds: 1 });
		expect(chCommand).not.toHaveBeenCalled();
		expect(mockPrisma.organisation.deleteMany).not.toHaveBeenCalled();
		expect(mockPrisma.organisation.update).toHaveBeenCalledWith({
			where: { id: "org1" },
			data: { deletionBlockedReason: "legal_hold:1", deletionCheckedAt: NOW },
		});
		expect(writeAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({ action: "organisation.deletion.held", outcome: "denied" }),
			{ actorType: "system", organisationId: "org1" }
		);
		// Holds are found by organisation and by any of its configs.
		expect(mockPrisma.legalHold.findMany.mock.calls[0][0].where).toEqual({
			status: "active",
			OR: [{ organisationId: "org1" }, { databaseConfigId: { in: ["cfg1"] } }],
		});
	});

	it("fails, to be retried, when an export archive cannot be removed from storage", async () => {
		removeArchive.mockRejectedValueOnce(new Error("AccessDenied"));
		const outcome = await deleteOrganisationData("org1", NOW);
		expect(outcome).toEqual({ status: "failed", error: "AccessDenied" });
		expect(mockPrisma.organisation.deleteMany).not.toHaveBeenCalled();
		expect(mockPrisma.organisationTombstone.create).not.toHaveBeenCalled();
		expect(mockPrisma.organisation.update).toHaveBeenCalledWith({
			where: { id: "org1" },
			data: { deletionBlockedReason: "failed", deletionCheckedAt: NOW },
		});
	});

	it("does nothing before the deletion date", async () => {
		mockPrisma.organisation.findUnique.mockResolvedValue({ ...DUE_ORG, deletionScheduledFor: new Date("2026-11-01T00:00:00Z") });
		expect(await deleteOrganisationData("org1", NOW)).toEqual({ status: "not-due" });
		expect(chCommand).not.toHaveBeenCalled();
	});

	it("does nothing to an organization that was never closed", async () => {
		mockPrisma.organisation.findUnique.mockResolvedValue({ ...DUE_ORG, terminatedAt: null, deletionScheduledFor: null });
		expect(await deleteOrganisationData("org1", NOW)).toEqual({ status: "not-due" });
	});

	it("drops only the organization's own tenant database, then deletes records and leaves a tombstone", async () => {
		const outcome = await deleteOrganisationData("org1", NOW);
		expect(outcome.status).toBe("deleted");
		const statements = chCommand.mock.calls.map(([, sql]) => sql as string);
		// SHIELD: the tenant's quota and SELECT-only login go with its database.
		// SHIELD: background query results go with the export archives.
		expect(mockPurgeQueryJobResults).toHaveBeenCalled();
		expect(statements).toEqual([
			"DROP DATABASE IF EXISTS `shield360_t_proja` SYNC",
			"DROP QUOTA IF EXISTS t_proja_quota",
			"DROP USER IF EXISTS t_proja_ro",
			"DROP QUOTA IF EXISTS t_proja_bg_quota",
			"DROP USER IF EXISTS t_proja_bg",
			"DROP USER IF EXISTS `t_proja`",
		]);
		expect(removeArchive).toHaveBeenCalledWith("cexport1234567.tar.gz");
		expect(mockPrisma.$queryRawUnsafe).toHaveBeenCalledWith("SELECT set_config('shield360.audit_purge', 'on', true)");
		expect(mockPrisma.organisation.deleteMany).toHaveBeenCalledWith({ where: { id: "org1" } });
		expect(mockPrisma.user.delete).toHaveBeenCalledWith({ where: { id: "u1" } });
		expect(mockPrisma.organisationTombstone.create).toHaveBeenCalledWith({
			data: expect.objectContaining({ organisationId: "org1", deletedAt: NOW, reason: "owner_closed" }),
		});
		// Held-release records lose the people they named; they cannot be deleted.
		expect(mockPrisma.legalHold.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({ where: { organisationId: "org1", status: { not: "active" } } })
		);
	});

	it("deletes every model the classification says it deletes explicitly", async () => {
		const auditDelete = jest.fn().mockResolvedValue({ count: 0 });
		mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
			fn({ $queryRawUnsafe: mockPrisma.$queryRawUnsafe, auditEvent: { deleteMany: auditDelete } })
		);
		expect((await deleteOrganisationData("org1", NOW)).status).toBe("deleted");
		const explicit = Object.entries(POSTGRES_MODELS as Record<string, ModelClass>)
			.filter(([, cls]) => cls.deletion.kind === "explicit")
			.map(([name]) => name);
		expect(explicit.length).toBeGreaterThan(10);
		for (const model of explicit) {
			const delegate = model[0].toLowerCase() + model.slice(1);
			const called =
				model === "AuditEvent"
					? auditDelete.mock.calls.length > 0
					: model === "User"
						? mockPrisma.user.delete.mock.calls.length > 0
						: (mockPrisma[delegate]?.deleteMany?.mock.calls.length ?? 0) > 0;
			expect([model, called]).toEqual([model, true]);
		}
	});

	it("keeps an account that still belongs to another organization", async () => {
		mockPrisma.organisationUser.count.mockResolvedValue(1);
		await deleteOrganisationData("org1", NOW);
		expect(mockPrisma.user.delete).not.toHaveBeenCalled();
	});

	it("never drops a database another organization uses: only its own rows go", async () => {
		// Another organisation's config names the same database.
		mockPrisma.databaseConfig.count.mockResolvedValue(1);
		chRows
			.mockResolvedValueOnce([
				{ name: "shield360_collector_usage", engine: "MergeTree" },
				{ name: "otel_traces", engine: "MergeTree" },
			])
			.mockResolvedValueOnce([
				{ table: "shield360_collector_usage", name: "database_config_id" },
				{ table: "otel_traces", name: "TraceId" },
			]);
		await deleteOrganisationData("org1", NOW);
		const statements = chCommand.mock.calls.map(([, sql]) => sql as string);
		expect(statements).toEqual(["ALTER TABLE `shield360_collector_usage` DELETE WHERE database_config_id IN ('cfg1')"]);
		expect(statements.join(" ")).not.toMatch(/DROP|TRUNCATE|otel_traces/);
	});

	it("refuses to drop a database that is not a tenant database of this organization", async () => {
		// The name matches the tenant pattern, but the project is not this organisation's.
		mockPrisma.project.findMany.mockResolvedValue([]);
		const outcome = await deleteOrganisationData("org1", NOW);
		expect(outcome.status).toBe("failed");
		expect(chCommand).not.toHaveBeenCalled();
		// Nothing in PostgreSQL is touched when ClickHouse did not finish.
		expect(mockPrisma.organisation.deleteMany).not.toHaveBeenCalled();
		expect(mockPrisma.organisation.update).toHaveBeenCalledWith({
			where: { id: "org1" },
			data: { deletionBlockedReason: "failed", deletionCheckedAt: NOW },
		});
	});

	it("is safe to run again: an organization already deleted is reported missing", async () => {
		mockPrisma.organisation.findUnique.mockResolvedValue(null);
		expect(await deleteOrganisationData("org1", NOW)).toEqual({ status: "missing" });
		expect(chCommand).not.toHaveBeenCalled();
	});

	it("accepts the tombstone an interrupted earlier run already wrote", async () => {
		mockPrisma.organisationTombstone.create.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
		const outcome = await deleteOrganisationData("org1", NOW);
		expect(outcome.status).toBe("deleted");
	});
});

describe("runDueDeletions", () => {
	it("asks only for closed organizations whose date has passed", async () => {
		mockPrisma.organisation.findMany.mockResolvedValue([{ id: "org1" }]);
		const result = await runDueDeletions(NOW);
		expect(mockPrisma.organisation.findMany.mock.calls[0][0].where).toEqual({
			terminatedAt: { not: null },
			deletionScheduledFor: { lte: NOW },
		});
		expect(result).toEqual({ ran: true, results: { org1: "deleted" } });
	});
});
