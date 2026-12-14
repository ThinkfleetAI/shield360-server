import "server-only";

import prisma from "@/lib/prisma";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { writeAuditEvent } from "@/lib/audit/record";
import { TENANT_COLUMN } from "@/lib/platform/collector/tenant";
import { withLease } from "@/lib/scheduler/lease";
import { tenantDatabaseName, tenantReadUserName, tenantUserName } from "@/lib/tenancy/provision-names";
import { tenantGuardrailDropStatements } from "@/lib/tenancy/clickhouse-guardrails";
import { adminTarget, chCommand } from "@/lib/offboarding/clickhouse";
import { organisationDatabases, SAFE_IDENTIFIER, type OrganisationDatabase } from "@/lib/offboarding/databases";
import { removeArchive } from "@/lib/offboarding/storage";
import { ident, listShield360Tables } from "@/lib/offboarding/tables";
import { consoleLog } from "@/utils/log";

// Deleting a closed organisation's data.
//
// Runs daily. An organisation whose deletion date has passed has its
// ClickHouse data removed, then its PostgreSQL records, and leaves behind a
// tombstone: its id, when it was closed and deleted, and how much went.
//
// Two things stop it, and both are checked every run:
//
//   - An active legal hold anywhere in the organisation. The organisation is
//     left exactly as it is, the reason is recorded on it (the owner sees it
//     in settings) and in the audit log, and the next run looks again.
//   - Anything failing in ClickHouse. PostgreSQL is only touched after every
//     database is dealt with, so a failure leaves the organisation in place
//     for the next run to finish; every step is safe to repeat.
//
// Which PostgreSQL models are deleted here, which go by cascade and which are
// kept is recorded in postgres-models.ts; the tests hold this file to it.
//
// It never touches a database another organisation uses: databases.ts decides
// what may be dropped, cleared or only filtered, and the checks are repeated
// here immediately before anything irreversible.

const LEASE = "organisation-deletion";
const LEASE_TTL_MS = 10 * 60_000;

export type DeletionOutcome =
	| { status: "deleted"; counts: Record<string, unknown> }
	| { status: "held"; holds: number }
	| { status: "not-due" }
	| { status: "missing" }
	| { status: "failed"; error: string };

/** Active legal holds that concern the organisation, by its id or by any of its configs. */
export async function activeHolds(organisationId: string): Promise<{ id: string }[]> {
	const configIds = (
		await prisma.databaseConfig.findMany({ where: { project: { organisationId } }, select: { id: true } })
	).map((c) => c.id);
	return prisma.legalHold.findMany({
		where: {
			status: "active",
			OR: [{ organisationId }, ...(configIds.length ? [{ databaseConfigId: { in: configIds } }] : [])],
		},
		select: { id: true },
	});
}

async function systemAudit(organisationId: string, action: string, outcome: "success" | "denied" | "failed", metadata: Record<string, unknown>) {
	await writeAuditEvent(
		{ category: "change", action, outcome, targetType: "organisation", targetId: organisationId, metadata },
		{ actorType: "system", organisationId }
	);
}

/**
 * The last check before a DROP DATABASE: the name is the tenant name of one
 * of this organisation's projects, and no config anywhere outside the
 * organisation names it. Throws rather than returning, so nothing past it
 * runs on a database that fails.
 */
async function assertDroppable(db: OrganisationDatabase, organisationId: string) {
	if (!SAFE_IDENTIFIER.test(db.database)) throw new Error(`Refusing to drop "${db.database}": not a plain identifier`);
	const projects = await prisma.project.findMany({
		where: { id: { in: db.projectIds }, organisationId },
		select: { id: true },
	});
	if (!projects.some((p) => tenantDatabaseName(p.id) === db.database)) {
		throw new Error(`Refusing to drop "${db.database}": not a tenant database of this organization`);
	}
	const foreign = await prisma.databaseConfig.count({
		where: { database: db.database, NOT: { project: { organisationId } } },
	});
	if (foreign > 0) throw new Error(`Refusing to drop "${db.database}": another organization uses it`);
}

async function disposeClickHouse(organisationId: string, databases: OrganisationDatabase[]) {
	const report: Record<string, unknown> = {};
	for (const db of databases) {
		if (db.disposal === "skip") {
			report[db.key] = { disposal: "skip", reason: db.reason };
			continue;
		}
		if (db.disposal === "drop") {
			// SHIELD: plans — the administrator of the server it is on (paid or free).
			const admin = adminTarget(db.target.host, db.target.port);
			if (!admin) throw new Error(`Cannot drop "${db.database}": no ClickHouse administrator configured`);
			await assertDroppable(db, organisationId);
			await chCommand(admin, `DROP DATABASE IF EXISTS ${ident(db.database)} SYNC`);
			for (const projectId of db.projectIds) {
				if (tenantDatabaseName(projectId) !== db.database) continue;
				const user = tenantUserName(projectId);
				if (!SAFE_IDENTIFIER.test(user)) continue;
				// SHIELD: its quota and SELECT-only login go with it.
				for (const statement of tenantGuardrailDropStatements({ username: user, readUsername: tenantReadUserName(user) })) {
					await chCommand(admin, statement);
				}
				await chCommand(admin, `DROP USER IF EXISTS ${ident(user)}`);
			}
			report[db.key] = { disposal: "drop" };
			continue;
		}
		const tables = await listShield360Tables(db.target);
		if (db.disposal === "truncate") {
			// Re-checked: nobody outside the organisation may have started using
			// the database since it was classified.
			const foreign = await prisma.databaseConfig.count({
				where: { database: db.database, NOT: { project: { organisationId } } },
			});
			if (foreign > 0) throw new Error(`Refusing to clear "${db.database}": another organization uses it`);
			for (const table of tables) await chCommand(db.target, `TRUNCATE TABLE IF EXISTS ${ident(table.name)}`);
			report[db.key] = { disposal: "truncate", tables: tables.length };
			continue;
		}
		// Shared: only rows that carry this organisation's configs.
		const tenant = `${TENANT_COLUMN} IN (${db.configIds.map((id) => `'${esc(id)}'`).join(", ")})`;
		const skipped: string[] = [];
		let filtered = 0;
		for (const table of tables) {
			if (!table.hasTenantColumn) {
				skipped.push(table.name);
				continue;
			}
			await chCommand(db.target, `ALTER TABLE ${ident(table.name)} DELETE WHERE ${tenant}`, { mutations_sync: "2" });
			filtered += 1;
		}
		report[db.key] = { disposal: "rows", tables: filtered, skippedWithoutTenantColumn: skipped };
	}
	return report;
}

async function deletePostgres(organisationId: string): Promise<Record<string, number>> {
	const configIds = (
		await prisma.databaseConfig.findMany({ where: { project: { organisationId } }, select: { id: true } })
	).map((c) => c.id);
	const memberUserIds = (
		await prisma.organisationUser.findMany({ where: { organisationId }, select: { userId: true } })
	).map((m) => m.userId);
	const byConfig = { databaseConfigId: { in: configIds } };
	const counts: Record<string, number> = {};
	const tally = async (name: string, op: Promise<{ count: number }>) => {
		counts[name] = (await op).count;
	};

	// Export archives first: their records go with the organisation.
	const exports = await prisma.dataExport.findMany({ where: { organisationId }, select: { storageKey: true } });
	// Awaited: if storage refuses, deletion fails and is retried tomorrow
	// rather than reporting archives gone that are not.
	for (const e of exports) await removeArchive(e.storageKey);
	counts.exports = exports.length;
	// SHIELD: background telemetry query results (telemetry/query-jobs) — files
	// in the same store, removed the same way before their records go.
	const { purgeQueryJobResults } = await import("@/lib/platform/telemetry/query-jobs/run");
	counts.queryJobResults = await purgeQueryJobResults(organisationId);

	// The audit log is append-only; deletion is the one path allowed to purge
	// it, through the switch the trigger was written with.
	counts.auditEvents = await prisma.$transaction(async (tx) => {
		await tx.$queryRawUnsafe("SELECT set_config('shield360.audit_purge', 'on', true)");
		const result = await tx.auditEvent.deleteMany({
			where: { OR: [{ organisationId }, ...(configIds.length ? [byConfig] : [])] },
		});
		return result.count;
	});

	// Legal holds cannot be deleted (the database refuses). Only released ones
	// can be here; the people they named are removed from them.
	await tally(
		"legalHoldsRedacted",
		prisma.legalHold.updateMany({
			where: { organisationId, status: { not: "active" } },
			data: { custodians: [], description: null, createdByEmail: null, releasedByEmail: null, releaseReason: null, preservedCounts: {} },
		})
	);

	// Rows keyed by config without a cascade, then the configs themselves.
	await tally("apiKeys", prisma.aPIKeys.deleteMany({ where: byConfig }));
	await tally("openground", prisma.openGround.deleteMany({ where: byConfig }));
	await tally("databaseConfigInvites", prisma.databaseConfigInvitedUser.deleteMany({ where: byConfig }));
	await tally("clickhouseMigrations", prisma.clickhouseMigrations.deleteMany({ where: byConfig }));
	await tally("evaluationConfigs", prisma.evaluationConfigs.deleteMany({ where: byConfig }));
	await tally("pricingConfigs", prisma.pricingConfigs.deleteMany({ where: byConfig }));
	// SHIELD: compute cost — the project's own cluster rates.
	await tally("computeClusterRates", prisma.computeClusterRate.deleteMany({ where: byConfig }));
	await tally("externalSecretStores", prisma.externalSecretStore.deleteMany({ where: byConfig }));
	await tally("agentGrants", prisma.agentGrant.deleteMany({ where: byConfig }));
	// SHIELD: Copilot integration — OAuth tokens and approvals of the config's agents.
	await tally("agentOAuthTokens", prisma.agentOAuthToken.deleteMany({ where: byConfig }));
	await tally("gatewayApprovals", prisma.gatewayApproval.deleteMany({ where: byConfig }));
	await tally("gatewayApprovalRules", prisma.gatewayApprovalRule.deleteMany({ where: byConfig }));
	// SHIELD: Shield Protect — action policies, the action ledger and its reservations.
	await tally("agentActionPolicies", prisma.agentActionPolicy.deleteMany({ where: byConfig }));
	await tally("gatewayActionReservations", prisma.gatewayActionReservation.deleteMany({ where: byConfig }));
	await tally("gatewayActions", prisma.gatewayAction.deleteMany({ where: byConfig }));
	// SHIELD: agent data gateway — before the agents its authorizations name.
	await tally("dataAuthorizations", prisma.dataAuthorization.deleteMany({ where: byConfig }));
	await tally("dataDictionaryTables", prisma.dataDictionaryTable.deleteMany({ where: byConfig }));
	await tally("dataAccessRecords", prisma.dataAccessRecord.deleteMany({ where: byConfig }));
	// SHIELD: agent authorization — before the agents its rows name.
	await tally("agentAuthorizationDecisions", prisma.agentAuthorizationDecision.deleteMany({ where: byConfig }));
	// SHIELD: agent mandates — the payments, then the mandates, before the agents they name.
	await tally("agentModelKeys", prisma.agentModelKey.deleteMany({ where: byConfig }));
	// SHIELD: trusted device keys.
	await tally("edgeDevices", prisma.edgeDevice.deleteMany({ where: byConfig }));
	await tally("edgeDevicePairings", prisma.edgeDevicePairing.deleteMany({ where: byConfig }));
	await tally("agentKillRecords", prisma.agentKillRecord.deleteMany({ where: byConfig }));
	await tally("agentBlueprints", prisma.agentBlueprint.deleteMany({ where: byConfig }));
	await tally("agentMandatePayments", prisma.agentMandatePayment.deleteMany({ where: byConfig }));
	await tally("agentMandates", prisma.agentMandate.deleteMany({ where: byConfig }));
	// SHIELD: inbound agents — the receiver policy and the inbound decision log.
	await tally("inboundAgentDecisions", prisma.inboundAgentDecision.deleteMany({ where: byConfig }));
	await tally("inboundAgentPolicies", prisma.inboundAgentPolicy.deleteMany({ where: byConfig }));
	// SHIELD: agent request signing — the agents' public keys and the signer name.
	await tally("agentSigningKeys", prisma.agentSigningKey.deleteMany({ where: byConfig }));
	await tally("agentSigners", prisma.agentSigner.deleteMany({ where: byConfig }));
	// SHIELD: runtime protection — each app's settings.
	await tally("raspSettings", prisma.raspSetting.deleteMany({ where: byConfig }));
	// SHIELD: virtual patching — protections switched on from Known CVEs.
	await tally("virtualPatchProtections", prisma.virtualPatchProtection.deleteMany({ where: byConfig }));
	// SHIELD: virtual patching — effectiveness counts per protection and day.
	await tally("virtualPatchProtectionStats", prisma.virtualPatchProtectionStat.deleteMany({ where: byConfig }));
	// SHIELD: virtual patching — verification verdicts per protection.
	await tally("virtualPatchVerifications", prisma.virtualPatchVerification.deleteMany({ where: byConfig }));
	// SHIELD: security journey — decisions and comments on recommendations.
	await tally("securityJourneyItems", prisma.securityJourneyItem.deleteMany({ where: byConfig }));
	await tally("securityJourneyComments", prisma.securityJourneyComment.deleteMany({ where: byConfig }));
	// SHIELD: virtual patching — patches drafted on Known CVEs.
	await tally("virtualPatchDrafts", prisma.virtualPatchDraft.deleteMany({ where: byConfig }));
	// SHIELD: virtual patching, OS layer — runtime containment policies.
	await tally("containmentPolicies", prisma.containmentPolicy.deleteMany({ where: byConfig }));
	// SHIELD: RASP environment defaults.
	await tally("raspEnvironmentDefaults", prisma.raspEnvironmentDefaults.deleteMany({ where: byConfig }));
	// SHIELD: RASP decision queue — the reviewers' decisions.
	await tally("raspQueueDecisions", prisma.raspQueueDecision.deleteMany({ where: byConfig }));
	// SHIELD: runtime protection — the environment's custom rules.
	await tally("raspCustomRules", prisma.raspCustomRule.deleteMany({ where: byConfig }));
	// SHIELD: collector protection — collector rules and decoy settings.
	await tally("collectorProtection", prisma.collectorProtection.deleteMany({ where: byConfig }));
	// SHIELD: passive IAST — the statuses set on reported vulnerabilities.
	await tally("raspVulnerabilityStatuses", prisma.raspVulnerabilityStatus.deleteMany({ where: byConfig }));
	// SHIELD: RASP learning mode — suggestions and thresholds.
	await tally("raspLearningSuggestions", prisma.raspLearningSuggestion.deleteMany({ where: byConfig }));
	await tally("raspLearningSettings", prisma.raspLearningSettings.deleteMany({ where: byConfig }));
	// SHIELD: behavior profiles — each app's profile settings, observed shapes and entries.
	await tally("raspBehaviorProfiles", prisma.raspBehaviorProfile.deleteMany({ where: byConfig }));
	await tally("raspBehaviorObservations", prisma.raspBehaviorObservation.deleteMany({ where: byConfig }));
	await tally("raspBehaviorEntries", prisma.raspBehaviorEntry.deleteMany({ where: byConfig }));
	// SHIELD: durable ingest — telemetry batches still waiting for ClickHouse.
	await tally("ingestSpool", prisma.ingestSpool.deleteMany({ where: byConfig }));
	// SHIELD: Shield360 Edge — tokens, instances and settings.
	await tally("edgeEnrollmentTokens", prisma.edgeEnrollmentToken.deleteMany({ where: byConfig }));
	await tally("edgeInstances", prisma.edgeInstance.deleteMany({ where: byConfig }));
	await tally("edgeSettings", prisma.edgeSettings.deleteMany({ where: byConfig }));
	// SHIELD: host agent — hosts, their detections and the actions asked of them.
	await tally("hostDetections", prisma.hostDetection.deleteMany({ where: byConfig }));
	await tally("hostActions", prisma.hostAction.deleteMany({ where: byConfig }));
	await tally("hostBlockResults", prisma.hostBlockResult.deleteMany({ where: byConfig }));
	await tally("hostAgents", prisma.hostAgent.deleteMany({ where: byConfig }));
	// SHIELD: Edge firewall — console listeners.
	await tally("edgeFirewallSettings", prisma.edgeFirewallSettings.deleteMany({ where: byConfig }));
	await tally("edgeContextKey", prisma.edgeContextKey.deleteMany({ where: byConfig }));
	await tally("edgeNetworkFirewallSettings", prisma.edgeNetworkFirewallSettings.deleteMany({ where: byConfig }));
	await tally("edgeHoneypotSettings", prisma.edgeHoneypotSettings.deleteMany({ where: byConfig }));
	await tally("edgeCrawlerSettings", prisma.edgeCrawlerSettings.deleteMany({ where: byConfig }));
	await tally("edgeUsageHour", prisma.edgeUsageHour.deleteMany({ where: byConfig }));
	await tally("edgeFlaggedClient", prisma.edgeFlaggedClient.deleteMany({ where: byConfig }));
	// SHIELD: response rules — what they did, their allow list, the rules and their run marks.
	await tally("responseActions", prisma.responseAction.deleteMany({ where: byConfig }));
	// SHIELD: Defend — the apps running it, their events and the environment's settings.
	await tally("defendEvents", prisma.defendEvent.deleteMany({ where: byConfig }));
	await tally("defendApps", prisma.defendApp.deleteMany({ where: byConfig }));
	await tally("defendSettings", prisma.defendSettings.deleteMany({ where: byConfig }));
	// SHIELD: uploads — upload protection settings and scanner status.
	await tally("uploadProtectionSettings", prisma.uploadProtectionSetting.deleteMany({ where: byConfig }));
	await tally("uploadScannerStatus", prisma.uploadScannerStatus.deleteMany({ where: byConfig }));
	// SHIELD: account protection configuration.
	await tally("accountProtectionConfig", prisma.accountProtectionConfig.deleteMany({ where: byConfig }));
	await tally("responseAllowEntries", prisma.responseAllowEntry.deleteMany({ where: byConfig }));
	await tally("responseRules", prisma.responseRule.deleteMany({ where: byConfig }));
	await tally("responseRuleRuns", prisma.responseRuleRun.deleteMany({ where: byConfig }));
	// SHIELD: SOAR playbooks (their runs cascade), threat intel and risk scoring.
	await tally("securityPlaybooks", prisma.securityPlaybook.deleteMany({ where: byConfig }));
	await tally("threatIntelMatches", prisma.threatIntelMatch.deleteMany({ where: byConfig }));
	await tally("threatIntelIndicators", prisma.threatIntelIndicator.deleteMany({ where: byConfig }));
	await tally("threatIntelFeeds", prisma.threatIntelFeed.deleteMany({ where: byConfig }));
	await tally("securityEntityRisks", prisma.securityEntityRisk.deleteMany({ where: byConfig }));
	await tally("securityAutomationState", prisma.securityAutomationState.deleteMany({ where: byConfig }));
	// SHIELD: behavior learning — learned profiles, anomalies, behaviors and learning state.
	await tally("behaviorProfiles", prisma.behaviorProfile.deleteMany({ where: byConfig }));
	await tally("behaviorAnomalies", prisma.behaviorAnomaly.deleteMany({ where: byConfig }));
	await tally("behaviorPatterns", prisma.behaviorPattern.deleteMany({ where: byConfig }));
	await tally("behaviorLearnState", prisma.behaviorLearnState.deleteMany({ where: byConfig }));
	// SHIELD: AI Defense — rogue scores and their history, containments, attack chains and run marks.
	await tally("agentRogueScores", prisma.agentRogueScore.deleteMany({ where: byConfig }));
	await tally("agentRogueScoreHistory", prisma.agentRogueScoreHistory.deleteMany({ where: byConfig }));
	await tally("agentContainments", prisma.agentContainment.deleteMany({ where: byConfig }));
	await tally("attackChains", prisma.attackChain.deleteMany({ where: byConfig }));
	await tally("aiDefenseRuns", prisma.aiDefenseRun.deleteMany({ where: byConfig }));
	// SHIELD: red team — verified hosts (their runs cascade).
	await tally("redTeamTargets", prisma.redTeamTarget.deleteMany({ where: byConfig }));
	// SHIELD: business command centers — spend spikes marked as expected.
	await tally("commandCenterAcknowledgements", prisma.commandCenterAcknowledgement.deleteMany({ where: byConfig }));
	// SHIELD: content capture — the encrypted credential store.
	await tally("capturedCredential", prisma.capturedCredential.deleteMany({ where: byConfig }));
	// SHIELD: agent passports — the records of passports issued, before the agents they name.
	await tally("agentPassports", prisma.agentPassport.deleteMany({ where: byConfig }));
	// SHIELD: cost per end customer.
	await tally("endCustomerUsagePushes", prisma.endCustomerUsagePush.deleteMany({ where: byConfig }));
	// SHIELD: AI app security.
	await tally("aiSecurityAppPolicies", prisma.aiSecurityAppPolicy.deleteMany({ where: byConfig }));
	await tally("aiSecurityToolPins", prisma.aiSecurityToolPin.deleteMany({ where: byConfig }));
	await tally("retentionPurgeJobs", prisma.retentionPurgeJob.deleteMany({ where: byConfig }));
	await tally("endCustomerRevenue", prisma.endCustomerRevenue.deleteMany({ where: byConfig }));
	await tally("endCustomers", prisma.endCustomer.deleteMany({ where: byConfig }));
	await tally("endCustomerSettings", prisma.endCustomerSettings.deleteMany({ where: { organisationId } }));
	await tally("responseSettings", prisma.responseSettings.deleteMany({ where: { organisationId } }));
	// SHIELD: our networks.
	await tally("organisationNetworks", prisma.organisationNetwork.deleteMany({ where: { organisationId } }));
	// SHIELD: behavior learning — the organization's opt-in for anomaly rules to act.
	await tally("behaviorProtectSettings", prisma.behaviorProtectSettings.deleteMany({ where: { organisationId } }));
	// SHIELD: AI Defense — the organization's containment settings.
	await tally("aiDefenseSettings", prisma.aiDefenseSettings.deleteMany({ where: { organisationId } }));
	// SHIELD: host agent — the organization's response settings.
	await tally("hostAgentSettings", prisma.hostAgentSettings.deleteMany({ where: { organisationId } }));
	// SHIELD: red team — the organization's switch.
	await tally("redTeamSettings", prisma.redTeamSettings.deleteMany({ where: { organisationId } }));
	await tally("securityPlaybookSettings", prisma.securityPlaybookSettings.deleteMany({ where: { organisationId } }));
	await tally("agentAccessReviews", prisma.agentAccessReview.deleteMany({ where: byConfig }));
	await tally("agentElevationRequests", prisma.agentElevationRequest.deleteMany({ where: byConfig }));
	await tally("agentAuthorizationProfiles", prisma.agentAuthorizationProfile.deleteMany({ where: byConfig }));
	await tally("agentIdentities", prisma.agentIdentity.deleteMany({ where: byConfig }));
	// SHIELD: per-person OAuth — before the services they connect to.
	await tally("gatewayUserConnections", prisma.gatewayUserConnection.deleteMany({ where: byConfig }));
	await tally("toolResources", prisma.toolResource.deleteMany({ where: byConfig }));
	// SHIELD: gateway workspaces.
	await tally("gatewayWorkspaces", prisma.gatewayWorkspace.deleteMany({ where: byConfig }));
	await tally("databaseConfigMembers", prisma.databaseConfigUser.deleteMany({ where: byConfig }));
	await tally("databaseConfigs", prisma.databaseConfig.deleteMany({ where: { id: { in: configIds } } }));
	// Environments refuse deletion while a source still names them, so the
	// sources go first rather than racing inside the project cascade.
	await tally("telemetrySources", prisma.telemetrySource.deleteMany({ where: { project: { organisationId } } }));
	await tally("environments", prisma.projectEnvironment.deleteMany({ where: { project: { organisationId } } }));
	await tally("roles", prisma.role.deleteMany({ where: { organisationId } }));
	await tally("projects", prisma.project.deleteMany({ where: { organisationId } }));
	counts.members = memberUserIds.length;
	await prisma.organisation.deleteMany({ where: { id: organisationId } });

	// People whose only organisation this was: their account existed for it.
	// Anyone who belongs to another organisation keeps theirs.
	let usersDeleted = 0;
	for (const userId of memberUserIds) {
		const remaining = await prisma.organisationUser.count({ where: { userId } });
		if (remaining > 0) continue;
		try {
			await prisma.user.delete({ where: { id: userId } });
			usersDeleted += 1;
		} catch (err) {
			// Still referenced elsewhere (a config they created in another
			// organisation, say). Left, and said so in the log.
			consoleLog(`User ${userId} kept after organization deletion: ${err instanceof Error ? err.message : String(err)}`);
		}
	}
	counts.usersDeleted = usersDeleted;
	return counts;
}

/**
 * Delete one organisation's data, if it is due and nothing holds it.
 * Idempotent: an organisation already deleted answers "missing".
 */
export async function deleteOrganisationData(organisationId: string, now = new Date()): Promise<DeletionOutcome> {
	const org = await prisma.organisation.findUnique({
		where: { id: organisationId },
		select: { id: true, terminatedAt: true, terminationReason: true, deletionScheduledFor: true, deletionBlockedReason: true },
	});
	if (!org) return { status: "missing" };
	if (!org.terminatedAt || !org.deletionScheduledFor || org.deletionScheduledFor > now) return { status: "not-due" };

	const holds = await activeHolds(organisationId);
	if (holds.length) {
		const reason = `legal_hold:${holds.length}`;
		await prisma.organisation.update({
			where: { id: organisationId },
			data: { deletionBlockedReason: reason, deletionCheckedAt: now },
		});
		// Recorded once per change of reason, not every day it stays the same.
		if (org.deletionBlockedReason !== reason) {
			await systemAudit(organisationId, "organisation.deletion.held", "denied", { activeLegalHolds: holds.length });
		}
		return { status: "held", holds: holds.length };
	}

	try {
		const databases = await organisationDatabases(organisationId);
		const clickhouse = await disposeClickHouse(organisationId, databases);
		const postgres = await deletePostgres(organisationId);
		const counts = {
			databases: databases.length,
			dropped: databases.filter((d) => d.disposal === "drop").map((d) => d.database),
			cleared: databases.filter((d) => d.disposal === "truncate").map((d) => d.database),
			filtered: databases.filter((d) => d.disposal === "rows").map((d) => d.database),
			skipped: databases.filter((d) => d.disposal === "skip").map((d) => d.database),
			clickhouse,
			postgres,
		};
		await prisma.organisationTombstone
			.create({
				data: {
					organisationId,
					terminatedAt: org.terminatedAt,
					reason: org.terminationReason,
					deletedAt: now,
					counts: JSON.parse(JSON.stringify(counts)),
				},
			})
			.catch((err: unknown) => {
				// A tombstone from an earlier, interrupted run is the same fact.
				if (!(err as { code?: string })?.code?.startsWith("P2002")) throw err;
			});
		await systemAudit(organisationId, "organisation.deleted", "success", {
			databases: databases.length,
			dropped: counts.dropped.length,
			cleared: counts.cleared.length,
			filtered: counts.filtered.length,
			projects: postgres.projects ?? 0,
			members: postgres.members ?? 0,
			auditEvents: postgres.auditEvents ?? 0,
		});
		return { status: "deleted", counts };
	} catch (err) {
		const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
		consoleLog(`Organization ${organisationId} not deleted: ${message}`);
		await prisma.organisation
			.update({ where: { id: organisationId }, data: { deletionBlockedReason: "failed", deletionCheckedAt: now } })
			.catch(() => undefined);
		if (org.deletionBlockedReason !== "failed") {
			await systemAudit(organisationId, "organisation.deletion.failed", "failed", {});
		}
		return { status: "failed", error: message };
	}
}

/** The daily job: every organisation whose deletion date has passed. Once across the fleet. */
export async function runDueDeletions(now = new Date()) {
	const outcome = await withLease(LEASE, LEASE_TTL_MS, async () => {
		const due = await prisma.organisation.findMany({
			where: { terminatedAt: { not: null }, deletionScheduledFor: { lte: now } },
			select: { id: true },
			orderBy: { deletionScheduledFor: "asc" },
		});
		const results: Record<string, DeletionOutcome["status"]> = {};
		for (const { id } of due) results[id] = (await deleteOrganisationData(id, now)).status;
		return results;
	});
	return outcome.ran ? { ran: true, results: outcome.result } : { ran: false, results: {} };
}
