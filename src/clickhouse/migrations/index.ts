import CreateEvaluationMigration from "./create-evaluation-migration";
import CreateAgentToolCallsMigration from "./create-agent-tool-calls-migration";
import AddAgentToolCallsRedactionsMigration from "./add-agent-tool-calls-redactions-migration";
import CreateDirectoryTablesMigration from "./create-directory-tables-migration";
import CreateVendorSpendTablesMigration from "./create-vendor-spend-tables-migration";
import CreateGuardEventsTableMigration from "./create-guard-events-table-migration";
import AddGuardEventsFindingsMigration from "./add-guard-events-findings-migration";
import AddGuardEventsPolicyVersionMigration from "./add-guard-events-policy-version-migration";
import AddGuardEventsFileMigration from "./add-guard-events-file-migration";
import AddSecurityAppIdentityMigration from "./add-security-app-identity-migration";
import CreateGuardHeartbeatsTableMigration from "./create-guard-heartbeats-table-migration";
import CreateRaspTablesMigration from "./create-rasp-tables-migration";
import AddRaspRetentionMigration from "./add-rasp-retention-migration";
import CreateRaspVulnerabilitiesMigration from "./create-rasp-vulnerabilities-migration";
import AddRaspEventTargetsMigration from "./add-rasp-event-targets-migration";
import AddSecurityEventTraceIdsMigration from "./add-security-event-trace-ids-migration";
// SHIELD: uploads.
import AddRaspUploadColumnsMigration from "./add-rasp-upload-columns-migration";
import AddRaspAttackAgentColumnsMigration from "./add-rasp-attack-agent-columns-migration";
// SHIELD: behavior profiles.
import AddRaspBehaviorColumnsMigration from "./add-rasp-behavior-columns-migration";
// SHIELD: attack evidence — the input, the operation it reached and the code location on RASP events.
import AddRaspEvidenceColumnsMigration from "./add-rasp-evidence-columns-migration";
import CreateBehaviorTablesMigration from "./create-behavior-tables-migration";
import CreateServiceMapTablesMigration from "./create-service-map-tables-migration";
// SHIELD: web analytics.
import CreateWebAnalyticsTablesMigration from "./create-web-analytics-tables-migration";
// SHIELD: CVE function guards — reachability reports.
import CreateRaspGuardReachMigration from "./create-rasp-guard-reach-migration";
// SHIELD: dashboard variables — the board's variable definitions.
import AddBoardVariablesMigration from "./add-board-variables-migration";
// SHIELD: log-based metrics.
import CreateLogMetricPointsMigration from "./create-log-metric-points-migration";
import AddCollectorHeartbeatProxyMigration from "./add-collector-heartbeat-proxy-migration";
import AddNetworkObservationAppIdentityMigration from "./add-network-observation-app-identity-migration";
import CreateInjectionEventsTableMigration from "./create-injection-events-table-migration";
// SHIELD: AI app security events.
import CreateAiSecurityEventsTableMigration from "./create-ai-security-events-table-migration";
// SHIELD: content capture — request and response contents Edge captured.
import CreateEdgeCapturesTableMigration from "./create-edge-captures-table-migration";
import CreatePolicyViolationsTableMigration from "./create-policy-violations-table-migration";
import CreateAiInteractionsTableMigration from "./create-ai-interactions-table-migration";
import CreateLegalHoldRecordsMigration from "./create-legal-hold-records-migration";
import CreateVendorKeysMigration from "./create-vendor-keys-migration";
import CreateVendorCostsV2Migration from "./create-vendor-costs-v2-migration";
import AddVendorKeyHintHashesMigration from "./add-vendor-key-hint-hashes-migration";
import CreateEvaluationTypeDefaultsMigration from "./create-evaluation-type-defaults-migration";
import CreateCronLogMigration from "./create-cron-log-migration";
import CreatePromptMigration from "./create-prompt-migration";
import CreateVaultMigration from "./create-vault-migration";
import CreateCustomDashboardsMigration from "./create-custom-dashboards-migration";
import CreateOpengroundMigration from "./create-openground-migration";
import CreateRuleEngineMigration from "./create-rule-engine-migration";
import CreateControllerMigration from "./create-controller-migration";
import AlterControllerModeMigration from "./alter-controller-mode-migration";
import AddControllerResourceAttrsMigration from "./add-controller-resource-attrs-migration";
import AddControllerWorkloadKeyMigration from "./add-controller-workload-key-migration";
import AddControllerSDKActionsMigration from "./add-controller-sdk-actions-migration";
import AddControllerTTLMigration from "./add-controller-ttl-migration";
import AddControllerClusterIdMigration from "./add-controller-cluster-id-migration";
import UpdateControllerActionsTTLMigration from "./update-controller-actions-ttl-migration";
import GeneralizeControllerDesiredStatesMigration from "./generalize-controller-desired-states-migration";
import CreateChatMigration from "./create-chat-migration";
import AddChatConversationTypeMigration from "./add-chat-conversation-type-migration";
import AddChatMessageModelAttributionMigration from "./add-chat-message-model-attribution-migration";
import CreateProvidersMigration from "./create-providers-migration";
import CreateProviderMetadataMigration from "./create-provider-metadata-migration";
import DropLegacyOpengroundTablesMigration from "./drop-legacy-openground-tables-migration";
import EncryptVaultValuesMigration from "./encrypt-vault-values-migration";
import AddControllerSkippingIndexesMigration from "./add-controller-skipping-indexes-migration";
import CreateTraceAnalysisMigration from "./create-trace-analysis-migration";
import CreateOtterRunsMigration from "./create-otter-runs-migration";
import CreateAgentsSummaryMigration from "./create-agents-summary-migration";
import CreateAgentVersionsMigration from "./create-agent-versions-migration";
import AddAgentsSummarySkipIndexesMigration from "./add-agents-summary-skip-indexes-migration";
import OptimizeAgentTablesStorageMigration from "./optimize-agent-tables-storage-migration";
import AddCodingAgentSummaryFieldsMigration from "./add-coding-agent-summary-fields-migration";
import AddCodingAgentLOCSummaryFieldsMigration from "./add-coding-agent-loc-summary-fields-migration";
import CreateCodingAgentsAuditMigration from "./create-coding-agents-audit-migration";
import DropVcsMigration from "./drop-vcs-migration";
import AddProviderModelsCachePricesMigration from "./add-provider-models-cache-prices-migration";
import AddProviderModelsPriceProvenanceMigration from "./add-provider-models-price-provenance-migration";
import SeedOrcaRouterProviderMigration from "./seed-orcarouter-provider-migration";
import SeedLiteLLMProviderMigration from "./seed-litellm-provider-migration";
import AddProviderModelsTieredPricesMigration from "./add-provider-models-tiered-prices-migration";
import SeedCurrentModelPricesMigration from "./seed-current-model-prices-migration";
import CreateTelemetryRollupsMigration from "./create-telemetry-rollups-migration";
import AlterTelemetryRollupsDimensionsMigration from "./alter-telemetry-rollups-dimensions-migration";
import CreateCollectorTablesMigration from "./create-collector-tables-migration";
import AddCollectorUsageOverageMigration from "./add-collector-usage-overage-migration";
import AddCollectorUsageCacheTiersMigration from "./add-collector-usage-cache-tiers-migration";
import CreateOtelTablesMigration from "./create-otel-tables-migration";
import CreateAttributeKeysMigration from "./create-attribute-keys-migration";
import AddOtelTracesSpanEnvironmentMigration from "./add-otel-traces-span-environment-migration";
import CreateAiCodeTablesMigration from "./create-ai-code-tables-migration";
import AddAiCodeSessionFieldsMigration from "./add-ai-code-session-fields-migration";
import AddAiCodeMeasuredMinutesMigration from "./add-ai-code-measured-minutes-migration";
import AddAiCodePrChecksMigration from "./add-ai-code-pr-checks-migration";
// SHIELD: net value of AI code — minutes per written line.
import AddAiCodeWrittenLineMinutesMigration from "./add-ai-code-written-line-minutes-migration";
import CreateAiCodeAttestationsMigration from "./create-ai-code-attestations-migration";
import AddSiemExportSkipIndexesMigration from "./add-siem-export-skip-indexes-migration";
import AddDerivedStoreTTLMigration from "./add-derived-store-ttl-migration";
import CreateEvaluationCoverageMigration from "./create-evaluation-coverage-migration";
// SHIELD: activity provenance.
import CreateActivityProvenanceMigration from "./create-activity-provenance-migration";
import AddActivityProvenanceChainMigration from "./add-activity-provenance-chain-migration";
import FixCodingAgentsCostWidgetMigration from "./fix-coding-agents-cost-widget-migration";
import CreateTraceRollupsMigration from "./create-trace-rollups-migration";
import CreateCopilotUsageTablesMigration from "./create-copilot-usage-tables-migration";
import CreateM365CopilotTablesMigration from "./create-m365-copilot-tables-migration";
import CreateAiSoftwareTableMigration from "./create-ai-software-table-migration";
import AddAiSoftwareEvidenceMigration from "./add-ai-software-evidence-migration";
// SHIELD: agent sandboxes — OpenShell's running sandbox count.
import AddAiSoftwareSandboxesMigration from "./add-ai-software-sandboxes-migration";
import AddCollectorAiRuntimeSignalsMigration from "./add-collector-ai-runtime-signals-migration";
// SHIELD: user feedback.
import CreateFeedbackMigration from "./create-feedback-migration";
// SHIELD: account protection and email security.
import CreateSignInEventsMigration from "./create-sign-in-events-migration";
import CreateAccountProtectionTablesMigration from "./create-account-protection-tables-migration";
import CreateEmailThreatsMigration from "./create-email-threats-migration";

type MigrationResult = {
	migrationExist?: boolean;
	queriesRun?: boolean;
	err?: unknown;
	data?: unknown;
};

function migrationSucceeded(result: unknown): result is MigrationResult {
	if (!result || typeof result !== "object") return false;

	const migrationResult = result as MigrationResult;
	if (migrationResult.err) return false;
	if (migrationResult.migrationExist === true) return true;
	if ("queriesRun" in migrationResult) {
		return migrationResult.queriesRun === true;
	}

	// A few legacy migrations return `{ data: ... }` instead of the
	// migrationHelper result shape. Keep accepting that successful contract,
	// while rejecting missing or unrecognised results.
	return "data" in migrationResult;
}

async function runMigration(name: string, migration: () => Promise<unknown>): Promise<MigrationResult> {
	const result = await migration();
	if (migrationSucceeded(result)) return result;

	const details = result && typeof result === "object" && "err" in result ? String((result as MigrationResult).err) : "the migration did not report successful completion";
	throw new Error(`ClickHouse migration "${name}" failed: ${details}`);
}

export default async function migrations(databaseConfigId?: string) {
	// Group 1: Independent table creations (safe to parallel)
	await Promise.all([
		runMigration("create-prompt", () => CreatePromptMigration(databaseConfigId)),
		runMigration("create-vault", () => CreateVaultMigration(databaseConfigId)),
		runMigration("create-evaluation", () => CreateEvaluationMigration(databaseConfigId)),
		runMigration("create-evaluation-type-defaults", () => CreateEvaluationTypeDefaultsMigration(databaseConfigId)),
		runMigration("create-cron-log", () => CreateCronLogMigration(databaseConfigId)),
		runMigration("create-custom-dashboards", () => CreateCustomDashboardsMigration(databaseConfigId)),
		runMigration("create-openground", () => CreateOpengroundMigration(databaseConfigId)),
		runMigration("create-rule-engine", () => CreateRuleEngineMigration(databaseConfigId)),
		runMigration("create-controller", () => CreateControllerMigration(databaseConfigId)),
		runMigration("create-chat", () => CreateChatMigration(databaseConfigId)),
		runMigration("create-agents-summary", () => CreateAgentsSummaryMigration(databaseConfigId)),
		runMigration("create-agent-versions", () => CreateAgentVersionsMigration(databaseConfigId)),
	]);

	// Group 2: Controller schema modifications (must be sequential --
	// each ALTER/CREATE depends on the previous step completing)
	await runMigration("alter-controller-mode", () => AlterControllerModeMigration(databaseConfigId));
	await runMigration("add-controller-resource-attrs", () => AddControllerResourceAttrsMigration(databaseConfigId));
	await runMigration("add-controller-workload-key", () => AddControllerWorkloadKeyMigration(databaseConfigId));
	await runMigration("add-controller-sdk-actions", () => AddControllerSDKActionsMigration(databaseConfigId));
	await runMigration("add-controller-ttl", () => AddControllerTTLMigration(databaseConfigId));
	await runMigration("add-controller-cluster-id", () => AddControllerClusterIdMigration(databaseConfigId));
	await runMigration("update-controller-actions-ttl", () => UpdateControllerActionsTTLMigration(databaseConfigId));
	await runMigration("generalize-controller-desired-states", () => GeneralizeControllerDesiredStatesMigration(databaseConfigId));
	await runMigration("add-controller-skipping-indexes", () => AddControllerSkippingIndexesMigration(databaseConfigId));

	// Group 3: Provider migrations (sequential -- metadata depends on providers)
	await runMigration("create-providers", () => CreateProvidersMigration(databaseConfigId));
	await runMigration("add-provider-models-cache-prices", () => AddProviderModelsCachePricesMigration(databaseConfigId));
	// SHIELD: where each price came from; runs before the seeds so they can
	// label the rows they insert.
	await runMigration("add-provider-models-price-provenance", () => AddProviderModelsPriceProvenanceMigration(databaseConfigId));
	await Promise.all([
		runMigration("create-provider-metadata", () => CreateProviderMetadataMigration(databaseConfigId)),
		runMigration("drop-legacy-openground-tables", () => DropLegacyOpengroundTablesMigration(databaseConfigId)),
	]);
	await runMigration("seed-orcarouter-provider", () => SeedOrcaRouterProviderMigration(databaseConfigId));
	await runMigration("seed-litellm-provider", () => SeedLiteLLMProviderMigration(databaseConfigId));
	// SHIELD: one-hour cache-write and long-context prices, then the current
	// seeded prices (Claude 5.x, GPT-5.6) for tenants seeded before them.
	await runMigration("add-provider-models-tiered-prices", () => AddProviderModelsTieredPricesMigration(databaseConfigId));
	await runMigration("seed-current-model-prices", () => SeedCurrentModelPricesMigration(databaseConfigId));

	await runMigration("encrypt-vault-values", () => EncryptVaultValuesMigration(databaseConfigId));
	await runMigration("add-chat-conversation-type", () => AddChatConversationTypeMigration(databaseConfigId));
	await runMigration("add-chat-message-model-attribution", () => AddChatMessageModelAttributionMigration(databaseConfigId));
	await runMigration("create-trace-analysis", () => CreateTraceAnalysisMigration(databaseConfigId));
	await runMigration("create-otter-runs", () => CreateOtterRunsMigration(databaseConfigId));

	// Group 4: Agent table optimisations (sequential -- must run after the
	// agents-summary + agent-versions CREATEs).
	await runMigration("add-agents-summary-skip-indexes", () => AddAgentsSummarySkipIndexesMigration(databaseConfigId));
	await runMigration("optimize-agent-tables-storage", () => OptimizeAgentTablesStorageMigration(databaseConfigId));

	// Group 5: Coding-agent extensions (sequential — must run after
	// agents_summary exists; safe to parallel within itself).
	await Promise.all([
		runMigration("add-coding-agent-summary-fields", () => AddCodingAgentSummaryFieldsMigration(databaseConfigId)),
		runMigration("create-coding-agents-audit", () => CreateCodingAgentsAuditMigration(databaseConfigId)),
	]);

	// Group 6: LOC / commit / PR rollup columns. Must run after the
	// initial coding-agent summary fields migration because both ALTER
	// the same `shield360_agents_summary` table; ClickHouse serialises
	// ALTERs on a single table anyway, but ordering the awaits keeps
	// the dependency explicit.
	await runMigration("add-coding-agent-loc-summary-fields", () => AddCodingAgentLOCSummaryFieldsMigration(databaseConfigId));

	await runMigration("create-telemetry-rollups", () => CreateTelemetryRollupsMigration(databaseConfigId));
	await runMigration("alter-telemetry-rollups-dimensions", () => AlterTelemetryRollupsDimensionsMigration(databaseConfigId));

	// Group 7: Drop the never-populated v2 GitHub App VCS tables that
	// earlier deployments created via the now-removed
	// `create-vcs-migration`. Runs last so stale deployments still get
	// the cleanup, and uses IF EXISTS so fresh installs are no-ops.
	await runMigration("drop-vcs", () => DropVcsMigration(databaseConfigId));

	// Group 8: Endpoint-collector tables, which the platform's ingest route
	// writes to directly. No longer depends on otel_logs.
	await runMigration("collector-tables-tenant-scoped", () => CreateCollectorTablesMigration(databaseConfigId));
	await runMigration("add-collector-usage-overage", () => AddCollectorUsageOverageMigration(databaseConfigId));
	// SHIELD: one-hour cache writes and the plan tier on collector usage.
	await runMigration("add-collector-usage-cache-tiers", () => AddCollectorUsageCacheTiersMigration(databaseConfigId));
	// SHIELD: the AI proxy's status in the heartbeat.
	await runMigration("add-collector-heartbeat-proxy", () => AddCollectorHeartbeatProxyMigration(databaseConfigId));
	// SHIELD: AI app detection — endpoint kind and app identity on network observations.
	await runMigration("add-network-observation-app-identity", () => AddNetworkObservationAppIdentityMigration(databaseConfigId));

	// Group 9: The MCP gateway's record of agent tool searches and calls.
	// Independent of everything above; last so it shifts no earlier step.
	await runMigration("create-agent-tool-calls", () => CreateAgentToolCallsMigration(databaseConfigId));
	await runMigration("add-agent-tool-calls-redactions", () => AddAgentToolCallsRedactionsMigration(databaseConfigId));

	// Group 10: People and devices from identity and security connectors.
	await runMigration("create-directory-tables", () => CreateDirectoryTablesMigration(databaseConfigId));

	// Group 11: AI spend as vendors bill it, and their seat rosters.
	await runMigration("create-vendor-spend-tables", () => CreateVendorSpendTablesMigration(databaseConfigId));

	// Group 12: What guards stopped before it reached a model (compliance).
	await runMigration("create-guard-events-table", () => CreateGuardEventsTableMigration(databaseConfigId));
	await runMigration("add-guard-events-findings", () => AddGuardEventsFindingsMigration(databaseConfigId));
	// SHIELD: the policy version and send-anyway reason the browser extension reports.
	await runMigration("add-guard-events-policy-version", () => AddGuardEventsPolicyVersionMigration(databaseConfigId));
	// SHIELD: the type, size bucket and inspection outcome of an uploaded file.
	await runMigration("add-guard-events-file", () => AddGuardEventsFileMigration(databaseConfigId));
	// SHIELD: prompt-injection detections, kept like guard events.
	await runMigration("create-injection-events-table", () => CreateInjectionEventsTableMigration(databaseConfigId));
	// SHIELD: AI app security — what the SDKs' checks found, per app.
	await runMigration("create-ai-security-events-table", () => CreateAiSecurityEventsTableMigration(databaseConfigId));
	// SHIELD: sequence-policy violations, kept like guard events.
	await runMigration("create-policy-violations-table", () => CreatePolicyViolationsTableMigration(databaseConfigId));
	// SHIELD: interaction records — every prompt submitted to an AI site.
	await runMigration("create-ai-interactions-table", () => CreateAiInteractionsTableMigration(databaseConfigId));

	// Group 13: Copies of records under legal hold.
	await runMigration("create-legal-hold-records", () => CreateLegalHoldRecordsMigration(databaseConfigId));

	// Group 14: API keys as vendors list them, so spend can be attributed to
	// the people and apps that use them.
	await runMigration("create-vendor-keys", () => CreateVendorKeysMigration(databaseConfigId));
	// SHIELD: vendor costs keyed by API key too, so split costs are not deduplicated away.
	await runMigration("create-vendor-costs-v2", () => CreateVendorCostsV2Migration(databaseConfigId));
	// SHIELD: vendor key hints kept as keyed hashes only, never characters.
	await runMigration("add-vendor-key-hint-hashes", () => AddVendorKeyHintHashesMigration(databaseConfigId));

	// Group 15: The OpenTelemetry tables, as the collector's exporter creates
	// them, so the platform can write a tenant's telemetry into the tenant's
	// own database. Independent of everything above.
	await runMigration("create-otel-tables", () => CreateOtelTablesMigration(databaseConfigId));
	// SHIELD: which attribute keys telemetry carries, kept on insert by
	// materialized views over the tables above, so filter pickers do not scan
	// otel_traces for mapKeys().
	await runMigration("create-attribute-keys", () => CreateAttributeKeysMigration(databaseConfigId));
	// SHIELD: the span attribute gen_ai.environment as its own column, so the
	// environment filter does not read the SpanAttributes map.
	await runMigration("add-otel-traces-span-environment", () => AddOtelTracesSpanEnvironmentMigration(databaseConfigId));

	// Group 16: AI code rework — the provenance ledger of agent-written lines,
	// the rework events later commits produce, cost patterns in added code,
	// and the project's cost assumptions. Independent of everything above.
	await runMigration("create-ai-code-tables", () => CreateAiCodeTablesMigration(databaseConfigId));
	await runMigration("add-ai-code-session-fields", () => AddAiCodeSessionFieldsMigration(databaseConfigId));
	await runMigration("add-ai-code-measured-minutes", () => AddAiCodeMeasuredMinutesMigration(databaseConfigId));
	await runMigration("add-ai-code-pr-checks", () => AddAiCodePrChecksMigration(databaseConfigId));
	await runMigration("add-ai-code-written-line-minutes", () => AddAiCodeWrittenLineMinutesMigration(databaseConfigId));
	await runMigration("create-ai-code-attestations", () => CreateAiCodeAttestationsMigration(databaseConfigId));

	// Group 17: SHIELD: skip indexes on the arrival times the SIEM exporter
	// reads from its cursors (guard events, network observations, gateway calls).
	await runMigration("add-siem-export-skip-indexes", () => AddSiemExportSkipIndexesMigration(databaseConfigId));

	// Group 18: SHIELD: TTLs for derived stores (Rex chat, trace analyses,
	// Openground), which kept rows for ever. After every table they alter.
	await runMigration("add-derived-store-ttl", () => AddDerivedStoreTTLMigration(databaseConfigId));
	// Group 19: SHIELD: in-flight evaluation — what became of each span an
	// evaluation applied to when its content was not stored.
	await runMigration("create-evaluation-coverage", () => CreateEvaluationCoverageMigration(databaseConfigId));

	// Group 19: SHIELD: activity provenance — one record per action an AI
	// agent took. Independent of everything above.
	await runMigration("create-activity-provenance", () => CreateActivityProvenanceMigration(databaseConfigId));
	// SHIELD: activity provenance integrity — the hash chain's columns.
	await runMigration("add-activity-provenance-chain", () => AddActivityProvenanceChainMigration(databaseConfigId));

	// SHIELD: the seeded coding-agents cost widget counted a finished session
	// twice; rewrites boards already seeded. After the dashboard tables exist.
	await runMigration("fix-coding-agents-cost-widget", () => FixCodingAgentsCostWidgetMigration(databaseConfigId));

	// SHIELD: long-range telemetry — span rollups and the slim trace index, with
	// the views that fill them on insert. Metadata only; the background job
	// fills the past. After create-otel-tables (group 15).
	await runMigration("create-trace-rollups", () => CreateTraceRollupsMigration(databaseConfigId));

	// SHIELD: GitHub Copilot usage, seat activity and audit events as GitHub
	// reports them (the GitHub Copilot connector). Independent of everything above.
	await runMigration("create-copilot-usage-tables", () => CreateCopilotUsageTablesMigration(databaseConfigId));

	// SHIELD: Microsoft 365 Copilot — use by app and audited interactions.
	// Independent of everything above.
	await runMigration("create-m365-copilot-tables", () => CreateM365CopilotTablesMigration(databaseConfigId));

	// SHIELD: AI software inventory — installed AI apps, local model runtimes,
	// editor AI extensions and MCP servers. Independent of everything above.
	await runMigration("create-ai-software-table", () => CreateAiSoftwareTableMigration(databaseConfigId));
	// SHIELD: AI inside installed apps — the signatures found in each app. After the table it alters.
	await runMigration("add-ai-software-evidence", () => AddAiSoftwareEvidenceMigration(databaseConfigId));
	// SHIELD: agent sandboxes — a runtime's running sandboxes (NVIDIA OpenShell). After the table it alters.
	await runMigration("add-ai-software-sandboxes", () => AddAiSoftwareSandboxesMigration(databaseConfigId));

	// SHIELD: AI runtime signals — AI hostnames on network observations, and
	// applications with AI inference loaded. After the collector tables.
	await runMigration("add-collector-ai-runtime-signals", () => AddCollectorAiRuntimeSignalsMigration(databaseConfigId));

	// SHIELD: security per app — the app on guard decisions, injection
	// detections and sensitive-data findings. After the tables it alters.
	await runMigration("add-security-app-identity", () => AddSecurityAppIdentityMigration(databaseConfigId));
	// SHIELD: guard heartbeats — SDKs saying which guards they run (the badge's "guard on"). Independent of the tables above.
	await runMigration("create-guard-heartbeats-table", () => CreateGuardHeartbeatsTableMigration(databaseConfigId));

	// SHIELD: user feedback — ratings an application's users gave its AI
	// responses. Independent of everything above.
	await runMigration("create-feedback", () => CreateFeedbackMigration(databaseConfigId));

	// SHIELD: runtime protection (RASP) — attacks apps' SDKs saw and the
	// packages each app runs. Independent of everything above.
	await runMigration("create-rasp-tables", () => CreateRaspTablesMigration(databaseConfigId));
	// SHIELD: runtime protection retention — per-row expiry from the tenant's periods. After the tables it alters.
	await runMigration("add-rasp-retention", () => AddRaspRetentionMigration(databaseConfigId));
	// SHIELD: passive IAST — vulnerability reports, keyed by fingerprint. Independent of the tables above.
	await runMigration("create-rasp-vulnerabilities", () => CreateRaspVulnerabilitiesMigration(databaseConfigId));
	// SHIELD: RASP allow-list targets — target and SQL dialect columns. After the tables and retention columns it follows.
	await runMigration("add-rasp-event-targets", () => AddRaspEventTargetsMigration(databaseConfigId));
	// SHIELD: security event trace ids — on the RASP and AI security event tables. After add-rasp-event-targets.
	await runMigration("add-security-event-trace-ids", () => AddSecurityEventTraceIdsMigration(databaseConfigId));
	// SHIELD: uploads — what an uploaded file was, on RASP events.
	await runMigration("add-rasp-upload-columns", () => AddRaspUploadColumnsMigration(databaseConfigId));
	// SHIELD: AI attack agents — the client kind and mark reason on RASP events. After add-rasp-upload-columns.
	await runMigration("add-rasp-attack-agent-columns", () => AddRaspAttackAgentColumnsMigration(databaseConfigId));
	// SHIELD: behavior profiles — a novel behavior's shape and profile version on RASP events. After add-rasp-attack-agent-columns.
	await runMigration("add-rasp-behavior-columns", () => AddRaspBehaviorColumnsMigration(databaseConfigId));
	// SHIELD: attack evidence — payload, operation (column TTL on snippet_expires_at) and code location. After add-rasp-retention and add-rasp-behavior-columns.
	await runMigration("add-rasp-evidence-columns", () => AddRaspEvidenceColumnsMigration(databaseConfigId));

	// SHIELD: content capture — request and response contents Edge captured. Independent of everything above.
	await runMigration("create-edge-captures-table", () => CreateEdgeCapturesTableMigration(databaseConfigId));

	// SHIELD: behavior engine — the 10-minute series and masked log templates. Independent of everything above.
	await runMigration("create-behavior-tables", () => CreateBehaviorTablesMigration(databaseConfigId));
	// SHIELD: dashboard variables — a column on the boards table. After create-custom-dashboards (group 1).
	await runMigration("add-board-variables", () => AddBoardVariablesMigration(databaseConfigId));
	// SHIELD: log-based metrics — the points each metric is computed into. Independent of everything above.
	await runMigration("create-log-metric-points", () => CreateLogMetricPointsMigration(databaseConfigId));

	// SHIELD: service map from the host — the controller's host services and their connections. Independent of everything above.
	await runMigration("create-service-map-tables", () => CreateServiceMapTablesMigration(databaseConfigId));

	// SHIELD: web analytics — page views, identity links and the daily page rollup. Independent of everything above.
	await runMigration("create-web-analytics-tables", () => CreateWebAnalyticsTablesMigration(databaseConfigId));

	// SHIELD: CVE function guards — what the SDKs report of their guards. Independent of everything above.
	await runMigration("create-rasp-guard-reach", () => CreateRaspGuardReachMigration(databaseConfigId));

	// SHIELD: account protection — sign-in events, behavioral baselines and anomalies.
	await runMigration("create-sign-in-events", () => CreateSignInEventsMigration(databaseConfigId));
	await runMigration("create-account-protection-tables", () => CreateAccountProtectionTablesMigration(databaseConfigId));

	// SHIELD: email security — email threat findings from Graph mail scanning.
	await runMigration("create-email-threats", () => CreateEmailThreatsMigration(databaseConfigId));

	// SHIELD: log retention — the trace and log tables keep rows for the period
	// the organisation chose, including tables created since it was chosen.
	// Not a migration (it follows the setting) and never fails one; does
	// nothing where nobody chose a period.
	if (databaseConfigId) {
		const { reconcileLogRetention } = await import("@/lib/platform/retention/log-retention-apply");
		await reconcileLogRetention(databaseConfigId);
	}

	// Built-in dashboard seeding (LLM / Vector DB / GPU / Coding
	// Agents / future) lives inside `create-custom-dashboards-migration`
	// and runs on every boot via per-title idempotent upsert -- no
	// per-board one-off migration is needed when a new built-in board
	// is added to `SEEDED_DASHBOARDS` (see seed/dashboards.ts).
}
