const mockMigration = jest.fn();

const MIGRATION_MODULES = [
  "@/clickhouse/migrations/create-prompt-migration",
  "@/clickhouse/migrations/create-vault-migration",
  "@/clickhouse/migrations/create-evaluation-migration",
  "@/clickhouse/migrations/create-evaluation-type-defaults-migration",
  "@/clickhouse/migrations/create-cron-log-migration",
  "@/clickhouse/migrations/create-custom-dashboards-migration",
  "@/clickhouse/migrations/create-openground-migration",
  "@/clickhouse/migrations/create-rule-engine-migration",
  "@/clickhouse/migrations/create-controller-migration",
  "@/clickhouse/migrations/create-chat-migration",
  "@/clickhouse/migrations/create-agents-summary-migration",
  "@/clickhouse/migrations/create-agent-versions-migration",
  "@/clickhouse/migrations/create-agent-tool-calls-migration",
  "@/clickhouse/migrations/add-agent-tool-calls-redactions-migration",
  "@/clickhouse/migrations/create-directory-tables-migration",
  "@/clickhouse/migrations/create-vendor-spend-tables-migration",
  "@/clickhouse/migrations/create-guard-events-table-migration",
  "@/clickhouse/migrations/add-guard-events-findings-migration",
  "@/clickhouse/migrations/add-guard-events-policy-version-migration",
  "@/clickhouse/migrations/add-guard-events-file-migration",
  "@/clickhouse/migrations/create-injection-events-table-migration",
  "@/clickhouse/migrations/create-ai-security-events-table-migration",
  "@/clickhouse/migrations/create-edge-captures-table-migration",
  "@/clickhouse/migrations/create-policy-violations-table-migration",
  "@/clickhouse/migrations/create-ai-interactions-table-migration",
  "@/clickhouse/migrations/create-legal-hold-records-migration",
  "@/clickhouse/migrations/create-vendor-keys-migration",
  "@/clickhouse/migrations/create-vendor-costs-v2-migration",
  "@/clickhouse/migrations/add-vendor-key-hint-hashes-migration",
  "@/clickhouse/migrations/alter-controller-mode-migration",
  "@/clickhouse/migrations/add-controller-resource-attrs-migration",
  "@/clickhouse/migrations/add-controller-workload-key-migration",
  "@/clickhouse/migrations/add-controller-sdk-actions-migration",
  "@/clickhouse/migrations/add-controller-ttl-migration",
  "@/clickhouse/migrations/add-controller-cluster-id-migration",
  "@/clickhouse/migrations/update-controller-actions-ttl-migration",
  "@/clickhouse/migrations/generalize-controller-desired-states-migration",
  "@/clickhouse/migrations/add-controller-skipping-indexes-migration",
  "@/clickhouse/migrations/create-providers-migration",
  "@/clickhouse/migrations/add-provider-models-cache-prices-migration",
  "@/clickhouse/migrations/add-provider-models-price-provenance-migration",
  "@/clickhouse/migrations/create-provider-metadata-migration",
  "@/clickhouse/migrations/drop-legacy-openground-tables-migration",
  "@/clickhouse/migrations/seed-orcarouter-provider-migration",
  "@/clickhouse/migrations/seed-litellm-provider-migration",
  "@/clickhouse/migrations/add-provider-models-tiered-prices-migration",
  "@/clickhouse/migrations/seed-current-model-prices-migration",
  "@/clickhouse/migrations/encrypt-vault-values-migration",
  "@/clickhouse/migrations/add-chat-conversation-type-migration",
  "@/clickhouse/migrations/add-chat-message-model-attribution-migration",
  "@/clickhouse/migrations/create-trace-analysis-migration",
  "@/clickhouse/migrations/create-otter-runs-migration",
  "@/clickhouse/migrations/add-agents-summary-skip-indexes-migration",
  "@/clickhouse/migrations/optimize-agent-tables-storage-migration",
  "@/clickhouse/migrations/add-coding-agent-summary-fields-migration",
  "@/clickhouse/migrations/create-coding-agents-audit-migration",
  "@/clickhouse/migrations/add-coding-agent-loc-summary-fields-migration",
  "@/clickhouse/migrations/create-telemetry-rollups-migration",
  "@/clickhouse/migrations/alter-telemetry-rollups-dimensions-migration",
  "@/clickhouse/migrations/drop-vcs-migration",
  "@/clickhouse/migrations/create-collector-tables-migration",
  "@/clickhouse/migrations/add-collector-usage-overage-migration",
  "@/clickhouse/migrations/add-collector-usage-cache-tiers-migration",
  "@/clickhouse/migrations/add-collector-heartbeat-proxy-migration",
  "@/clickhouse/migrations/add-network-observation-app-identity-migration",
  "@/clickhouse/migrations/create-otel-tables-migration",
  "@/clickhouse/migrations/create-attribute-keys-migration",
  "@/clickhouse/migrations/add-otel-traces-span-environment-migration",
  "@/clickhouse/migrations/create-ai-code-tables-migration",
  "@/clickhouse/migrations/add-ai-code-session-fields-migration",
  "@/clickhouse/migrations/add-ai-code-measured-minutes-migration",
  "@/clickhouse/migrations/add-ai-code-pr-checks-migration",
  "@/clickhouse/migrations/add-ai-code-written-line-minutes-migration",
  "@/clickhouse/migrations/create-ai-code-attestations-migration",
  "@/clickhouse/migrations/add-siem-export-skip-indexes-migration",
  "@/clickhouse/migrations/add-derived-store-ttl-migration",
  "@/clickhouse/migrations/create-evaluation-coverage-migration",
  "@/clickhouse/migrations/create-activity-provenance-migration",
  "@/clickhouse/migrations/add-activity-provenance-chain-migration",
  "@/clickhouse/migrations/fix-coding-agents-cost-widget-migration",
  "@/clickhouse/migrations/create-trace-rollups-migration",
  "@/clickhouse/migrations/create-copilot-usage-tables-migration",
  "@/clickhouse/migrations/create-m365-copilot-tables-migration",
  "@/clickhouse/migrations/create-ai-software-table-migration",
  "@/clickhouse/migrations/add-ai-software-evidence-migration",
  "@/clickhouse/migrations/add-ai-software-sandboxes-migration",
  "@/clickhouse/migrations/add-collector-ai-runtime-signals-migration",
  "@/clickhouse/migrations/add-security-app-identity-migration",
  "@/clickhouse/migrations/create-feedback-migration",
  "@/clickhouse/migrations/create-guard-heartbeats-table-migration",
  "@/clickhouse/migrations/create-rasp-tables-migration",
  "@/clickhouse/migrations/add-rasp-retention-migration",
  "@/clickhouse/migrations/create-rasp-vulnerabilities-migration",
  "@/clickhouse/migrations/add-rasp-event-targets-migration",
  "@/clickhouse/migrations/add-security-event-trace-ids-migration",
  "@/clickhouse/migrations/add-rasp-upload-columns-migration",
  "@/clickhouse/migrations/add-rasp-attack-agent-columns-migration",
  "@/clickhouse/migrations/add-rasp-behavior-columns-migration",
  "@/clickhouse/migrations/add-rasp-evidence-columns-migration",
  "@/clickhouse/migrations/create-behavior-tables-migration",
  "@/clickhouse/migrations/create-service-map-tables-migration",
  "@/clickhouse/migrations/add-board-variables-migration",
  "@/clickhouse/migrations/create-log-metric-points-migration",
  "@/clickhouse/migrations/create-web-analytics-tables-migration",
  "@/clickhouse/migrations/create-rasp-guard-reach-migration",
  // SHIELD: account protection and email security.
  "@/clickhouse/migrations/create-sign-in-events-migration",
  "@/clickhouse/migrations/create-account-protection-tables-migration",
  "@/clickhouse/migrations/create-email-threats-migration",
];

describe("ClickHouse migration orchestration", () => {
  beforeEach(() => {
    jest.resetModules();
    mockMigration.mockReset();
    for (const moduleName of MIGRATION_MODULES) {
      jest.doMock(moduleName, () => ({
        __esModule: true,
        default: mockMigration,
      }));
    }
  });

  it("rejects when a migration reports partially failed queries", async () => {
    mockMigration.mockResolvedValue({ migrationExist: true });
    mockMigration.mockResolvedValueOnce({
      migrationExist: false,
      queriesRun: false,
    });

    const { default: migrations } = await import("@/clickhouse/migrations");

    await expect(migrations("db-1")).rejects.toThrow(
      'ClickHouse migration "create-prompt" failed',
    );
    // All independent creates may already be in flight, but dependent
    // groups must not start after the failed group completes.
    expect(mockMigration).toHaveBeenCalledTimes(12);
  });

  it("rejects when a migration returns no result", async () => {
    let callCount = 0;
    mockMigration.mockImplementation(async () => {
      callCount += 1;
      // Group 1 is 12 parallel creates; the first sequential migration is
      // add-controller-cluster-id's predecessor, alter-controller-mode.
      if (callCount === 13) return undefined;
      return { migrationExist: true };
    });

    const { default: migrations } = await import("@/clickhouse/migrations");

    await expect(migrations("db-1")).rejects.toThrow(
      'ClickHouse migration "alter-controller-mode" failed: the migration did not report successful completion',
    );
    expect(mockMigration).toHaveBeenCalledTimes(13);
  });

  it("rejects when the OrcaRouter seed fails and does not continue", async () => {
    let callCount = 0;
    mockMigration.mockImplementation(async () => {
      callCount += 1;
      // 12 independent creates + 9 controller schema steps + create-providers
      // + cache-prices + price-provenance + 2 parallel provider-group
      // migrations + seed.
      if (callCount === 27) return { err: "seed failed" };
      return { migrationExist: true };
    });

    const { default: migrations } = await import("@/clickhouse/migrations");

    await expect(migrations("db-1")).rejects.toThrow(
      'ClickHouse migration "seed-orcarouter-provider" failed: seed failed',
    );
    expect(mockMigration).toHaveBeenCalledTimes(27);
  });
});
