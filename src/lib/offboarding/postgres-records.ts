import prisma from "@/lib/prisma";

// The organisation's records in PostgreSQL, as they go into an export.
//
// Every field is chosen, never `select *`: a new column holding a secret must
// not reach an export because nobody remembered to leave it out. What a secret
// is called, when it was made and by whom is exported; its value, hash or
// ciphertext never is. The tests hold this to that.

type Row = Record<string, unknown>;

const SECRET_KEY = /(secret|token|password|passwd|api[-_]?key|authorization|cookie|credential|private[-_]?key|bearer)/i;

/** JSON settings, with any value that looks like a secret replaced. */
export function redactSettings(input: unknown): unknown {
	let value = input;
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch {
			return typeof input === "string" && input.startsWith("enc:") ? "[redacted]" : input;
		}
	}
	if (Array.isArray(value)) return value.map(redactSettings);
	if (value && typeof value === "object") {
		const out: Row = {};
		for (const [k, v] of Object.entries(value as Row)) {
			if (SECRET_KEY.test(k) || /^headers?$/i.test(k)) out[k] = v === null || v === "" ? v : "[redacted]";
			else out[k] = redactSettings(v);
		}
		return out;
	}
	if (typeof value === "string" && value.startsWith("enc:")) return "[redacted]";
	return value;
}

/** A collection override as exported: every column but its row id. */
export const COLLECTION_OVERRIDE_FIELDS = {
	databaseConfigId: true,
	personKey: true,
	personName: true,
	browsingLevel: true,
	networkLevel: true,
	contentCapture: true,
	aiSoftwareLevel: true,
	updatedByUserId: true,
	createdAt: true,
	updatedAt: true,
} as const;

/**
 * One file of the export. `models` names the Prisma models whose rows it
 * writes, so the tests can hold it to the classification in postgres-models.ts.
 */
export type RecordSet = { name: string; models: string[]; rows: () => AsyncIterable<Row> };

async function* all<T extends Row>(rows: Promise<T[]>): AsyncIterable<Row> {
	for (const row of await rows) yield row;
}

/**
 * Every set the export writes, as `postgres/<name>.ndjson`. Sets that can be
 * large (the audit log) are read in pages.
 */
export function organisationRecordSets(organisationId: string): RecordSet[] {
	const inOrg = { project: { organisationId } };
	const configIds = async () =>
		(await prisma.databaseConfig.findMany({ where: inOrg, select: { id: true } })).map((c) => c.id);

	return [
		{
			name: "organisation",
			models: ["Organisation"],
			rows: () =>
				all(
					prisma.organisation.findMany({
						where: { id: organisationId },
						select: {
							id: true,
							name: true,
							slug: true,
							createdAt: true,
							updatedAt: true,
							createdByUserId: true,
							defaultRoleId: true,
							memberProvisioning: true,
							terminatedAt: true,
							terminationReason: true,
							deletionScheduledFor: true,
						},
					})
				),
		},
		{
			name: "projects",
			models: ["Project"],
			rows: () =>
				all(
					prisma.project.findMany({
						where: { organisationId },
						select: { id: true, name: true, slug: true, isDefault: true, createdAt: true, updatedAt: true },
					})
				),
		},
		{
			name: "project_environments",
			models: ["ProjectEnvironment"],
			rows: () =>
				all(
					prisma.projectEnvironment.findMany({
						where: inOrg,
						select: { id: true, projectId: true, name: true, createdAt: true },
					})
				),
		},
		{
			name: "members",
			models: ["OrganisationUser", "User"],
			rows: () =>
				all(
					prisma.organisationUser.findMany({
						where: { organisationId },
						select: {
							id: true,
							userId: true,
							role: true,
							roleId: true,
							createdAt: true,
							user: { select: { id: true, email: true, name: true, createdAt: true } },
						},
					})
				),
		},
		{
			name: "project_members",
			models: ["ProjectUser"],
			rows: () =>
				all(
					prisma.projectUser.findMany({
						where: inOrg,
						select: { id: true, projectId: true, userId: true, roleId: true, createdAt: true },
					})
				),
		},
		{
			name: "invitations",
			models: ["OrganisationInvitedUser"],
			rows: () =>
				all(
					prisma.organisationInvitedUser.findMany({
						where: { organisationId },
						select: { id: true, email: true, invitedByUserId: true, createdAt: true },
					})
				),
		},
		// SHIELD: managed services.
		{
			name: "provider_grants",
			models: ["ProviderGrant"],
			rows: () =>
				all(
					prisma.providerGrant.findMany({
						where: { organisationId },
						select: { id: true, providerKey: true, expiresAt: true, grantedByUserId: true, revokedAt: true, revokedByUserId: true, createdAt: true },
					})
				),
		},
		// SHIELD: the AI spend & risk report's monthly email.
		{
			name: "ai_spend_risk_report_schedules",
			models: ["AiSpendRiskReportSchedule"],
			rows: () =>
				all(
					prisma.aiSpendRiskReportSchedule.findMany({
						where: { organisationId },
						select: {
							id: true,
							projectId: true,
							databaseConfigId: true,
							enabled: true,
							recipients: true,
							lastPeriod: true,
							lastSentAt: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				),
		},
		// SHIELD: CVE impact reports and the report center.
		{
			name: "cve_impact_events",
			models: ["CveImpactEvent"],
			rows: () =>
				all(
					prisma.cveImpactEvent.findMany({
						where: { organisationId },
						select: {
							id: true,
							projectId: true,
							databaseConfigId: true,
							advisory: true,
							aliases: true,
							title: true,
							ecosystem: true,
							package: true,
							versions: true,
							severity: true,
							cvss: true,
							kev: true,
							kevDateAdded: true,
							epssPercentile: true,
							fixedVersion: true,
							firstDetectedAt: true,
							lastMatchedAt: true,
							resolvedAt: true,
							notifiedAt: true,
							escalatedAt: true,
							escalationReasons: true,
							escalationNotifiedAt: true,
							reportId: true,
							managedFindingId: true,
						},
					})
				),
		},
		{
			name: "cve_impact_report_settings",
			models: ["CveImpactReportSettings"],
			rows: () =>
				all(
					prisma.cveImpactReportSettings.findMany({
						where: { organisationId },
						select: { id: true, enabled: true, includeMedium: true, recipients: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				),
		},
		{
			name: "generated_reports",
			models: ["GeneratedReport"],
			rows: () =>
				all(
					prisma.generatedReport.findMany({
						where: { organisationId },
						select: { id: true, projectId: true, databaseConfigId: true, type: true, scope: true, title: true, model: true, named: true, trigger: true, generatedByUserId: true, onBehalfOf: true, createdAt: true },
					})
				),
		},
		{
			name: "managed_findings",
			models: ["ManagedFinding"],
			rows: () =>
				all(
					prisma.managedFinding.findMany({
						where: { organisationId },
						select: {
							id: true,
							databaseConfigId: true,
							providerKey: true,
							authorName: true,
							severity: true,
							category: true,
							title: true,
							summary: true,
							recommendation: true,
							refs: true,
							status: true,
							statusNote: true,
							statusChangedAt: true,
							createdAt: true,
						},
					})
				),
		},
		// SHIELD: investigation template — analysts' edits to generated investigations.
		{
			name: "investigation_edits",
			models: ["InvestigationEdit"],
			rows: () =>
				all(
					prisma.investigationEdit.findMany({
						where: { organisationId },
						select: { id: true, projectId: true, databaseConfigId: true, sourceType: true, recordId: true, field: true, value: true, editedByUserId: true, createdAt: true, updatedAt: true },
					})
				),
		},
		// SHIELD: managed tiers.
		{
			name: "managed_action_requests",
			models: ["ManagedActionRequest"],
			rows: () =>
				all(
					prisma.managedActionRequest.findMany({
						where: { organisationId },
						select: {
							id: true,
							databaseConfigId: true,
							providerKey: true,
							findingId: true,
							source: true,
							playbookId: true,
							kind: true,
							params: true,
							reason: true,
							impact: true,
							durationMinutes: true,
							status: true,
							requestedByName: true,
							decidedByUserId: true,
							decidedAt: true,
							decisionNote: true,
							executedAt: true,
							executedAsUserId: true,
							undo: true,
							failureReason: true,
							revertAt: true,
							undoneAt: true,
							undoneByUserId: true,
							expiresAt: true,
							createdAt: true,
						},
					})
				),
		},
		{
			name: "managed_playbooks",
			models: ["ManagedPlaybook"],
			rows: () =>
				all(
					prisma.managedPlaybook.findMany({
						where: { organisationId },
						select: {
							id: true,
							databaseConfigId: true,
							providerKey: true,
							template: true,
							name: true,
							maxDurationMinutes: true,
							routes: true,
							apps: true,
							layer: true,
							approvedByUserId: true,
							revokedAt: true,
							revokedByUserId: true,
							lastTriggeredAt: true,
							createdAt: true,
						},
					})
				),
		},
		{
			name: "roles",
			models: ["Role"],
			rows: () =>
				all(
					prisma.role.findMany({
						where: { OR: [{ organisationId }, { isSystem: true }] },
						select: { id: true, organisationId: true, key: true, name: true, description: true, permissions: true, isSystem: true, createdAt: true },
					})
				),
		},
		{
			name: "database_configs",
			models: ["DatabaseConfig"],
			rows: () =>
				all(
					prisma.databaseConfig.findMany({
						where: inOrg,
						// Not the password, and not `query`: its extra HTTP headers
						// can carry credentials.
						select: { id: true, name: true, environment: true, host: true, port: true, database: true, username: true, projectId: true, createdAt: true, createdByUserId: true },
					})
				),
		},
		{
			name: "database_config_members",
			models: ["DatabaseConfigUser"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.databaseConfigUser.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, userId: true, canEdit: true, canShare: true, canDelete: true, createdAt: true },
					})
				);
			},
		},
		{
			name: "database_config_invitations",
			models: ["DatabaseConfigInvitedUser"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.databaseConfigInvitedUser.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, email: true, canEdit: true, canShare: true, canDelete: true },
					})
				);
			},
		},
		{
			name: "collector_policies",
			models: ["CollectorPolicy"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.collectorPolicy.findMany({
						where: { databaseConfigId: { in: ids } },
						// Not the fingerprint key.
						select: { databaseConfigId: true, browsingLevel: true, netObserve: true, fingerprintKeys: true, agentGuard: true, agentGuardFiles: true, guardFailClosed: true, editRules: true, editCostPatterns: true, contentCapture: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		// SHIELD: cost per end customer.
		{
			name: "end_customers",
			models: ["EndCustomer"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.endCustomer.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, connectorId: true, externalRef: true, name: true, plan: true, mrr: true, currency: true, mappedTenantId: true, aliases: true, syncedAt: true },
					})
				);
			},
		},
		{
			name: "end_customer_revenue",
			models: ["EndCustomerRevenue"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.endCustomerRevenue.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, customerId: true, month: true, amount: true, currency: true, source: true, updatedByUserId: true, updatedAt: true },
					})
				);
			},
		},
		{
			name: "end_customer_usage_pushes",
			models: ["EndCustomerUsagePush"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.endCustomerUsagePush.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { connectorId: true, databaseConfigId: true, customerId: true, externalRef: true, periodStart: true, periodEnd: true, unit: true, quantity: true, status: true, eventId: true, error: true, createdAt: true },
					})
				);
			},
		},
		// SHIELD: AI app security.
		{
			name: "ai_security_policies",
			models: ["AiSecurityAppPolicy"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiSecurityAppPolicy.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, app: true, policy: true, version: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		{
			name: "ai_security_tool_pins",
			models: ["AiSecurityToolPin"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiSecurityToolPin.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, app: true, server: true, serverVersion: true, publisher: true, tool: true, description: true, status: true, firstSeenAt: true, lastSeenAt: true, decidedByUserId: true, decidedAt: true },
					})
				);
			},
		},
		// SHIELD: the organisation's own cloud AI endpoints, for collectors.
		{
			name: "collector_ai_endpoints",
			models: ["CollectorAiEndpoints"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.collectorAiEndpoints.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, hosts: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		// SHIELD: central policy — the organisation's enforcement policy and its environments' overrides.
		{
			name: "enforcement_policies",
			models: ["EnforcementPolicy"],
			rows: () =>
				all(
					prisma.enforcementPolicy.findMany({
						where: { organisationId },
						select: { organisationId: true, settings: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				),
		},
		// SHIELD: policy targeting — the enforcement policy for directory groups and named people.
		{
			name: "enforcement_targets",
			models: ["EnforcementTarget"],
			rows: () =>
				all(
					prisma.enforcementTarget.findMany({
						where: { organisationId },
						select: { kind: true, targetKey: true, label: true, overrides: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				),
		},
		// SHIELD: data classification catalog.
		{
			name: "data_classifications",
			models: ["DataClassification"],
			rows: () =>
				all(
					prisma.dataClassification.findMany({
						where: { organisationId },
						select: { id: true, organisationId: true, key: true, owner: true, sensitivity: true, description: true, updatedByUserId: true, createdAt: true, updatedAt: true },
						orderBy: { key: "asc" },
					})
				),
		},
		// SHIELD: dataset registry — each dataset with its linked AI systems and its steps.
		{
			name: "ai_datasets",
			models: ["AiDataset", "AiDatasetSystem", "AiDatasetEvent", "AiDatasetElement", "AiDatasetField"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiDataset.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							name: true,
							purpose: true,
							description: true,
							ownerUserId: true,
							sourceType: true,
							origin: true,
							collectionMethod: true,
							collectedFrom: true,
							collectedTo: true,
							license: true,
							legalBasis: true,
							legalNotes: true,
							dataClasses: true,
							sensitiveKinds: true,
							specialCategories: true,
							quality: true,
							preparation: true,
							qualityExaminedAt: true,
							retention: true,
							version: true,
							checksum: true,
							location: true,
							dictionaryTables: true,
							lineageSources: true,
							status: true,
							proposedByUserId: true,
							approvedByUserId: true,
							approvedAt: true,
							retiredAt: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
							systems: { select: { assetKey: true, assetName: true, createdAt: true } },
							events: { select: { action: true, fromStatus: true, toStatus: true, changed: true, actorUserId: true, createdAt: true }, orderBy: { createdAt: "asc" } },
							// SHIELD: NAIC Exhibit D.
							externalConsumerData: true,
							sensitiveAttributes: true,
							privacyNotice: true,
							npiPresent: true,
							elements: { select: { element: true, otherLabel: true, assetKey: true, uses: true, usage: true, outputUse: true, internalSource: true, vendorName: true, vendorKey: true, linesOfBusiness: true, createdAt: true, updatedAt: true } },
							fields: { select: { name: true, description: true, dataType: true, source: true, element: true, sensitive: true, position: true }, orderBy: { position: "asc" } },
						},
					})
				);
			},
		},
		// SHIELD: third-party vendor oversight — vendor records (the reminders' bookkeeping left out) and the procurement standard.
		{
			name: "ai_vendors",
			models: ["AiVendor"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiVendor.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							vendorKey: true,
							name: true,
							origin: true,
							category: true,
							professionalService: true,
							material: true,
							status: true,
							statusReason: true,
							services: true,
							relationshipOwner: true,
							assetKeys: true,
							systems: true,
							contractStart: true,
							contractEnd: true,
							renewalDate: true,
							autoRenews: true,
							auditRights: true,
							regulatoryCooperation: true,
							dataUseRestrictions: true,
							modelChangeNotice: true,
							subcontractorsDisclosed: true,
							subcontractors: true,
							questionnaireDate: true,
							questionnaireResult: true,
							assuranceReports: true,
							modelDocsReceivedAt: true,
							validationEvidenceAt: true,
							insuranceCoverage: true,
							insuranceExpiresAt: true,
							riskRating: true,
							riskReason: true,
							reviewCadenceMonths: true,
							lastReviewedAt: true,
							nextReviewAt: true,
							findingIds: true,
							documents: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			name: "vendor_procurement_standards",
			models: ["VendorProcurementStandard"],
			rows: () =>
				all(
					prisma.vendorProcurementStandard.findMany({
						where: { organisationId },
						select: {
							id: true,
							organisationId: true,
							version: true,
							status: true,
							requirements: true,
							materialOnly: true,
							questionnaireMaxAgeMonths: true,
							expiringWithinDays: true,
							summary: true,
							documentName: true,
							documentLocation: true,
							effectiveDate: true,
							draftedByUserId: true,
							approvedByUserId: true,
							approvedAt: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: { version: "asc" },
					})
				),
		},
		// SHIELD: data retention.
		{
			name: "data_retention_policies",
			models: ["DataRetentionPolicy"],
			rows: () =>
				all(
					prisma.dataRetentionPolicy.findMany({
						where: { organisationId },
						select: { organisationId: true, storeContent: true, storeToolContent: true, storeSensitiveValues: true, storeFreeText: true, storeActions: true, maskPii: true, noticeSince: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				),
		},
		{
			// SHIELD: AI account identity — approved organisations and the email setting; not the hash key.
			name: "ai_account_settings",
			models: ["AiAccountSettings"],
			rows: () =>
				all(
					prisma.aiAccountSettings.findMany({
						where: { organisationId },
						select: { organisationId: true, captureEmails: true, storePersonalEmails: true, anthropicOrgIds: true, chatgptWorkspaceIds: true, cursorTeamIds: true, emailDomains: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				),
		},
		{
			// SHIELD: NAIC AI system register — the materiality threshold and risk criteria.
			name: "ai_risk_methodology",
			models: ["AiRiskMethodology"],
			rows: () =>
				all(
					prisma.aiRiskMethodology.findMany({
						where: { organisationId },
						select: {
							organisationId: true,
							materialityAmount: true,
							materialityCurrency: true,
							materialityBasis: true,
							materialitySetBy: true,
							materialitySetOn: true,
							riskCriteria: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				),
		},
		{
			// SHIELD: NAIC AI system register — each AI system or model's profile.
			name: "ai_system_profiles",
			models: ["AiSystemProfile"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiSystemProfile.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							assetKey: true,
							registered: true,
							kind: true,
							name: true,
							description: true,
							parentKey: true,
							operationAreas: true,
							linesOfBusiness: true,
							modelTypes: true,
							agenticObjectives: true,
							agenticActions: true,
							decisionRole: true,
							directConsumerImpact: true,
							consumerImpactDetail: true,
							materialFinancialImpact: true,
							financialImpactBasis: true,
							financialStatementEffect: true,
							version: true,
							implementationDate: true,
							productionStatus: true,
							development: true,
							vendorKey: true,
							vendorName: true,
							purchased: true,
							builtForCompany: true,
							modifiable: true,
							training: true,
							limitations: true,
							modelRisks: true,
							humanInLoop: true,
							errorHandling: true,
							tiering: true,
							riskOverride: true,
							riskOverrideReason: true,
							riskOverrideByUserId: true,
							riskOverrideAt: true,
							residualRisk: true,
							residualRationale: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: inventory lifecycle — the vanish grace period and history retention.
			name: "ai_inventory_lifecycle_settings",
			models: ["AiInventoryLifecycleSettings"],
			rows: () =>
				all(
					prisma.aiInventoryLifecycleSettings.findMany({
						where: { organisationId },
						select: { organisationId: true, vanishGraceDays: true, historyRetentionDays: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				),
		},
		{
			name: "data_retention_overrides",
			models: ["DataRetentionOverride"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.dataRetentionOverride.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, storeContent: true, storeToolContent: true, storeSensitiveValues: true, storeFreeText: true, storeActions: true, maskPii: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		{
			name: "enforcement_policy_overrides",
			models: ["EnforcementPolicyOverride"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.enforcementPolicyOverride.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, overrides: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		// SHIELD: change control — how policy changes are made, the changes that
		// waited for approval, and every applied version of the enforcement policy.
		{
			name: "policy_change_control",
			models: ["PolicyChangeControl"],
			rows: () =>
				all(
					prisma.policyChangeControl.findMany({
						where: { organisationId },
						select: { organisationId: true, requireApproval: true, commentMode: true, freezeEnabled: true, freezeStartsAt: true, freezeEndsAt: true, freezeReason: true, freezeExceptionUserIds: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				),
		},
		{
			name: "pending_policy_changes",
			models: ["PendingPolicyChange"],
			rows: () =>
				all(
					prisma.pendingPolicyChange.findMany({
						where: { organisationId },
						// Not the hashes: they only check a payload against itself.
						select: { id: true, organisationId: true, projectId: true, databaseConfigId: true, targetType: true, targetId: true, operation: true, revertOfVersion: true, title: true, payload: true, diff: true, authorUserId: true, comment: true, status: true, decidedByUserId: true, decidedAt: true, decisionComment: true, appliedAt: true, createdAt: true, updatedAt: true },
						orderBy: { createdAt: "asc" },
					})
				),
		},
		{
			name: "enforcement_policy_versions",
			models: ["EnforcementPolicyVersion"],
			rows: () =>
				all(
					prisma.enforcementPolicyVersion.findMany({
						where: { organisationId },
						select: { id: true, organisationId: true, scopeKey: true, databaseConfigId: true, version: true, settings: true, change: true, source: true, comment: true, changedByUserId: true, approvedByUserId: true, pendingChangeId: true, revertedFromVersion: true, createdAt: true },
						orderBy: [{ scopeKey: "asc" }, { version: "asc" }],
					})
				),
		},
		{
			name: "collection_overrides",
			models: ["CollectionOverride"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.collectionOverride.findMany({
						where: { databaseConfigId: { in: ids } },
						select: COLLECTION_OVERRIDE_FIELDS,
					})
				);
			},
		},
		{
			name: "ingest_pipeline_policies",
			models: ["IngestPipelinePolicy"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.ingestPipelinePolicy.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, mapVendorAttributes: true, redactSecrets: true, priceAtIngest: true, overwriteSdkCost: true, extraRedactionPatterns: true, updatedByUserId: true, updatedAt: true },
					})
				);
			},
		},
		{
			name: "approved_models_policies",
			models: ["ApprovedModelsPolicy"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.approvedModelsPolicy.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, enabled: true, providers: true, models: true, updatedByUserId: true, updatedAt: true },
					})
				);
			},
		},
		{
			// SHIELD: OpenShell enforcement — delivery settings: names only, no credentials.
			name: "openshell_targets",
			models: ["OpenShellTarget"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.openShellTarget.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, enabled: true, delivery: true, sandboxes: true, gateway: true, updatedByUserId: true, updatedAt: true },
					})
				);
			},
		},
		{
			// SHIELD: OpenShell enforcement — what each collector reported applying.
			name: "openshell_deliveries",
			models: ["OpenShellDelivery"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.openShellDelivery.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							deviceId: true,
							hostname: true,
							gateway: true,
							mode: true,
							state: true,
							translatorVersion: true,
							organisationVersion: true,
							environmentVersion: true,
							sandboxes: true,
							error: true,
							openshellVersion: true,
							appliedAt: true,
							reportedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: what people recorded about each AI inventory asset.
			name: "ai_inventory_records",
			models: ["AiInventoryRecord"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiInventoryRecord.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							assetKey: true,
							owner: true,
							ownerUserId: true,
							businessOwner: true,
							purpose: true,
							useCase: true,
							riskRating: true,
							riskRationale: true,
							notes: true,
							reviewedAt: true,
							statusOverride: true,
							decidedByUserId: true,
							decidedAt: true,
							conditions: true,
							decisionExpiresAt: true,
							detectedAt: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: the AI risk register.
			name: "ai_risks",
			models: ["AiRisk"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiRisk.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							title: true,
							description: true,
							category: true,
							likelihood: true,
							impact: true,
							status: true,
							treatment: true,
							treatmentPlan: true,
							owner: true,
							reviewDate: true,
							assetKeys: true,
							source: true,
							autoKey: true,
							evidence: true,
							evidenceLastAt: true,
							acceptedByUserId: true,
							acceptedAt: true,
							acceptanceExpiresAt: true,
							acceptanceRationale: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
							closedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: EU AI Act — roles per environment.
			name: "eu_ai_act_profiles",
			models: ["EuAiActProfile"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.euAiActProfile.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, roles: true, publicBody: true, outsideEu: true, gpaiSystemicRisk: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		{
			// SHIELD: EU AI Act — each system's classification and checklist.
			name: "eu_ai_act_systems",
			models: ["EuAiActSystem"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.euAiActSystem.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							assetKey: true,
							assetName: true,
							riskClass: true,
							systemRole: true,
							annexIiiArea: true,
							annexI: true,
							creditOrInsurance: true,
							rationale: true,
							transparency: true,
							euDatabaseId: true,
							docRefs: true,
							reviewedAt: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: EU AI Act Art. 73 — serious incidents.
			name: "ai_serious_incidents",
			models: ["AiSeriousIncident"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiSeriousIncident.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							assetKey: true,
							assetName: true,
							title: true,
							summary: true,
							category: true,
							widespread: true,
							reporterRole: true,
							awareAt: true,
							deadlineAt: true,
							status: true,
							providerInformedAt: true,
							initialReportAt: true,
							reportSentAt: true,
							authority: true,
							reference: true,
							correctiveAction: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		// SHIELD: NAIC AIS Program — organisation-scoped.
		{
			name: "naic_filing_profiles",
			models: ["NaicFilingProfile"],
			rows: () => all(prisma.naicFilingProfile.findMany({ where: { organisationId }, select: { organisationId: true, companyLegalName: true, groupName: true, naicCompanyCode: true, naicGroupCode: true, contactName: true, contactTitle: true, contactEmail: true, contactPhone: true, updatedByUserId: true, createdAt: true, updatedAt: true } })),
		},
		{
			name: "ais_program_documents",
			models: ["AisProgramDocument"],
			rows: () => all(prisma.aisProgramDocument.findMany({ where: { organisationId }, select: { id: true, organisationId: true, seriesId: true, kind: true, title: true, version: true, status: true, adoptedOn: true, approvedByBody: true, approvedByName: true, approvedByCommitteeId: true, governs: true, reviewFrequencyMonths: true, nextReviewOn: true, lastReviewedOn: true, location: true, sections: true, createdByUserId: true, updatedByUserId: true, createdAt: true, updatedAt: true } })),
		},
		{
			name: "ais_program_document_events",
			models: ["AisProgramDocumentEvent"],
			rows: () => all(prisma.aisProgramDocumentEvent.findMany({ where: { organisationId }, select: { id: true, documentId: true, organisationId: true, action: true, approvedByBody: true, approvedByName: true, note: true, actorUserId: true, createdAt: true } })),
		},
		{
			name: "ais_committees",
			models: ["AisCommittee"],
			rows: () => all(prisma.aisCommittee.findMany({ where: { organisationId }, select: { id: true, organisationId: true, name: true, kind: true, charter: true, charterDocumentId: true, members: true, meetingCadence: true, boardReporting: true, lastBoardReportOn: true, createdByUserId: true, updatedByUserId: true, createdAt: true, updatedAt: true } })),
		},
		{
			name: "ais_program_people",
			models: ["AisProgramPerson"],
			rows: () => all(prisma.aisProgramPerson.findMany({ where: { organisationId }, select: { id: true, organisationId: true, kind: true, name: true, title: true, area: true, contact: true, committeeId: true, createdByUserId: true, updatedByUserId: true, createdAt: true, updatedAt: true } })),
		},
		{
			name: "ais_training_programmes",
			models: ["AisTrainingProgramme"],
			rows: () => all(prisma.aisTrainingProgramme.findMany({ where: { organisationId }, select: { id: true, organisationId: true, title: true, audience: true, description: true, documentId: true, prohibitedPracticesRef: true, frequencyMonths: true, createdByUserId: true, updatedByUserId: true, createdAt: true, updatedAt: true } })),
		},
		{
			name: "ais_training_completions",
			models: ["AisTrainingCompletion"],
			rows: () => all(prisma.aisTrainingCompletion.findMany({ where: { organisationId }, select: { id: true, programmeId: true, organisationId: true, person: true, email: true, completedOn: true, importBatchId: true, createdByUserId: true, createdAt: true } })),
		},
		{
			name: "naic_exhibit_b_answers",
			models: ["NaicExhibitBAnswer"],
			rows: () => all(prisma.naicExhibitBAnswer.findMany({ where: { organisationId }, select: { id: true, organisationId: true, form: true, itemId: true, documentRefs: true, evidenceRefs: true, text: true, draft: true, updatedByUserId: true, createdAt: true, updatedAt: true } })),
		},
		{
			// SHIELD: EU AI Act Art. 4 — AI literacy records.
			name: "ai_literacy_records",
			models: ["AiLiteracyRecord"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiLiteracyRecord.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, databaseConfigId: true, userId: true, kind: true, course: true, completedAt: true, expiresAt: true, evidenceRef: true, recordedByUserId: true, createdAt: true },
					})
				);
			},
		},
		{
			// SHIELD: Statement of Applicability.
			name: "control_applicability",
			models: ["ControlApplicability"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.controlApplicability.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							framework: true,
							controlId: true,
							applicability: true,
							justification: true,
							owner: true,
							evidenceRef: true,
							reviewCadenceDays: true,
							lastReviewedAt: true,
							reviewedBy: true,
							reviewRecordedByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: inventory lifecycle — each asset's state, baseline and last observation.
			name: "ai_inventory_lifecycle",
			models: ["AiInventoryObservation"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiInventoryObservation.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							assetKey: true,
							assetType: true,
							state: true,
							baselineFingerprint: true,
							baselineAttributes: true,
							currentFingerprint: true,
							currentAttributes: true,
							sources: true,
							firstObservedAt: true,
							lastObservedAt: true,
							changedAt: true,
							vanishedAt: true,
							acceptedAt: true,
							acceptedByUserId: true,
							retiredAt: true,
							retiredByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: inventory lifecycle — the daily snapshots and their deltas.
			name: "ai_inventory_history",
			models: ["AiInventorySnapshot"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiInventorySnapshot.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, day: true, assets: true, assetCount: true, baseline: true, added: true, changed: true, removed: true, stateChanges: true, createdAt: true, updatedAt: true },
						orderBy: [{ databaseConfigId: "asc" }, { day: "asc" }],
					})
				);
			},
		},
		{
			name: "ai_inventory_history_changes",
			models: ["AiInventoryChange"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiInventoryChange.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, day: true, assetKey: true, assetType: true, name: true, kind: true, fromState: true, toState: true, fromFingerprint: true, toFingerprint: true },
						orderBy: [{ databaseConfigId: "asc" }, { day: "asc" }],
					})
				);
			},
		},
		{
			// SHIELD: control status history.
			name: "control_status_history",
			models: ["ControlStatusSnapshot"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.controlStatusSnapshot.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							day: true,
							framework: true,
							controlId: true,
							status: true,
							checksMet: true,
							checksGap: true,
							checksNoEvidence: true,
							checksNotApplicable: true,
							reasons: true,
							presenceWindowDays: true,
							breachWindowDays: true,
							createdAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { day: "asc" }],
					})
				);
			},
		},
		{
			// SHIELD: evidence packages — the record of each package, never its contents.
			name: "evidence_packages",
			models: ["EvidencePackage"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.evidencePackage.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							framework: true,
							periodFrom: true,
							periodTo: true,
							manifestSha256: true,
							signed: true,
							signerKeyId: true,
							fileCount: true,
							generatedByUserId: true,
							createdAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			// SHIELD: findings (nonconformities) and corrective actions.
			name: "compliance_findings",
			models: ["ComplianceFinding"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.complianceFinding.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							source: true,
							framework: true,
							controlIds: true,
							riskId: true,
							title: true,
							description: true,
							severity: true,
							owner: true,
							dueDate: true,
							status: true,
							containment: true,
							rootCause: true,
							actionPlan: true,
							actionDoneAt: true,
							effectivenessReviewAt: true,
							effectivenessBasis: true,
							effectivenessReason: true,
							acceptanceJustification: true,
							acceptanceApprover: true,
							suggestionKey: true,
							sourceRecordId: true,
							overdueAlertedFor: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
							closedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			// SHIELD: security cases, never the sealed name of who a case is about.
			name: "security_cases",
			models: ["SecurityCase"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.securityCase.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							title: true,
							description: true,
							severity: true,
							status: true,
							dismissReason: true,
							resolution: true,
							source: true,
							assigneeUserId: true,
							slaDueAt: true,
							slaBreachAlertedAt: true,
							subjectType: true,
							riskScore: true,
							detectionRuleId: true,
							templateKey: true,
							findingId: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
							closedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			name: "security_case_evidence",
			models: ["SecurityCaseEvidence"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.securityCaseEvidence.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, caseId: true, databaseConfigId: true, kind: true, ref: true, occurredAt: true, facts: true, addedByUserId: true, createdAt: true },
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			name: "security_case_events",
			models: ["SecurityCaseEvent"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.securityCaseEvent.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, caseId: true, databaseConfigId: true, action: true, fromStatus: true, toStatus: true, changed: true, body: true, actorUserId: true, createdAt: true },
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			name: "review_sampling_policies",
			models: ["ReviewSamplingPolicy"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.reviewSamplingPolicy.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, databaseConfigId: true, name: true, enabled: true, source: true, ratePerTenThousand: true, maxPerRun: true, slaHours: true, filters: true, lastRunAt: true, nextRunAt: true, createdByUserId: true, updatedByUserId: true, createdAt: true, updatedAt: true },
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			// Never the sealed name, never content.
			name: "review_items",
			models: ["ReviewItem"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.reviewItem.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, databaseConfigId: true, policyId: true, source: true, ref: true, occurredAt: true, subjectType: true, facts: true, contentStored: true, riskScore: true, dueAt: true, status: true, outcome: true, note: true, reviewerUserId: true, reviewedAt: true, caseId: true, createdAt: true },
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			// SHIELD: each step of each finding, without free text.
			name: "compliance_finding_events",
			models: ["ComplianceFindingEvent"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.complianceFindingEvent.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							findingId: true,
							databaseConfigId: true,
							action: true,
							fromStatus: true,
							toStatus: true,
							changed: true,
							basis: true,
							actorUserId: true,
							createdAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			// SHIELD: internal audits and management reviews.
			name: "management_system_settings",
			models: ["ManagementSystemSettings"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.managementSystemSettings.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, reviewIntervalMonths: true, auditFrequencyMonths: true, reviewOverdueAlertedFor: true, updatedByUserId: true, createdAt: true, updatedAt: true },
						orderBy: { databaseConfigId: "asc" },
					})
				);
			},
		},
		{
			name: "internal_audits",
			models: ["InternalAudit"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.internalAudit.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							title: true,
							framework: true,
							controlIds: true,
							scope: true,
							criteria: true,
							plannedDate: true,
							leadAuditorUserId: true,
							leadAuditorName: true,
							independenceConflicts: true,
							independenceOverrideReason: true,
							status: true,
							summary: true,
							startedAt: true,
							startedByUserId: true,
							reportedAt: true,
							reportedByUserId: true,
							overdueAlertedFor: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			name: "internal_audit_conclusions",
			models: ["InternalAuditConclusion"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.internalAuditConclusion.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, auditId: true, databaseConfigId: true, controlId: true, conclusion: true, note: true, findingId: true, updatedByUserId: true, createdAt: true, updatedAt: true },
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			name: "management_reviews",
			models: ["ManagementReview"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.managementReview.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							title: true,
							periodFrom: true,
							periodTo: true,
							meetingDate: true,
							attendeeUserIds: true,
							externalAttendees: true,
							status: true,
							issuesChanges: true,
							interestedParties: true,
							improvementOpportunities: true,
							inputPack: true,
							inputPackGeneratedAt: true,
							heldAt: true,
							heldByUserId: true,
							signedOffAt: true,
							signedOffByUserId: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			name: "management_review_actions",
			models: ["ManagementReviewAction"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.managementReviewAction.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							reviewId: true,
							databaseConfigId: true,
							category: true,
							description: true,
							owner: true,
							dueDate: true,
							status: true,
							findingId: true,
							completedAt: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			// SHIELD: AI intake — requests to use AI and their decisions.
			name: "ai_intake_requests",
			models: ["AiIntakeRequest"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiIntakeRequest.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							requesterUserId: true,
							assetType: true,
							assetKey: true,
							name: true,
							vendor: true,
							purpose: true,
							useCase: true,
							dataCategories: true,
							users: true,
							justification: true,
							requestedDays: true,
							status: true,
							infoQuestion: true,
							infoAnswer: true,
							riskRating: true,
							owner: true,
							conditions: true,
							decisionExpiresAt: true,
							rejectionReason: true,
							reviewerUserId: true,
							decidedAt: true,
							effects: true,
							riskId: true,
							expiringAlertedFor: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			// SHIELD: AI system impact assessments, every version.
			name: "impact_assessments",
			models: ["ImpactAssessment"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.impactAssessment.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							assetKey: true,
							assetName: true,
							assetType: true,
							version: true,
							status: true,
							periodDays: true,
							facts: true,
							factsAt: true,
							factsFrozenAt: true,
							purpose: true,
							context: true,
							affectedGroups: true,
							affectedNotes: true,
							harms: true,
							mitigations: true,
							mitigationNotes: true,
							residualRisk: true,
							residualNotes: true,
							oversight: true,
							oversightNotes: true,
							societalImpact: true,
							societalNotes: true,
							decision: true,
							decisionNotes: true,
							fundamentalRights: true,
							friaUsage: true,
							friaGovernance: true,
							friaNotification: true,
							createdByUserId: true,
							updatedByUserId: true,
							submittedByUserId: true,
							submittedAt: true,
							approvedByUserId: true,
							approvedAt: true,
							nextReviewDate: true,
							supersededAt: true,
							supersededById: true,
							riskIds: true,
							overdueAlertedFor: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		// SHIELD: model testing and oversight (NAIC Exhibit C 10–14, Exhibit B 3j), one set per register.
		{
			name: "model_validations",
			models: ["ModelValidation"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.modelValidation.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							assetKey: true,
							assetName: true,
							validatedOn: true,
							kind: true,
							method: true,
							performedBy: true,
							independent: true,
							scope: true,
							scopeOther: true,
							methodology: true,
							results: true,
							materialDifferences: true,
							materialDifferencesNotes: true,
							decision: true,
							decisionNotes: true,
							findingIds: true,
							attachments: true,
							discrimination: true,
							proxy: true,
							status: true,
							createdByUserId: true,
							updatedByUserId: true,
							submittedByUserId: true,
							submittedAt: true,
							signedOffByUserId: true,
							signedOffAt: true,
							signOffNotes: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			name: "model_monitoring_entries",
			models: ["ModelMonitoringEntry"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.modelMonitoringEntry.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							assetKey: true,
							assetName: true,
							measuredOn: true,
							metric: true,
							variable: true,
							value: true,
							warnAt: true,
							actAt: true,
							level: true,
							baselineLabel: true,
							currentLabel: true,
							bins: true,
							notes: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			name: "model_material_changes",
			models: ["ModelMaterialChange"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.modelMaterialChange.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							assetKey: true,
							assetName: true,
							changedOn: true,
							kinds: true,
							description: true,
							revalidateBy: true,
							resolvedByValidationId: true,
							resolvedAt: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			name: "model_validation_cadences",
			models: ["ModelValidationCadence"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.modelValidationCadence.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							assetKey: true,
							months: true,
							revalidateDays: true,
							updatedByUserId: true,
							updatedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { assetKey: "asc" }],
					})
				);
			},
		},
		{
			name: "model_compliance_reviews",
			models: ["ModelComplianceReview"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.modelComplianceReview.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							assetKey: true,
							assetName: true,
							reviewedOn: true,
							reviewer: true,
							laws: true,
							lawsOther: true,
							conclusion: true,
							notes: true,
							findingIds: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			name: "ai_regulatory_actions",
			models: ["AiRegulatoryAction"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiRegulatoryAction.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							assetKey: true,
							assetName: true,
							actionType: true,
							jurisdiction: true,
							openedOn: true,
							closedOn: true,
							status: true,
							reference: true,
							summary: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			name: "ai_consumer_complaints",
			models: ["AiConsumerComplaint"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiConsumerComplaint.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							assetKey: true,
							assetName: true,
							externalRef: true,
							receivedOn: true,
							category: true,
							outcome: true,
							remediation: true,
							resolvedOn: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			// SHIELD: transports between the organisation's environments, with their snapshots.
			name: "transports",
			models: ["Transport"],
			rows: () =>
				all(
					prisma.transport.findMany({
						where: { organisationId },
						select: {
							id: true,
							projectId: true,
							number: true,
							title: true,
							description: true,
							sourceDatabaseConfigId: true,
							targetDatabaseConfigId: true,
							sourceEnvironment: true,
							targetEnvironment: true,
							status: true,
							items: true,
							requesterUserId: true,
							approverUserId: true,
							decisionReason: true,
							rollbackReason: true,
							releasedByUserId: true,
							rolledBackByUserId: true,
							submittedAt: true,
							decidedAt: true,
							releasedAt: true,
							rolledBackAt: true,
							releaseLog: true,
							createdAt: true,
							updatedAt: true,
						},
						orderBy: [{ projectId: "asc" }, { number: "asc" }],
					})
				),
		},
		{
			// SHIELD: each step of each transport, without free text.
			name: "transport_events",
			models: ["TransportEvent"],
			rows: () =>
				all(
					prisma.transportEvent.findMany({
						where: { organisationId },
						select: { id: true, transportId: true, action: true, fromStatus: true, toStatus: true, actorUserId: true, createdAt: true },
						orderBy: [{ transportId: "asc" }, { createdAt: "asc" }],
					})
				),
		},
		{
			// SHIELD: the Prompt Hub version each environment serves, where a transport pinned one.
			name: "prompt_environment_pins",
			models: ["PromptEnvironmentPin"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.promptEnvironmentPin.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, databaseConfigId: true, promptName: true, promptId: true, version: true, transportId: true, updatedByUserId: true, createdAt: true, updatedAt: true },
						orderBy: [{ databaseConfigId: "asc" }, { promptName: "asc" }],
					})
				);
			},
		},
		{
			// SHIELD: each step of each AI request, without free text.
			name: "ai_intake_events",
			models: ["AiIntakeEvent"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiIntakeEvent.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, requestId: true, databaseConfigId: true, action: true, fromStatus: true, toStatus: true, changed: true, actorUserId: true, createdAt: true },
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			// SHIELD: Shield360 for Microsoft 365 — reports that an AI content check was wrong (codes only).
			name: "content_check_reports",
			models: ["ContentCheckReport"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.contentCheckReport.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							reporterUserId: true,
							sourceType: true,
							surface: true,
							host: true,
							basis: true,
							verdict: true,
							expectedVerdict: true,
							reasonCode: true,
							sourceIds: true,
							provider: true,
							model: true,
							status: true,
							createdAt: true,
						},
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			// SHIELD: each step of each impact assessment, without free text.
			name: "impact_assessment_events",
			models: ["ImpactAssessmentEvent"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.impactAssessmentEvent.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, assessmentId: true, databaseConfigId: true, action: true, fromStatus: true, toStatus: true, changed: true, actorUserId: true, createdAt: true },
						orderBy: [{ databaseConfigId: "asc" }, { createdAt: "asc" }],
					})
				);
			},
		},
		{
			name: "ai_risk_settings",
			models: ["AiRiskSettings"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiRiskSettings.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, scoreThreshold: true, lastScanAt: true, assetsAboveThreshold: true, updatedByUserId: true, updatedAt: true },
					})
				);
			},
		},
		{
			// SHIELD: activity provenance — whether the organisation records it.
			name: "provenance_setting",
			models: ["ProvenanceSetting"],
			rows: async function* () {
				yield* all(prisma.provenanceSetting.findMany({ where: { organisationId }, select: { enabled: true, updatedByUserId: true, updatedAt: true } }));
			},
		},
		{
			// SHIELD: adoption & ROI — the time-saved assumptions.
			name: "adoption_roi_settings",
			models: ["AdoptionRoiSettings"],
			rows: async function* () {
				yield* all(prisma.adoptionRoiSettings.findMany({ where: { organisationId }, select: { minutesPerAction: true, updatedByUserId: true, updatedAt: true } }));
			},
		},
		{
			// SHIELD: the AI analyst — its settings, its run log and what it found.
			name: "analyst_settings",
			models: ["AnalystSettings"],
			rows: async function* () {
				yield* all(
					prisma.analystSettings.findMany({
						where: { organisationId },
						select: { enabled: true, severityFloor: true, dailyTokenBudget: true, dailyCostBudgetUsd: true, hourlyRunCap: true, pseudonymise: true, updatedByUserId: true, updatedAt: true },
					})
				);
			},
		},
		{
			// SHIELD: behavior engine — the organisation's settings.
			name: "behavior_settings",
			models: ["BehaviorSettings"],
			rows: async function* () {
				yield* all(
					prisma.behaviorSettings.findMany({
						where: { organisationId },
						select: { enabled: true, alertMinSeverity: true, cooldownMinutes: true, sensitivity: true, predictionHorizonMinutes: true, updatedByUserId: true, updatedAt: true },
					})
				);
			},
		},
		{
			// SHIELD: usage metering — the organisation's monthly counts.
			name: "usage_snapshots",
			models: ["UsageSnapshot"],
			rows: async function* () {
				const rows = await prisma.usageSnapshot.findMany({
					where: { organisationId },
					select: {
						month: true,
						monitoredPeople: true,
						peopleBySource: true,
						unattributedPeople: true,
						productionApps: true,
						appCalls: true,
						apps: true,
						// SHIELD: application logs — the month's log volume.
						logBytes: true,
						final: true,
						computedAt: true,
					},
				});
				// A BigInt does not serialise to JSON; a month's calls and log bytes fit a number exactly.
				yield* all(Promise.resolve(rows.map((row) => ({ ...row, appCalls: Number(row.appCalls), logBytes: row.logBytes === null ? null : Number(row.logBytes) }))));
			},
		},
		{
			name: "analyst_runs",
			models: ["AnalystRun"],
			rows: async function* () {
				yield* all(
					prisma.analystRun.findMany({
						where: { organisationId },
						select: {
							id: true,
							databaseConfigId: true,
							feature: true,
							subjectType: true,
							subjectId: true,
							provider: true,
							model: true,
							inputSummary: true,
							promptTokens: true,
							completionTokens: true,
							costUsd: true,
							steps: true,
							outcome: true,
							errorCode: true,
							findingId: true,
							startedAt: true,
							finishedAt: true,
						},
					})
				);
			},
		},
		// SHIELD: the environment's own additions to the AI catalogue.
		{
			name: "analyst_catalog_entries",
			models: ["AnalystCatalogEntry"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.analystCatalogEntry.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							kind: true,
							name: true,
							status: true,
							vendor: true,
							category: true,
							findingId: true,
							decidedByUserId: true,
							decidedAt: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: Investigate an issue — questions asked and their scope; the tool cache is working state and stays out.
			name: "issue_investigations",
			models: ["IssueInvestigation"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.issueInvestigation.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, databaseConfigId: true, createdByUserId: true, title: true, workspace: true, scope: true, shared: true, createdAt: true },
					})
				);
			},
		},
		{
			// SHIELD: Investigate an issue — each question's answer, evidence and which sources it could read.
			name: "issue_investigation_turns",
			models: ["IssueInvestigationTurn"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.issueInvestigationTurn.findMany({
						where: { investigation: { databaseConfigId: { in: ids } } },
						select: { id: true, investigationId: true, question: true, status: true, reason: true, answer: true, confidence: true, evidence: true, sources: true, createdAt: true, finishedAt: true },
					})
				);
			},
		},
		{
			// SHIELD: AI investigator — what it was asked on each case; its text is the finding below.
			name: "analyst_case_investigations",
			models: ["AnalystCaseInvestigation"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.analystCaseInvestigation.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							caseId: true,
							status: true,
							reason: true,
							trigger: true,
							question: true,
							requestedByUserId: true,
							findingId: true,
							suggestions: true,
							queuedAt: true,
							finishedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: AI attack story — each case's story; the followed client stays encrypted and is left out.
			name: "analyst_attack_stories",
			models: ["AnalystAttackStory"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.analystAttackStory.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							caseId: true,
							status: true,
							reason: true,
							trigger: true,
							windowHours: true,
							requestedByUserId: true,
							story: true,
							runId: true,
							queuedAt: true,
							finishedAt: true,
						},
					})
				);
			},
		},
		{
			name: "analyst_findings",
			models: ["AnalystFinding"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.analystFinding.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							kind: true,
							title: true,
							summary: true,
							severity: true,
							confidence: true,
							evidence: true,
							subjects: true,
							sourceType: true,
							sourceId: true,
							alertEventId: true,
							ruleId: true,
							status: true,
							statusChangedAt: true,
							statusByUserId: true,
							feedback: true,
							feedbackByUserId: true,
							feedbackByEmail: true,
							feedbackAt: true,
							feedbackNote: true,
							provider: true,
							model: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: sequence policies — built-in switches and the organisation's own rules.
			name: "sequence_policies",
			models: ["SequencePolicy"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.sequencePolicy.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							key: true,
							builtin: true,
							name: true,
							description: true,
							severity: true,
							source: true,
							fixtures: true,
							enabled: true,
							mode: true,
							updatedByUserId: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: log pipelines and their versions.
			name: "log_pipelines",
			models: ["LogPipeline"],
			rows: async function* () {
				const ids = await configIds();
				const rows = await prisma.logPipeline.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							id: true,
							enabled: true,
							processors: true,
							version: true,
							updatedByUserId: true,
							statsSince: true,
							linesSeen: true,
							linesDropped: true,
							linesFailed: true,
							linesSkipped: true,
							lastFailureAt: true,
							lastFailure: true,
							createdAt: true,
							updatedAt: true,
						},
					});
				// A BigInt does not serialise to JSON; line counters fit a number exactly.
				yield* all(
					Promise.resolve(
						rows.map((row) => ({ ...row, linesSeen: Number(row.linesSeen), linesDropped: Number(row.linesDropped), linesFailed: Number(row.linesFailed), linesSkipped: Number(row.linesSkipped) }))
					)
				);
			},
		},
		{
			name: "log_pipeline_versions",
			models: ["LogPipelineVersion"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.logPipelineVersion.findMany({
						where: { pipeline: { databaseConfigId: { in: ids } } },
						select: { pipelineId: true, id: true, version: true, enabled: true, processors: true, createdByUserId: true, createdAt: true },
					})
				);
			},
		},
		{
			// SHIELD: spam filters and their hourly counts.
			name: "spam_filter_rules",
			models: ["SpamFilterRule"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.spamFilterRule.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							id: true,
							name: true,
							signal: true,
							conditions: true,
							action: true,
							keepPercent: true,
							keepErrors: true,
							mode: true,
							enabled: true,
							position: true,
							createdByUserId: true,
							updatedByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			name: "spam_filter_rule_hours",
			models: ["SpamFilterRuleHour"],
			rows: async function* () {
				const ids = await configIds();
				const rows = await prisma.spamFilterRuleHour.findMany({
					where: { databaseConfigId: { in: ids } },
					select: { databaseConfigId: true, ruleId: true, hour: true, matched: true, dropped: true, wouldDrop: true, sampledKept: true, guarded: true, bytes: true, droppedErrors: true, droppedDurationMs: true },
				});
				// A BigInt does not serialise to JSON; the counters fit a number.
				yield* all(
					Promise.resolve(
						rows.map((row) => ({
							...row,
							matched: Number(row.matched),
							dropped: Number(row.dropped),
							wouldDrop: Number(row.wouldDrop),
							sampledKept: Number(row.sampledKept),
							guarded: Number(row.guarded),
							bytes: Number(row.bytes),
							droppedErrors: Number(row.droppedErrors),
							droppedDurationMs: Number(row.droppedDurationMs),
						}))
					)
				);
			},
		},
		{
			// SHIELD: log-based metrics.
			name: "log_metrics",
			models: ["LogMetric"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.logMetric.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							id: true,
							key: true,
							name: true,
							description: true,
							aggregation: true,
							attribute: true,
							conditions: true,
							groupBy: true,
							intervalSec: true,
							enabled: true,
							computedUntil: true,
							lastRunAt: true,
							lastError: true,
							createdByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: query dashboards.
			name: "query_dashboards",
			models: ["QueryDashboard"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.queryDashboard.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, id: true, workspace: true, title: true, description: true, definition: true, version: true, starter: true, createdByUserId: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		{
			// SHIELD: security rules engine.
			name: "security_rule_set_versions",
			models: ["SecurityRuleSetVersion"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.securityRuleSetVersion.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, id: true, version: true, rules: true, appRoutes: true, change: true, source: true, comment: true, changedByUserId: true, approvedByUserId: true, rolledBackFromVersion: true, createdAt: true },
					})
				);
			},
		},
		{
			// SHIELD: ingest caps.
			name: "ingest_caps",
			models: ["IngestCap"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.ingestCap.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, id: true, signal: true, service: true, dailyLimit: true, keepPercent: true, overflowKeepPercent: true, keepErrors: true, enabled: true, createdByUserId: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		{
			name: "ingest_label_rules",
			models: ["IngestLabelRule"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.ingestLabelRule.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, id: true, signal: true, metric: true, label: true, enabled: true, createdByUserId: true, updatedByUserId: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		{
			name: "ingest_usage_days",
			models: ["IngestUsageDay"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.ingestUsageDay.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, day: true, signal: true, service: true, received: true, kept: true, capped: true, sampled: true, labelsDropped: true, bytes: true },
					})
				);
			},
		},
		{
			// SHIELD: saved views of the telemetry explorers.
			name: "telemetry_saved_views",
			models: ["TelemetrySavedView"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.telemetrySavedView.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, id: true, signal: true, name: true, filters: true, shared: true, createdByUserId: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		{
			// SHIELD: trace funnels.
			name: "trace_funnels",
			models: ["TraceFunnel"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.traceFunnel.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, id: true, name: true, definition: true, shared: true, createdByUserId: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		{
			// SHIELD: code security.
			name: "code_scans",
			models: ["CodeScan"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.codeScan.findMany({ where: { databaseConfigId: { in: ids } }, select: { id: true, databaseConfigId: true, app: true, targetType: true, targetName: true, commit: true, branch: true, scanner: true, scannerVersion: true, truncated: true, critical: true, high: true, medium: true, low: true, unknown: true, misconfigurations: true, secrets: true, components: true, aiComponents: true, uploadedBy: true, createdAt: true } }));
			},
		},
		{
			// SHIELD: code security.
			name: "code_scan_findings",
			models: ["CodeScanFinding"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.codeScanFinding.findMany({ where: { databaseConfigId: { in: ids } }, select: { id: true, scanId: true, databaseConfigId: true, app: true, kind: true, fingerprint: true, ruleId: true, aliases: true, packageName: true, packageVersion: true, fixedVersion: true, ecosystem: true, purl: true, severity: true, cvss: true, title: true, cwe: true, publishedAt: true, file: true, line: true, resolution: true, aiComponent: true, firstSeenAt: true } }));
			},
		},
		{
			// SHIELD: code security.
			name: "code_scan_components",
			models: ["CodeScanComponent"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.codeScanComponent.findMany({ where: { databaseConfigId: { in: ids } }, select: { id: true, scanId: true, databaseConfigId: true, app: true, name: true, version: true, ecosystem: true, purl: true, direct: true, file: true, aiComponent: true } }));
			},
		},
		{
			// SHIELD: code security.
			name: "code_finding_statuses",
			models: ["CodeFindingStatus"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.codeFindingStatus.findMany({ where: { databaseConfigId: { in: ids } }, select: { id: true, databaseConfigId: true, fingerprint: true, status: true, note: true, updatedByUserId: true, createdAt: true, updatedAt: true } }));
			},
		},
		{
			// SHIELD: feature flags as saved (the salt stays behind: it only seeds bucketing).
			name: "feature_flags",
			models: ["FeatureFlag"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.featureFlag.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							id: true,
							key: true,
							name: true,
							description: true,
							type: true,
							variations: true,
							offVariation: true,
							on: true,
							rules: true,
							fallthrough: true,
							archived: true,
							appName: true,
							version: true,
							updatedByUserId: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: Shield360 Bot Check — each site, never its secret or the secret's hash.
			name: "bot_check_sites",
			models: ["BotCheckSite"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.botCheckSite.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, id: true, name: true, publicKey: true, hostnames: true, mode: true, allowSandboxed: true, highVolume: true, secretRotatedAt: true, createdByUserId: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		{
			name: "bot_check_events",
			models: ["BotCheckEvent"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.botCheckEvent.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, id: true, siteId: true, success: true, verdict: true, errorCodes: true, signals: true, hostname: true, agent: true, scope: true, createdAt: true },
					})
				);
			},
		},
		{
			// SHIELD: browser monitoring (RUM) — each public browser key.
			name: "browser_keys",
			models: ["BrowserKey"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.browserKey.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, id: true, name: true, publicKey: true, origins: true, queryParams: true, createdByUserId: true, revokedAt: true, lastUsedAt: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		{
			// SHIELD: "Secured by Shield360" badge — each app's badge and its last evaluation.
			name: "app_badges",
			models: ["AppBadge"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.appBadge.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							id: true,
							publicId: true,
							app: true,
							displayName: true,
							enabled: true,
							checks: true,
							allowedDomains: true,
							showOrganisation: true,
							status: true,
							results: true,
							evaluatedAt: true,
							lastVerifiedAt: true,
							failingSince: true,
							createdByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: feature flags — segments.
			name: "feature_flag_segments",
			models: ["FeatureFlagSegment"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.featureFlagSegment.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							id: true,
							key: true,
							name: true,
							description: true,
							conditions: true,
							version: true,
							updatedByUserId: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: feature flags — schedules.
			name: "feature_flag_schedules",
			models: ["FeatureFlagSchedule"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.featureFlagSchedule.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							id: true,
							flagId: true,
							name: true,
							steps: true,
							status: true,
							nextRunAt: true,
							createdByUserId: true,
							createdAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: feature flags — automations.
			name: "feature_flag_automations",
			models: ["FeatureFlagAutomation"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.featureFlagAutomation.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							id: true,
							flagId: true,
							name: true,
							triggerType: true,
							budgetId: true,
							threshold: true,
							detectionRuleId: true,
							action: true,
							enabled: true,
							cooldownMinutes: true,
							lastFiredAt: true,
							lastOutcome: true,
							createdByUserId: true,
							createdAt: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: feature flags — experiments.
			name: "feature_flag_experiments",
			models: ["FeatureFlagExperiment"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.featureFlagExperiment.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							id: true,
							flagId: true,
							name: true,
							hypothesis: true,
							metric: true,
							controlVariation: true,
							minSample: true,
							status: true,
							startedAt: true,
							stoppedAt: true,
							createdByUserId: true,
						},
					})
				);
			},
		},
		{
			// SHIELD: detection rules as written, with their run state.
			name: "detection_rules",
			models: ["DetectionRule"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.detectionRule.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							databaseConfigId: true,
							id: true,
							name: true,
							description: true,
							kind: true,
							severity: true,
							enabled: true,
							definition: true,
							actions: true,
							scheduleMinutes: true,
							cooldownMinutes: true,
							templateKey: true,
							version: true,
							lastRunAt: true,
							lastMatchAt: true,
							updatedByUserId: true,
							updatedAt: true,
						},
					})
				);
			},
		},
		{
			name: "sequence_policy_settings",
			models: ["SequencePolicySettings"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.sequencePolicySettings.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { databaseConfigId: true, allowedDomains: true, updatedByUserId: true, updatedAt: true },
					})
				);
			},
		},
		{
			name: "attestation_keys",
			models: ["AttestationKey"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.attestationKey.findMany({
						where: { databaseConfigId: { in: ids } },
						// The public half only.
						select: { databaseConfigId: true, keyId: true, publicKeyPem: true, createdAt: true },
					})
				);
			},
		},
		{
			name: "collector_install_keys",
			models: ["CollectorInstallKey"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.collectorInstallKey.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, name: true, databaseConfigId: true, createdByUserId: true, expiresAt: true, revokedAt: true, lastUsedAt: true, enrollCount: true, createdAt: true },
					})
				);
			},
		},
		{
			name: "collector_devices",
			models: ["CollectorDevice"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.collectorDevice.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, databaseConfigId: true, installKeyId: true, hostname: true, username: true, osType: true, arch: true, collectorVersion: true, enrolledAt: true, lastSeenAt: true, revokedAt: true },
					})
				);
			},
		},
		{
			// SHIELD: AI account identity — masked forms and keyed hashes, never the full identifier.
			name: "ai_account_identities",
			models: ["AiAccountIdentity"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiAccountIdentity.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, databaseConfigId: true, userName: true, hostName: true, tool: true, authMode: true, planTier: true, billingType: true, vendorOrgId: true, vendorOrgName: true, identifierKind: true, emailDomain: true, identifierMasked: true, identifierStored: true, accountKind: true, kindReason: true, source: true, readerVersion: true, firstSeenAt: true, lastSeenAt: true },
					})
				);
			},
		},
		{
			// SHIELD: Claude plan limits and extra usage, keyed by an unkeyed hash of the account id.
			name: "ai_plan_usage_readings",
			models: ["AiPlanUsageReading"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aiPlanUsageReading.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, databaseConfigId: true, userName: true, hostName: true, tool: true, plan: true, tier: true, fetchedAt: true, anchorDay: true, fiveHourUtil: true, fiveHourResetsAt: true, fiveHourLocked: true, sevenDayUtil: true, sevenDayResetsAt: true, sevenDayLocked: true, extraStatus: true, extraEnabled: true, extraUsed: true, extraCurrency: true, extraMonthlyLimit: true, extraCapReached: true },
					})
				);
			},
		},
		{
			name: "api_keys",
			models: ["APIKeys"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.aPIKeys.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, name: true, databaseConfigId: true, isDeleted: true, createdAt: true, lastUsedAt: true, createdByUserId: true, deletedAt: true, deletedByUserId: true },
					})
				);
			},
		},
		{
			name: "telemetry_sources",
			models: ["TelemetrySource"],
			rows: async function* () {
				const rows = await prisma.telemetrySource.findMany({
					where: inOrg,
					select: { id: true, projectId: true, name: true, environment: true, type: true, signals: true, settings: true, secretRef: true, isDefault: true, createdAt: true },
				});
				for (const { secretRef, settings, ...rest } of rows) {
					yield { ...rest, settings: redactSettings(settings), hasStoredSecret: Boolean(secretRef) };
				}
			},
		},
		{
			name: "telemetry_source_bindings",
			models: ["TelemetrySourceBinding"],
			rows: () =>
				all(
					prisma.telemetrySourceBinding.findMany({
						where: inOrg,
						select: { id: true, projectId: true, signal: true, environment: true, sourceId: true, databaseConfigId: true },
					})
				),
		},
		{
			name: "connectors",
			models: ["ConnectorInstance"],
			rows: async function* () {
				const rows = await prisma.connectorInstance.findMany({
					where: { OR: [{ organisationId }, { project: { organisationId } }] },
					select: { id: true, category: true, type: true, name: true, environment: true, organisationId: true, projectId: true, settings: true, secretRef: true, status: true, metadata: true, createdAt: true, updatedAt: true },
				});
				for (const { secretRef, settings, metadata, ...rest } of rows) {
					yield { ...rest, settings: redactSettings(settings), metadata: redactSettings(metadata), hasStoredSecret: Boolean(secretRef) };
				}
			},
		},
		{
			name: "connector_bindings",
			models: ["ConnectorBinding"],
			rows: async function* () {
				const rows = await prisma.connectorBinding.findMany({
					where: { connector: { OR: [{ organisationId }, { project: { organisationId } }] } },
					select: { id: true, connectorId: true, consumerType: true, consumerKey: true, environment: true, metadata: true, createdAt: true, updatedAt: true },
				});
				for (const { metadata, ...rest } of rows) yield { ...rest, metadata: redactSettings(metadata) };
			},
		},
		{
			name: "subscriptions",
			models: ["Subscription", "SubscriptionSeat", "SubscriptionCharge"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.subscription.findMany({
						where: { databaseConfigId: { in: ids } },
						include: { seats: true, charges: true },
					})
				);
			},
		},
		{
			name: "external_secret_stores",
			models: ["ExternalSecretStore"],
			rows: async function* () {
				const ids = await configIds();
				const rows = await prisma.externalSecretStore.findMany({
					where: { databaseConfigId: { in: ids } },
					select: { id: true, databaseConfigId: true, name: true, provider: true, settings: true, credentials: true, createdByUserId: true, createdAt: true },
				});
				for (const { credentials, settings, ...rest } of rows) {
					yield { ...rest, settings: redactSettings(settings), hasCredentials: Boolean(credentials) };
				}
			},
		},
		{
			name: "agent_identities",
			models: ["AgentIdentity"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.agentIdentity.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, databaseConfigId: true, name: true, description: true, agentKey: true, createdByUserId: true, lastUsedAt: true, revokedAt: true, createdAt: true },
					})
				);
			},
		},
		{
			name: "tool_resources",
			models: ["ToolResource"],
			rows: async function* () {
				const ids = await configIds();
				const rows = await prisma.toolResource.findMany({
					where: { databaseConfigId: { in: ids } },
					select: { id: true, databaseConfigId: true, kind: true, name: true, slug: true, description: true, settings: true, credentials: true, enabled: true, createdByUserId: true, createdAt: true },
				});
				for (const { credentials, settings, ...rest } of rows) {
					yield { ...rest, settings: redactSettings(settings), hasCredentials: Boolean(credentials) };
				}
			},
		},
		{
			name: "agent_grants",
			models: ["AgentGrant"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.agentGrant.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: gateway workspaces.
		{
			name: "gateway_workspaces",
			models: ["GatewayWorkspace"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.gatewayWorkspace.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: Copilot integration.
		{
			name: "gateway_approval_rules",
			models: ["GatewayApprovalRule"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.gatewayApprovalRule.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "gateway_approvals",
			models: ["GatewayApproval"],
			rows: async function* () {
				const ids = await configIds();
				// Never the keyed hash of the arguments.
				yield* all(
					prisma.gatewayApproval.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							ruleId: true,
							agentId: true,
							agentName: true,
							requestedByUserId: true,
							tool: true,
							summary: true,
							status: true,
							decidedByUserId: true,
							decidedVia: true,
							reason: true,
							decidedAt: true,
							usedAt: true,
							expiresAt: true,
							createdAt: true,
						},
					})
				);
			},
		},
		// SHIELD: Shield Protect.
		{
			name: "gateway_protect_settings",
			models: ["GatewayProtectSettings"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.gatewayProtectSettings.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "agent_action_policies",
			models: ["AgentActionPolicy"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.agentActionPolicy.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "gateway_actions",
			models: ["GatewayAction"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.gatewayAction.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: agent data gateway.
		{
			name: "data_dictionary",
			models: ["DataDictionaryTable"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.dataDictionaryTable.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "data_authorizations",
			models: ["DataAuthorization"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.dataAuthorization.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "data_access_records",
			models: ["DataAccessRecord"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.dataAccessRecord.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: agent authorization.
		{
			name: "agent_authorization_profiles",
			models: ["AgentAuthorizationProfile"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.agentAuthorizationProfile.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "agent_authorization_decisions",
			models: ["AgentAuthorizationDecision"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.agentAuthorizationDecision.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "agent_mandates",
			models: ["AgentMandate"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.agentMandate.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: trusted device keys — public keys only.
		{
			name: "edge_devices",
			models: ["EdgeDevice"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.edgeDevice.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: agent model keys — never the key's hash.
		{
			name: "agent_model_keys",
			models: ["AgentModelKey"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.agentModelKey.findMany({
						where: { databaseConfigId: { in: ids } },
						select: {
							id: true,
							databaseConfigId: true,
							agentId: true,
							name: true,
							vendors: true,
							models: true,
							modelMap: true,
							budgetUsd: true,
							budgetPeriod: true,
							requestsPerMinute: true,
							expiresAt: true,
							revokedAt: true,
							revokedByUserId: true,
							revokeReason: true,
							lastUsedAt: true,
							createdByUserId: true,
							createdAt: true,
						},
					})
				);
			},
		},
		// SHIELD: the kill switch's signed record.
		{
			name: "agent_kill_records",
			models: ["AgentKillRecord"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.agentKillRecord.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: agent Blueprints.
		{
			name: "agent_blueprints",
			models: ["AgentBlueprint"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.agentBlueprint.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "agent_mandate_payments",
			models: ["AgentMandatePayment"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.agentMandatePayment.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: inbound agents.
		{
			name: "inbound_agent_policies",
			models: ["InboundAgentPolicy"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.inboundAgentPolicy.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: agent request signing.
		{
			name: "agent_signers",
			models: ["AgentSigner"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.agentSigner.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "agent_signing_keys",
			models: ["AgentSigningKey"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.agentSigningKey.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: runtime protection.
		{
			name: "rasp_settings",
			models: ["RaspSetting"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.raspSetting.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: virtual patching — protections switched on from Known CVEs.
		{
			name: "virtual_patch_protections",
			models: ["VirtualPatchProtection"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.virtualPatchProtection.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: virtual patching — effectiveness counts per protection and day.
		{
			name: "virtual_patch_protection_stats",
			models: ["VirtualPatchProtectionStat"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.virtualPatchProtectionStat.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: virtual patching — verification verdicts per protection.
		{
			name: "virtual_patch_verifications",
			models: ["VirtualPatchVerification"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.virtualPatchVerification.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: security journey — decisions and comments on recommendations.
		{
			name: "security_journey_items",
			models: ["SecurityJourneyItem"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.securityJourneyItem.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "security_journey_comments",
			models: ["SecurityJourneyComment"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.securityJourneyComment.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: virtual patching — patches drafted on Known CVEs.
		{
			name: "virtual_patch_drafts",
			models: ["VirtualPatchDraft"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.virtualPatchDraft.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: virtual patching, OS layer — runtime containment policies.
		{
			name: "containment_policies",
			models: ["ContainmentPolicy"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.containmentPolicy.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: RASP environment defaults.
		{
			name: "rasp_environment_defaults",
			models: ["RaspEnvironmentDefaults"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.raspEnvironmentDefaults.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: RASP decision queue.
		{
			name: "rasp_queue_decisions",
			models: ["RaspQueueDecision"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.raspQueueDecision.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: runtime protection — custom rules.
		{
			name: "rasp_custom_rules",
			models: ["RaspCustomRule"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.raspCustomRule.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: collector protection — collector rules and decoy settings.
		{
			name: "collector_protection",
			models: ["CollectorProtection"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.collectorProtection.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: passive IAST — the statuses set on reported vulnerabilities.
		{
			name: "rasp_vulnerability_statuses",
			models: ["RaspVulnerabilityStatus"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.raspVulnerabilityStatus.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: RASP learning mode — suggestions and thresholds.
		{
			name: "rasp_learning_suggestions",
			models: ["RaspLearningSuggestion"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.raspLearningSuggestion.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "rasp_learning_settings",
			models: ["RaspLearningSettings"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.raspLearningSettings.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: behavior profiles — profile settings, observed shapes and entries.
		{
			name: "rasp_behavior_profiles",
			models: ["RaspBehaviorProfile"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.raspBehaviorProfile.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "rasp_behavior_observations",
			models: ["RaspBehaviorObservation"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.raspBehaviorObservation.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "rasp_behavior_entries",
			models: ["RaspBehaviorEntry"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.raspBehaviorEntry.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: behavior engine — findings per environment.
		{
			name: "behavior_findings",
			models: ["BehaviorFinding"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.behaviorFinding.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: Shield360 Edge — instances and settings (tokens are credentials, not exported).
		{
			name: "edge_instances",
			models: ["EdgeInstance"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(
					prisma.edgeInstance.findMany({
						where: { databaseConfigId: { in: ids } },
						select: { id: true, databaseConfigId: true, deviceId: true, name: true, version: true, routes: true, health: true, policyVersion: true, counters: true, enrolledAt: true, lastHeartbeatAt: true },
					})
				);
			},
		},
		{
			name: "edge_settings",
			models: ["EdgeSettings"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.edgeSettings.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "defend_settings",
			models: ["DefendSettings"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.defendSettings.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: uploads — upload protection settings (the reputation key stays encrypted).
		{
			name: "upload_protection_settings",
			models: ["UploadProtectionSetting"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.uploadProtectionSetting.findMany({ where: { databaseConfigId: { in: ids } }, select: { databaseConfigId: true, app: true, settings: true, reputationProvider: true, updatedByUserId: true, createdAt: true, updatedAt: true } }));
			},
		},
		// SHIELD: account protection — per-environment behavioral monitoring configuration.
		{
			name: "account_protection_config",
			models: ["AccountProtectionConfig"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.accountProtectionConfig.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "inbound_agent_decisions",
			models: ["InboundAgentDecision"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.inboundAgentDecision.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "agent_elevation_requests",
			models: ["AgentElevationRequest"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.agentElevationRequest.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "agent_access_reviews",
			models: ["AgentAccessReview"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.agentAccessReview.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		{
			name: "evaluation_configs",
			models: ["EvaluationConfigs"],
			rows: async function* () {
				const ids = await configIds();
				const rows = await prisma.evaluationConfigs.findMany({ where: { databaseConfigId: { in: ids } } });
				for (const { meta, ...rest } of rows) yield { ...rest, meta: redactSettings(meta) };
			},
		},
		{
			name: "pricing_configs",
			models: ["PricingConfigs"],
			rows: async function* () {
				const ids = await configIds();
				const rows = await prisma.pricingConfigs.findMany({ where: { databaseConfigId: { in: ids } } });
				for (const { meta, ...rest } of rows) yield { ...rest, meta: redactSettings(meta) };
			},
		},
		// SHIELD: compute cost — the project's own cluster rates.
		{
			name: "compute_cluster_rates",
			models: ["ComputeClusterRate"],
			rows: async function* () {
				const ids = await configIds();
				yield* await prisma.computeClusterRate.findMany({ where: { databaseConfigId: { in: ids } } });
			},
		},
		{
			name: "openground",
			models: ["OpenGround"],
			rows: async function* () {
				const ids = await configIds();
				const rows = await prisma.openGround.findMany({
					where: { databaseConfigId: { in: ids } },
					select: { id: true, databaseConfigId: true, requestMeta: true, responseMeta: true, stats: true, createdAt: true, createdByUserId: true },
				});
				for (const { requestMeta, responseMeta, ...rest } of rows) {
					yield { ...rest, requestMeta: redactSettings(requestMeta), responseMeta: redactSettings(responseMeta) };
				}
			},
		},
		// SHIELD: agent tests.
		{
			name: "agent_test_targets",
			models: ["AgentTestTarget"],
			rows: async function* () {
				const rows = await prisma.agentTestTarget.findMany({
					where: inOrg,
					select: { id: true, projectId: true, databaseConfigId: true, name: true, kind: true, settings: true, createdByUserId: true, createdAt: true, updatedAt: true },
				});
				for (const { settings, ...rest } of rows) yield { ...rest, settings: redactSettings(settings) };
			},
		},
		{
			name: "agent_test_suites",
			models: ["AgentTestSuite"],
			rows: () =>
				all(
					prisma.agentTestSuite.findMany({
						where: inOrg,
						select: {
							id: true,
							projectId: true,
							databaseConfigId: true,
							name: true,
							description: true,
							builtinKey: true,
							config: true,
							targetId: true,
							schedule: true,
							enabled: true,
							createdByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				),
		},
		{
			name: "agent_test_runs",
			models: ["AgentTestRun", "AgentTestResult"],
			rows: async function* () {
				// Paged by id, each run with its results written inside it.
				let cursor: string | undefined;
				for (;;) {
					const page = await prisma.agentTestRun.findMany({
						where: { organisationId },
						orderBy: { id: "asc" },
						take: 50,
						...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
						select: {
							id: true,
							projectId: true,
							databaseConfigId: true,
							suiteId: true,
							targetId: true,
							trigger: true,
							status: true,
							ciContext: true,
							total: true,
							passed: true,
							failed: true,
							errored: true,
							passRate: true,
							regressions: true,
							regressedTests: true,
							tokens: true,
							costUsd: true,
							error: true,
							runnerVersion: true,
							queuedAt: true,
							startedAt: true,
							finishedAt: true,
							results: {
								select: { testKey: true, description: true, outcome: true, score: true, error: true, assertions: true, transcript: true, latencyMs: true, tokens: true, category: true },
							},
						},
					});
					for (const row of page) yield row;
					if (page.length < 50) break;
					cursor = page[page.length - 1].id;
				}
			},
		},
		{
			name: "legal_holds",
			models: ["LegalHold"],
			rows: () => all(prisma.legalHold.findMany({ where: { organisationId } })),
		},
		// SHIELD: eDiscovery — cases, members, linked holds, searches, review
		// sets, review items (references only) and exports.
		{
			name: "ediscovery_cases",
			models: ["EdiscoveryCase"],
			rows: () =>
				all(
					prisma.ediscoveryCase.findMany({
						where: { organisationId },
						select: { id: true, databaseConfigId: true, name: true, matter: true, description: true, status: true, customTags: true, createdByUserId: true, createdAt: true, closedAt: true, closedByUserId: true, closeReason: true },
						orderBy: { createdAt: "asc" },
					})
				),
		},
		{
			name: "ediscovery_case_members",
			models: ["EdiscoveryCaseMember"],
			rows: () =>
				all(prisma.ediscoveryCaseMember.findMany({ where: { organisationId }, select: { id: true, caseId: true, userId: true, role: true, addedByUserId: true, createdAt: true } })),
		},
		{
			name: "ediscovery_case_holds",
			models: ["EdiscoveryCaseHold"],
			rows: () => all(prisma.ediscoveryCaseHold.findMany({ where: { organisationId }, select: { id: true, caseId: true, holdId: true, linkedByUserId: true, createdAt: true } })),
		},
		{
			name: "ediscovery_searches",
			models: ["EdiscoverySearch"],
			rows: () =>
				all(
					prisma.ediscoverySearch.findMany({
						where: { organisationId },
						select: { id: true, caseId: true, criteria: true, hitCount: true, countsBySource: true, runByUserId: true, createdAt: true },
						orderBy: { createdAt: "asc" },
					})
				),
		},
		{
			name: "ediscovery_review_sets",
			models: ["EdiscoveryReviewSet"],
			rows: () => all(prisma.ediscoveryReviewSet.findMany({ where: { organisationId }, select: { id: true, caseId: true, name: true, createdByUserId: true, createdAt: true } })),
		},
		{
			name: "ediscovery_review_items",
			models: ["EdiscoveryReviewItem"],
			rows: () =>
				all(
					prisma.ediscoveryReviewItem.findMany({
						where: { organisationId },
						select: { id: true, reviewSetId: true, caseId: true, holdId: true, source: true, recordKey: true, occurredAt: true, searchId: true, tags: true, note: true, reviewedByUserId: true, reviewedAt: true, addedAt: true },
						orderBy: [{ reviewSetId: "asc" }, { occurredAt: "asc" }],
					})
				),
		},
		{
			name: "ediscovery_exports",
			models: ["EdiscoveryExport"],
			rows: () =>
				all(
					prisma.ediscoveryExport.findMany({
						where: { organisationId },
						select: { id: true, reviewSetId: true, caseId: true, exportedByUserId: true, exportedAt: true, itemCount: true, files: true, manifestSha256: true, previousManifestSha256: true },
						orderBy: { exportedAt: "asc" },
					})
				),
		},
		{
			name: "end_customer_settings",
			models: ["EndCustomerSettings"],
			rows: () =>
				all(
					prisma.endCustomerSettings.findMany({
						where: { organisationId },
						select: { hashTenantIds: true, costShareThreshold: true, updatedByUserId: true, updatedAt: true },
					})
				),
		},
		{
			// SHIELD: budgets on AI spend, with what each measured last.
			name: "budgets",
			models: ["Budget"],
			rows: () =>
				all(
					prisma.budget.findMany({
						where: { organisationId },
						select: {
							id: true,
							projectId: true,
							databaseConfigId: true,
							name: true,
							scopeType: true,
							scopeValue: true,
							scopeLabel: true,
							period: true,
							amountUsd: true,
							basis: true,
							thresholds: true,
							ownerUserId: true,
							enabled: true,
							status: true,
							snapshot: true,
							alertState: true,
							lastEvaluatedAt: true,
							lastError: true,
							createdByUserId: true,
							createdAt: true,
							updatedAt: true,
						},
					})
				),
		},
		{
			// SHIELD: budget enforcement — override requests and decisions.
			name: "budget_overrides",
			models: ["BudgetOverride"],
			rows: () =>
				all(
					prisma.budgetOverride.findMany({
						where: { organisationId },
						select: {
							id: true,
							budgetId: true,
							projectId: true,
							databaseConfigId: true,
							subjectPerson: true,
							requestedByUserId: true,
							reason: true,
							requestedMinutes: true,
							status: true,
							decidedByUserId: true,
							decidedAt: true,
							decisionNote: true,
							startsAt: true,
							expiresAt: true,
							createdAt: true,
						},
					})
				),
		},
		{
			// SHIELD: vendor spend limits, as their connectors last read them.
			name: "vendor_spend_limits",
			models: ["VendorSpendLimit"],
			rows: () =>
				all(
					prisma.vendorSpendLimit.findMany({
						where: { organisationId },
						select: {
							id: true,
							projectId: true,
							databaseConfigId: true,
							connectorId: true,
							source: true,
							scopeType: true,
							scopeId: true,
							subject: true,
							subjectName: true,
							amount: true,
							currency: true,
							period: true,
							origin: true,
							originDetail: true,
							spent: true,
							spentAt: true,
							resetsAt: true,
							firstSeenAt: true,
							changedAt: true,
							syncedAt: true,
							removedAt: true,
						},
					})
				),
		},
		{
			// SHIELD: vendor spend limits — every change a sync noticed.
			name: "vendor_spend_limit_changes",
			models: ["VendorSpendLimitChange"],
			rows: () =>
				all(
					prisma.vendorSpendLimitChange.findMany({
						where: { organisationId },
						select: {
							id: true,
							limitId: true,
							projectId: true,
							databaseConfigId: true,
							connectorId: true,
							kind: true,
							amountBefore: true,
							amountAfter: true,
							originBefore: true,
							originAfter: true,
							previousSyncAt: true,
							detectedAt: true,
						},
					})
				),
		},
		{
			// SHIELD: chargeback — cost centres with what maps to them.
			name: "cost_centres",
			models: ["CostCentre", "CostCentreMapping"],
			rows: () =>
				all(
					prisma.costCentre.findMany({
						where: { organisationId },
						select: { id: true, name: true, code: true, ownerUserId: true, createdAt: true, mappings: { select: { id: true, kind: true, value: true, createdAt: true } } },
					})
				),
		},
		{
			name: "cost_allocation_rules",
			models: ["CostAllocationRule"],
			rows: () =>
				all(
					prisma.costAllocationRule.findMany({
						where: { organisationId },
						select: { id: true, name: true, projectId: true, method: true, targets: true, enabled: true, createdAt: true },
					})
				),
		},
		{
			name: "chargeback_settings",
			models: ["ChargebackSettings"],
			rows: () => all(prisma.chargebackSettings.findMany({ where: { organisationId }, select: { mode: true, updatedByUserId: true, updatedAt: true } })),
		},
		{
			// SHIELD: SIEM export destinations. Credentials never leave; only whether they are stored.
			name: "siem_destinations",
			models: ["SiemDestination"],
			rows: async function* () {
				const rows = await prisma.siemDestination.findMany({
					where: { organisationId },
					select: {
						id: true,
						organisationId: true,
						projectId: true,
						name: true,
						type: true,
						settings: true,
						credentials: true,
						categories: true,
						paused: true,
						startFrom: true,
						lastSuccessAt: true,
						createdByUserId: true,
						createdAt: true,
						updatedAt: true,
					},
				});
				for (const { credentials, settings, ...rest } of rows) {
					yield { ...rest, settings: redactSettings(settings), hasCredentials: Boolean(credentials) };
				}
			},
		},
		{
			name: "audit_log",
			models: ["AuditEvent"],
			rows: async function* () {
				// Paged by id: the audit log is the one set that grows without bound.
				// The organisation's events and its configs', as deletion purges them.
				const ids = await configIds();
				const where = { OR: [{ organisationId }, ...(ids.length ? [{ databaseConfigId: { in: ids } }] : [])] };
				let cursor: string | undefined;
				for (;;) {
					const page = await prisma.auditEvent.findMany({
						where,
						orderBy: { id: "asc" },
						take: 5000,
						...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
					});
					for (const row of page) yield row;
					if (page.length < 5000) return;
					cursor = page[page.length - 1].id;
				}
			},
		},
		// SHIELD: entity cost guardrails — per-entity sensitive data policies.
		{
			name: "data_policies",
			models: ["DataPolicy"],
			rows: async function* () {
				const ids = await configIds();
				yield* all(prisma.dataPolicy.findMany({ where: { databaseConfigId: { in: ids } } }));
			},
		},
		// SHIELD: AI governance rules — model restrictions, spend limits, kill switches, usage quotas.
		{
			name: "governance_rules",
			models: ["governance_rule"],
			rows: async function* () {
				yield* all(prisma.governance_rule.findMany({ where: { organisationId } }));
			},
		},
		// SHIELD: MSP partner organisations.
		{
			name: "partner_organizations",
			models: ["PartnerOrganization"],
			rows: async function* () {
				yield* all(prisma.partnerOrganization.findMany({ where: { organisationId } }));
			},
		},
	];
}
