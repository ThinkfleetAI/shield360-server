/**
 * @jest-environment node
 */
// Every Prisma call the export makes is recorded, so the test can check what
// was asked for: no field that holds a secret may ever be selected.
const calls: { model: string; args: Record<string, unknown> }[] = [];
const rowsFor: Record<string, unknown[]> = {};
jest.mock("@/lib/prisma", () => {
	const model = (name: string) => ({
		findMany: async (args: Record<string, unknown>) => {
			calls.push({ model: name, args });
			return rowsFor[name] || [];
		},
	});
	const names = [
		"organisation", "project", "projectEnvironment", "organisationUser", "projectUser", "organisationInvitedUser", "role",
		"databaseConfig", "databaseConfigUser", "collectorPolicy", "collectorAiEndpoints", "ingestPipelinePolicy", "approvedModelsPolicy", "openShellTarget", "openShellDelivery", "attestationKey", "collectorInstallKey",
		"collectorDevice", "aPIKeys", "telemetrySource", "telemetrySourceBinding", "connectorInstance", "subscription",
		"externalSecretStore", "agentIdentity", "toolResource", "agentGrant", "gatewayWorkspace", "evaluationConfigs", "pricingConfigs", "computeClusterRate", "legalHold", "auditEvent",
		// SHIELD: agent data gateway.
		"dataDictionaryTable", "dataAuthorization", "dataAccessRecord",
		// SHIELD: agent authorization.
		"agentAuthorizationProfile", "agentAuthorizationDecision", "agentElevationRequest", "agentAccessReview", "agentMandate", "agentMandatePayment", "agentModelKey", "edgeDevice", "agentKillRecord", "agentBlueprint", "inboundAgentPolicy", "inboundAgentDecision", "agentSigner", "agentSigningKey", "raspSetting", "virtualPatchProtection", "virtualPatchProtectionStat", "virtualPatchVerification", "securityJourneyItem", "securityJourneyComment", "containmentPolicy", "virtualPatchDraft", "raspEnvironmentDefaults", "raspQueueDecision", "raspCustomRule", "collectorProtection", "raspVulnerabilityStatus", "raspLearningSuggestion", "raspLearningSettings", "raspBehaviorProfile", "raspBehaviorObservation", "raspBehaviorEntry", "edgeInstance", "edgeSettings", "defendSettings", "uploadProtectionSetting",
		// SHIELD: behavior engine.
		"behaviorSettings", "behaviorFinding",
		// SHIELD: Copilot integration.
		"gatewayApprovalRule", "gatewayApproval",
		// SHIELD: Shield Protect.
		"gatewayProtectSettings", "agentActionPolicy", "gatewayAction",
		// SHIELD: feature flags.
		"featureFlag", "telemetrySavedView", "logPipeline", "logPipelineVersion", "spamFilterRule", "spamFilterRuleHour", "logMetric", "queryDashboard", "traceFunnel", "securityRuleSetVersion", "ingestCap", "ingestLabelRule", "ingestUsageDay", "codeScan", "codeScanFinding", "codeScanComponent", "codeFindingStatus", "featureFlagSegment", "featureFlagSchedule", "featureFlagAutomation", "featureFlagExperiment",
		// SHIELD: cost per end customer.
		"endCustomerSettings", "endCustomer", "endCustomerRevenue", "endCustomerUsagePush", "aiSecurityAppPolicy", "aiSecurityToolPin", "retentionPurgeJob",
		"collectionOverride", "databaseConfigInvitedUser", "connectorBinding", "openGround", "siemDestination",
		"agentTestTarget", "agentTestSuite", "agentTestRun", "aiInventoryRecord", "aiRisk", "aiRiskSettings", "controlApplicability", "controlStatusSnapshot", "evidencePackage", "complianceFinding", "complianceFindingEvent", "managementSystemSettings", "internalAudit", "internalAuditConclusion", "managementReview", "managementReviewAction", "aiIntakeRequest", "aiIntakeEvent", "impactAssessment", "impactAssessmentEvent", "euAiActProfile", "euAiActSystem", "aiSeriousIncident", "aiLiteracyRecord","analystSettings", "analystRun", "analystFinding", "analystCatalogEntry", "budget", "budgetOverride", "vendorSpendLimit", "vendorSpendLimitChange", "costCentre", "costAllocationRule", "chargebackSettings", "sequencePolicy", "sequencePolicySettings", "detectionRule", "appBadge", "botCheckSite", "botCheckEvent", "browserKey",
		"enforcementPolicy", "enforcementPolicyOverride", "dataRetentionPolicy", "dataRetentionOverride",
		// SHIELD: policy targeting.
		"enforcementTarget",
		// SHIELD: data classification catalog.
		"dataClassification",
		// SHIELD: dataset registry.
		"aiDataset",
		// SHIELD: third-party vendor oversight.
		"aiVendor", "vendorProcurementStandard",
		// SHIELD: model testing and oversight.
		"modelValidation", "modelMonitoringEntry", "modelMaterialChange", "modelValidationCadence", "modelComplianceReview", "aiRegulatoryAction", "aiConsumerComplaint",
		// SHIELD: change control.
		"policyChangeControl", "pendingPolicyChange", "enforcementPolicyVersion",
		// SHIELD: NAIC AIS Program.
		"naicFilingProfile", "aisProgramDocument", "aisProgramDocumentEvent", "aisCommittee", "aisProgramPerson", "aisTrainingProgramme", "aisTrainingCompletion", "naicExhibitBAnswer",
		// SHIELD: inventory lifecycle.
		"aiInventoryObservation", "aiInventorySnapshot", "aiInventoryChange", "aiInventoryLifecycleSettings",
		// SHIELD: NAIC AI system register.
		"aiSystemProfile", "aiRiskMethodology",
		// SHIELD: AI account identity.
		"aiAccountSettings", "aiAccountIdentity", "aiPlanUsageReading",
		// SHIELD: security cases and the review queue.
		"securityCase", "securityCaseEvidence", "securityCaseEvent", "analystCaseInvestigation", "analystAttackStory", "issueInvestigation", "issueInvestigationTurn", "reviewSamplingPolicy", "reviewItem",
		// SHIELD: activity provenance setting; adoption & ROI assumptions.
		"provenanceSetting", "adoptionRoiSettings",
		// SHIELD: transports.
		"transport", "transportEvent", "promptEnvironmentPin",
		// SHIELD: eDiscovery.
		"ediscoveryCase", "ediscoveryCaseMember", "ediscoveryCaseHold", "ediscoverySearch", "ediscoveryReviewSet", "ediscoveryReviewItem", "ediscoveryExport",
		// SHIELD: Shield360 for Microsoft 365.
		"contentCheckReport",
		// SHIELD: managed services.
		"providerGrant", "managedFinding", "investigationEdit",
		// SHIELD: managed tiers.
		"managedActionRequest", "managedPlaybook",
		// SHIELD: the AI spend & risk report's monthly email.
		"aiSpendRiskReportSchedule",
		// SHIELD: CVE impact reports and the report center.
		"cveImpactEvent", "cveImpactReportSettings", "generatedReport",
		// SHIELD: usage metering.
		"usageSnapshot",
		// SHIELD: account protection.
		"accountProtectionConfig",
		// SHIELD: entity cost guardrails.
		"dataPolicy",
		// SHIELD: AI governance rules.
		"governance_rule",
		// SHIELD: MSP partner organisations.
		"partnerOrganization",
	];
	return { __esModule: true, default: Object.fromEntries(names.map((n) => [n, model(n)])) };
});

import { Prisma } from "@prisma/client";
import { POSTGRES_MODELS, type ModelClass } from "@/lib/offboarding/postgres-models";
import { organisationRecordSets, redactSettings } from "@/lib/offboarding/postgres-records";

/** The Prisma client's delegate name for a model: APIKeys -> aPIKeys. */
const delegate = (model: string) => model[0].toLowerCase() + model.slice(1);

const SECRET_FIELDS = [
	"password", "apiKey", "apiKeyHash", "tokenHash", "keyHash", "privateKeyEncrypted", "guardFingerprintKey",
	"credentials", "secretRef", "query", "access_token", "refresh_token", "id_token",
];

// Obviously fake values standing in for stored secrets.
const FAKE_SECRET = "FAKE-SECRET-VALUE";
const FAKE_CIPHERTEXT = "enc:v1:FAKE";

function selectedFields(select: unknown, prefix = ""): string[] {
	if (!select || typeof select !== "object") return [];
	return Object.entries(select as Record<string, unknown>).flatMap(([k, v]) =>
		v && typeof v === "object" && "select" in (v as object)
			? [`${prefix}${k}`, ...selectedFields((v as { select: unknown }).select, `${k}.`)]
			: [`${prefix}${k}`]
	);
}

describe("organization export records", () => {
	beforeAll(async () => {
		rowsFor.databaseConfig = [{ id: "cfg1" }];
		rowsFor.telemetrySource = [{ id: "s1", settings: JSON.stringify({ url: "https://x", headers: { Authorization: FAKE_SECRET } }), secretRef: FAKE_CIPHERTEXT }];
		rowsFor.connectorInstance = [{ id: "c1", settings: JSON.stringify({ apiKey: FAKE_SECRET, site: "eu" }), metadata: "{}", secretRef: FAKE_CIPHERTEXT }];
		rowsFor.externalSecretStore = [{ id: "e1", settings: { region: "eu-west-1" }, credentials: FAKE_CIPHERTEXT }];
		rowsFor.toolResource = [{ id: "t1", settings: { url: "https://mcp" }, credentials: FAKE_CIPHERTEXT }];
		rowsFor.collectionOverride = [
			{ databaseConfigId: "cfg1", personKey: "ana", personName: "Ana", browsingLevel: "off", networkLevel: null, contentCapture: "minimal" },
		];
		rowsFor.attestationKey = [{ databaseConfigId: "cfg1", keyId: "k1", publicKeyPem: "PUBLIC-HALF" }];
		rowsFor.openGround = [{ id: "o1", requestMeta: JSON.stringify({ model: "m", apiKey: FAKE_SECRET }), responseMeta: "{}" }];
		rowsFor.connectorBinding = [{ id: "b1", metadata: JSON.stringify({ token: FAKE_SECRET, folder: "x" }) }];
		rowsFor.siemDestination = [
			{ id: "sd1", organisationId: "org1", type: "splunk_hec", settings: { url: "https://splunk.example", token: FAKE_SECRET }, credentials: FAKE_CIPHERTEXT },
		];
		for (const set of organisationRecordSets("org1")) {
			const out: unknown[] = [];
			for await (const row of set.rows()) out.push(row);
			rowsFor[`out:${set.name}`] = out;
		}
	});

	it("is scoped to the one organization", () => {
		for (const { model, args } of calls) {
			const where = JSON.stringify(args.where || {});
			if (model === "role") expect(where).toContain('"organisationId":"org1"');
			else expect([model, /org1|cfg1/.test(where)]).toEqual([model, true]);
		}
	});

	it("never selects a field that holds a secret", () => {
		for (const { model, args } of calls) {
			if (!args.select) {
				// Whole rows only for models with nothing secret in them.
				// SHIELD: agent data gateway — names, classes and counts; never a credential or a value.
				expect(["subscription", "agentGrant", "evaluationConfigs", "pricingConfigs", "computeClusterRate", "legalHold", "auditEvent", "dataDictionaryTable", "dataAuthorization", "dataAccessRecord", "agentAuthorizationProfile", "agentAuthorizationDecision", "agentElevationRequest", "agentAccessReview", "agentMandate", "agentMandatePayment", "agentKillRecord", "edgeDevice", "agentBlueprint", "inboundAgentPolicy", "inboundAgentDecision", "agentSigner", "agentSigningKey", "raspSetting", "virtualPatchProtection", "virtualPatchProtectionStat", "virtualPatchVerification", "securityJourneyItem", "securityJourneyComment", "containmentPolicy", "virtualPatchDraft", "raspEnvironmentDefaults", "raspQueueDecision", "raspCustomRule", "collectorProtection", "raspVulnerabilityStatus", "raspLearningSuggestion", "raspLearningSettings", "raspBehaviorProfile", "raspBehaviorObservation", "raspBehaviorEntry", "behaviorFinding", "edgeSettings", "defendSettings", "uploadProtectionSetting", "gatewayApprovalRule", "gatewayProtectSettings", "agentActionPolicy", "gatewayAction", "gatewayWorkspace", "accountProtectionConfig", "dataPolicy", "governance_rule", "partnerOrganization"]).toContain(model);
				continue;
			}
			const fields = selectedFields(args.select);
			for (const secret of SECRET_FIELDS) {
				const kept = model === "telemetrySource" || model === "connectorInstance" || model === "externalSecretStore" || model === "toolResource" || model === "siemDestination"
					// These read the reference only to say whether one is stored; the tests below check it never leaves.
					? false
					: fields.includes(secret) || fields.includes(`user.${secret}`);
				expect([model, secret, kept]).toEqual([model, secret, false]);
			}
		}
		const members = calls.find((c) => c.model === "organisationUser")!;
		expect(selectedFields(members.args.select)).not.toContain("user.password");
	});

	it("replaces secret-looking settings and says only whether a secret is stored", () => {
		const sources = rowsFor["out:telemetry_sources"] as Record<string, unknown>[];
		expect(sources[0]).toEqual({ id: "s1", settings: { url: "https://x", headers: "[redacted]" }, hasStoredSecret: true });
		const connectors = rowsFor["out:connectors"] as Record<string, unknown>[];
		expect(connectors[0]).toMatchObject({ settings: { apiKey: "[redacted]", site: "eu" }, hasStoredSecret: true });
		const everything = JSON.stringify(Object.entries(rowsFor).filter(([k]) => k.startsWith("out:")));
		expect(everything).not.toContain(FAKE_SECRET);
		expect(everything).not.toContain(FAKE_CIPHERTEXT);
	});

	it("reads each model with the scope its classification claims", () => {
		const scopeOf = (where: string, scope: string) => {
			if (scope === "organisation-id") return where.includes('"id":"org1"');
			if (scope === "organisation") return where.includes('"organisationId":"org1"');
			if (scope === "project") return where.includes('"project":{"organisationId":"org1"}');
			if (scope === "config") return where.includes('"databaseConfigId":{"in":["cfg1"]}');
			return true;
		};
		for (const [model, cls] of Object.entries(POSTGRES_MODELS as Record<string, ModelClass>)) {
			if (!cls.export.include || cls.export.scope === "nested") continue;
			const call = calls.find((c) => c.model === delegate(model));
			expect([model, Boolean(call)]).toEqual([model, true]);
			expect([model, scopeOf(JSON.stringify(call!.args.where), cls.export.scope)]).toEqual([model, true]);
		}
		// The configs themselves are found through the organisation's projects.
		expect(calls.filter((c) => c.model === "databaseConfig").every((c) => JSON.stringify(c.args.where) === '{"project":{"organisationId":"org1"}}')).toBe(true);
	});

	it("never selects a column whose name marks it as a secret, in any model of the schema", () => {
		// Text columns only: a boolean such as redactSecrets is a setting, not a secret.
		const SECRET_NAME = /(password|token|hash|secret|credential|private|^apiKey$|^query$|^guardFingerprintKey$)/i;
		// These read the reference only to report whether one is stored; the output test checks it never leaves.
		const REFERENCE_ONLY: Record<string, string[]> = {
			telemetrySource: ["secretRef"],
			connectorInstance: ["secretRef"],
			externalSecretStore: ["credentials"],
			toolResource: ["credentials"],
			siemDestination: ["credentials"],
			// SHIELD: the kill switch's record — chain hashes are public, and an examiner needs them to verify the chain.
			agentKillRecord: ["hash", "prevHash"],
			// SHIELD: virtual patching — the sha256 of a patch's public rule content, so a verification expires when the rules change.
			virtualPatchVerification: ["ruleHash"],
		};
		for (const model of Prisma.dmmf.datamodel.models) {
			const secrets = model.fields.filter((f) => f.kind === "scalar" && f.type === "String" && SECRET_NAME.test(f.name)).map((f) => f.name);
			for (const call of calls.filter((c) => c.model === delegate(model.name))) {
				const fields = call.args.select ? selectedFields(call.args.select) : secrets.length ? ["*"] : [];
				const leaked = secrets
					.filter((f) => fields.includes(f) || fields.includes("*"))
					.filter((f) => !REFERENCE_ONLY[call.model]?.includes(f));
				expect([model.name, leaked]).toEqual([model.name, []]);
			}
		}
	});

	it("exports the collection overrides and the public half of the attestation key", () => {
		expect(rowsFor["out:collection_overrides"]).toEqual(rowsFor.collectionOverride);
		const overrides = calls.find((c) => c.model === "collectionOverride")!;
		expect(selectedFields(overrides.args.select)).toEqual(
			expect.arrayContaining(["databaseConfigId", "personKey", "personName", "browsingLevel", "networkLevel", "contentCapture"])
		);
		const keys = calls.find((c) => c.model === "attestationKey")!;
		expect(selectedFields(keys.args.select)).toEqual(["databaseConfigId", "keyId", "publicKeyPem", "createdAt"]);
		expect(rowsFor["out:attestation_keys"]).toEqual([{ databaseConfigId: "cfg1", keyId: "k1", publicKeyPem: "PUBLIC-HALF" }]);
	});

	it("exports SIEM destinations with their settings, never their credentials", () => {
		expect(rowsFor["out:siem_destinations"]).toEqual([
			{ id: "sd1", organisationId: "org1", type: "splunk_hec", settings: { url: "https://splunk.example", token: "[redacted]" }, hasCredentials: true },
		]);
	});

	it("redacts secrets in comparison and binding JSON", () => {
		expect(rowsFor["out:openground"]).toEqual([{ id: "o1", requestMeta: { model: "m", apiKey: "[redacted]" }, responseMeta: {} }]);
		expect(rowsFor["out:connector_bindings"]).toEqual([{ id: "b1", metadata: { token: "[redacted]", folder: "x" } }]);
	});

	it("redacts encrypted values wherever they appear", () => {
		expect(redactSettings({ a: { b: FAKE_CIPHERTEXT }, token: "t", ok: 1 })).toEqual({ a: { b: "[redacted]" }, token: "[redacted]", ok: 1 });
	});
});
