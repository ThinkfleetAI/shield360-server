// SHIELD: the Node-only half of src/instrumentation.ts. Next.js compiles
// instrumentation.ts for the edge runtime too, and only code inside its
// `process.env.NEXT_RUNTIME === "nodejs"` branch is dropped from that bundle.
// Functions declared beside register() are not, so their imports (the
// ClickHouse client needs zlib, crypto, http) broke the edge build. This
// module is imported only from inside that branch.

/**
 * Every tenant's ClickHouse schema, brought up to date once per deploy.
 * Only pods that run jobs do this, and a lease makes it one of them: web pods
 * start serving without waiting on migrations across every tenant, and reads
 * already treat a missing table as "nothing yet".
 */
export async function migrateTenants() {
	try {
		const { currentRole, runsJobs } = await import("@/lib/scheduler/worker");
		if (runsJobs(currentRole())) {
			const { migrateAllTenants } = await import(
				"@/lib/platform/clickhouse/helpers"
			);
			// SHIELD: database config passwords stored before encryption at
			// rest, encrypted. Idempotent; never blocks the migrations, since a
			// plaintext row still reads (lib/tenancy/db-config-password-backfill.ts).
			try {
				const { encryptLegacyDatabaseConfigPasswords } = await import("@/lib/tenancy/db-config-password-backfill");
				await encryptLegacyDatabaseConfigPasswords();
			} catch (error) {
				console.error("❌ Database config password encryption failed:", error instanceof Error ? error.message : "unknown error");
			}
			// SHIELD: system role rows brought in line with the catalog (grants already come from it).
			try {
				const { syncSystemRoleRows } = await import("@/lib/rbac/permissions");
				const roles = await syncSystemRoleRows();
				console.log(roles.updated.length ? `✅ System roles: ${roles.updated.join(", ")} brought in line with the catalog` : "✅ System roles match the catalog");
			} catch (error) {
				console.error("❌ System role sync failed:", error instanceof Error ? error.message : "unknown error");
			}
			// SHIELD: configs that break one-database-one-project, reported, not changed.
			try {
				const { reportDatabaseTargetViolations } = await import("@/lib/tenancy/database-target-audit");
				const found = await reportDatabaseTargetViolations();
				if (!found) console.log("✅ Tenancy: every project has its own database");
			} catch (error) {
				console.error("❌ Tenancy audit failed:", error);
			}
			// SHIELD: a one-off move off old ClickHouse servers, only when
			// SHIELD360_CLICKHOUSE_MOVE_SOURCES names them (the move Job,
			// deploy/k8s/shared/clickhouse-move-job.yaml). Configs are repointed
			// first; the migrations below then reconcile logins on the new
			// server; the rows are copied after.
			const { moveSources, moveConfigsToPlatformServer, copyMovedDatabases } = await import("@/lib/tenancy/server-move");
			const move = moveSources().length ? await moveConfigsToPlatformServer() : null;
			if (move) {
				console.log(
					`🚚 ClickHouse move: ${move.summary.moved.length} configs repointed, ${move.summary.failed.length} failed, ${move.summary.notMovable.length} not movable`
				);
			}
			console.log("📦 Running ClickHouse migrations for every tenant...");
			const summary = await migrateAllTenants();
			if (move) {
				const done = await copyMovedDatabases(move.summary, move.pending);
				for (const item of done.copied) {
					const rows = item.tables.reduce((n, t) => n + ("rows" in t ? t.rows : 0), 0);
					console.log(`🚚 ClickHouse move: ${item.database} copied, ${rows} rows`);
				}
				for (const failure of done.failed) console.error(`❌ ClickHouse move: ${failure.databaseConfigId}: ${failure.error}`);
				if (done.failed.length && process.env.SHIELD360_MIGRATE_ONLY === "true") process.exit(1);
			}
			if (!summary.ran) {
				console.log(`⏭  ClickHouse migrations already running on ${summary.heldBy}`);
			} else {
				console.log(
					`✅ ClickHouse migrations: ${summary.migrated} tenants up to date, ${summary.failed.length} failed`
				);
			}
			// SHIELD: the migrate role runs this and nothing else. Its exit
			// status tells the deploy whether to roll the other pods.
			if (process.env.SHIELD360_MIGRATE_ONLY === "true") {
				const { exitCodeForMigrateOnly } = await import("@/lib/platform/clickhouse/migrate-only");
				process.exit(exitCodeForMigrateOnly(summary));
			}
		}
	} catch (error) {
		console.error("❌ Error running ClickHouse migrations on startup:", error);
		if (process.env.SHIELD360_MIGRATE_ONLY === "true") {
			process.exit(1);
		}
		// Don't throw - allow server to start even if migrations fail
		// This prevents the server from crashing if ClickHouse is temporarily unavailable
	}
}

/** Migrations (unless a migrate Job owns them), job registration, the scheduler. */
export async function initialise() {
	{
		// SHIELD: SHIELD360_RUN_MIGRATIONS=false where the deploy runs them in
		// a Job first (deploy/k8s), so app pods neither repeat the work nor
		// contend with that Job for the migration lease.
		const { runsStartupMigrations } = await import("@/lib/startup/defer");
		if (runsStartupMigrations()) {
			await migrateTenants();
		} else {
			console.log("⏭  ClickHouse migrations are run by the deploy's migrate step");
		}

		const apiURL =
			process.env.API_URL || `http://localhost:${process.env.PORT || 3000}`;

		try {
			// Restore cron jobs for auto-evaluations (survives new image deployments)
			const { restoreEvaluationCronJobs } = await import(
				"@/lib/platform/evaluation/config"
			);
			console.log("🔄 Restoring evaluation cron jobs...");
			await restoreEvaluationCronJobs(apiURL);
			console.log("✅ Evaluation cron jobs restored");
		} catch (error) {
			console.error("❌ Error restoring evaluation cron jobs:", error);
			// Don't throw - allow server to start even if cron restore fails
		}

		try {
			// SHIELD: in-flight evaluation — spans whose content is not stored are
			// judged as they arrive at this pod's ingest, then the content is let go.
			const { registerInFlightEvaluations } = await import("@/lib/platform/evaluation/in-flight");
			if (registerInFlightEvaluations()) console.log("✅ In-flight evaluations registered");
		} catch (error) {
			console.error("❌ Error registering in-flight evaluations:", error);
		}

		try {
			// Restore cron jobs for auto-pricing
			const { restorePricingCronJobs } = await import(
				"@/lib/platform/pricing/config"
			);
			console.log("🔄 Restoring pricing cron jobs...");
			await restorePricingCronJobs(apiURL);
			console.log("✅ Pricing cron jobs restored");
		} catch (error) {
			console.error("❌ Error restoring pricing cron jobs:", error);
			// Don't throw - allow server to start even if cron restore fails
		}

		try {
			// The hourly check that Rex's model still answers.
			const { restoreChatHealthCron } = await import("@/lib/platform/chat/health-cron");
			await restoreChatHealthCron(apiURL);
		} catch (error) {
			console.error("❌ Error installing chat health cron:", error);
		}

		try {
			// SHIELD: say whether this image can force-install the browser
			// extension (a signed .crx), before an MDM rollout finds out.
			const { extensionSigningLogLine } = await import("@/lib/platform/extension/dist");
			const line = extensionSigningLogLine();
			if (line.level === "warn") console.warn(`⚠️  ${line.message}`);
			else console.log(`✅ ${line.message}`);
		} catch (error) {
			console.error("❌ Error checking the browser extension build:", error);
		}

		try {
			// SHIELD: the daily refresh of default model prices for every tenant
			// that opted in. Overridden prices are never touched.
			const { restoreCatalogRefreshCron } = await import("@/lib/platform/providers/refresh-cron");
			await restoreCatalogRefreshCron(apiURL);
		} catch (error) {
			console.error("❌ Error installing catalog refresh cron:", error);
		}

		try {
			// SHIELD: virtual patching — the scheduled pull of the signed CVE
			// protection feed, only when SHIELD360_PATCH_FEED_URL and its public key are set.
			const { restorePatchFeedCron } = await import("@/lib/security/patch-feed/pull-cron");
			await restorePatchFeedCron(apiURL);
		} catch (error) {
			console.error("❌ Error installing patch feed refresh cron:", error);
		}

		try {
			// SHIELD: virtual patching — retire Known CVEs protections once their exposure is resolved.
			const { restoreVirtualPatchRetireCron } = await import("@/lib/security/patch-feed/retire-cron");
			await restoreVirtualPatchRetireCron(apiURL);
		} catch (error) {
			console.error("❌ Error installing virtual patch retire cron:", error);
		}

		try {
			// SHIELD: virtual patching — the daily public advisory import for Known CVEs, only when SHIELD360_KNOWN_CVE_IMPORT is on.
			const { restoreKnownCveImportCron } = await import("@/lib/security/patch-feed/import-cron");
			await restoreKnownCveImportCron(apiURL);
		} catch (error) {
			console.error("❌ Error installing Known CVEs import cron:", error);
		}

		try {
			// Install the agents materializer cron (writes shield360_agents_summary +
			// shield360_agent_versions in the background so UI reads stay fast).
			const { restoreAgentsMaterializeCron } = await import(
				"@/lib/platform/agents/config"
			);
			console.log("🔄 Installing agents materialize cron...");
			await restoreAgentsMaterializeCron(apiURL);
			console.log("✅ Agents materialize cron installed");
		} catch (error) {
			console.error("❌ Error installing agents materialize cron:", error);
		}

		try {
			// Install the daily anonymous telemetry-snapshot cron (aggregate
			// inventory + world-total ingestion counts). Honors TELEMETRY_ENABLED.
			const { restoreTelemetrySnapshotCron } = await import(
				"@/lib/platform/telemetry-snapshot/config"
			);
			console.log("🔄 Installing telemetry snapshot cron...");
			await restoreTelemetrySnapshotCron(apiURL);
			console.log("✅ Telemetry snapshot cron installed");
		} catch (error) {
			console.error("❌ Error installing telemetry snapshot cron:", error);
		}

		try {
			// Scheduled connectors (identity & security, AI spend, network, exports),
			// each synced on its own interval.
			const { restoreConnectorSyncCron } = await import("@/lib/platform/connectors/pull/config");
			await restoreConnectorSyncCron(apiURL);
			console.log("✅ Connector sync cron installed");
		} catch (error) {
			console.error("❌ Error installing connector sync cron:", error);
		}

		try {
			// AI code rework: walks connected repositories for changes to
			// agent-written lines, each repository at most every six hours.
			const { restoreAiCodeWalkCron } = await import("@/lib/platform/ai-code/cron");
			await restoreAiCodeWalkCron(apiURL);
			console.log("✅ AI code walk cron installed");
		} catch (error) {
			console.error("❌ Error installing AI code walk cron:", error);
		}

		try {
			// SHIELD: agent tests — scheduled suites and the run queue.
			const { restoreAgentTestsCron } = await import("@/lib/agent-tests/cron");
			await restoreAgentTestsCron(apiURL);
			console.log("✅ Agent tests cron installed");
		} catch (error) {
			console.error("❌ Error installing agent tests cron:", error);
		}

		try {
			// Legal holds: what each active hold covers, copied hourly.
			const { restoreLegalHoldCron } = await import("@/lib/platform/compliance/legal-holds-cron");
			await restoreLegalHoldCron(apiURL);
			console.log("✅ Legal hold cron installed");
		} catch (error) {
			console.error("❌ Error installing legal hold cron:", error);
		}

		try {
			// SHIELD: SIEM and security-tool export, every minute.
			const { restoreSiemExportCron } = await import("@/lib/platform/siem/cron");
			await restoreSiemExportCron(apiURL);
			console.log("✅ SIEM export cron installed");
		} catch (error) {
			console.error("❌ Error installing SIEM export cron:", error);
		}

		try {
			// SHIELD: long-range telemetry — the span rollup backfill and background queries.
			const { restoreTelemetryLongRangeCron } = await import("@/lib/platform/telemetry/trace-rollups/cron");
			await restoreTelemetryLongRangeCron(apiURL);
			console.log("✅ Telemetry rollup and background query crons installed");
		} catch (error) {
			console.error("❌ Error installing telemetry rollup crons:", error);
		}

		try {
			// SHIELD: organisation offboarding — build queued data exports and
			// expire old ones; delete closed organisations once they are due.
			const { restoreOffboardingCron } = await import("@/lib/offboarding/cron");
			await restoreOffboardingCron(apiURL);
			console.log("✅ Offboarding crons installed");
		} catch (error) {
			console.error("❌ Error installing offboarding crons:", error);
		}

		try {
			// SHIELD: plans (hosted SaaS) — warn and close idle free organisations.
			const { restorePlansCron } = await import("@/lib/base316/plans-cron");
			if (await restorePlansCron(apiURL)) console.log("✅ Plans maintenance cron installed");
		} catch (error) {
			console.error("❌ Error installing plans maintenance cron:", error);
		}

		try {
			// SHIELD: hosted fair use — hourly telemetry count against plan allowances.
			const { restoreFairUseCron } = await import("@/lib/base316/fair-use-cron");
			if (await restoreFairUseCron(apiURL)) console.log("✅ Fair-use meter cron installed");
		} catch (error) {
			console.error("❌ Error installing fair-use meter cron:", error);
		}

		try {
			// SHIELD: AI inventory — register new AI assets and raise an alert for each.
			const { restoreInventoryScanCron } = await import("@/lib/platform/governance/inventory/cron");
			await restoreInventoryScanCron(apiURL);
			console.log("✅ AI inventory scan cron installed");
		} catch (error) {
			console.error("❌ Error installing AI inventory scan cron:", error);
		}

		try {
			// SHIELD: AI risk register — fill it from observed findings and raise score alerts.
			const { restoreRiskScanCron } = await import("@/lib/platform/governance/risk/cron");
			await restoreRiskScanCron(apiURL);
			console.log("✅ AI risk scan cron installed");
		} catch (error) {
			console.error("❌ Error installing AI risk scan cron:", error);
		}

		try {
			// SHIELD: code security — the daily match of runtime packages against OSV.
			const { restoreCodeSecurityCron } = await import("@/lib/security/code/cron");
			await restoreCodeSecurityCron(apiURL);
			console.log("✅ Code security match cron installed");
		} catch (error) {
			console.error("❌ Error installing code security match cron:", error);
		}

		try {
			// SHIELD: RASP learning mode — suggestions for the decision queue from what apps reported.
			const { restoreRaspLearningCron } = await import("@/lib/security/rasp/learning-cron");
			await restoreRaspLearningCron(apiURL);
			console.log("✅ RASP learning cron installed");
		} catch (error) {
			console.error("❌ Error installing RASP learning cron:", error);
		}

		try {
			// SHIELD: durable ingest — writes telemetry batches ClickHouse did not take in time.
			const { restoreIngestSpoolCron } = await import("@/lib/platform/otlp/spool-cron");
			await restoreIngestSpoolCron(apiURL);
			console.log("✅ Ingest spool drainer cron installed");
		} catch (error) {
			console.error("❌ Error installing the ingest spool drainer cron:", error);
		}

		try {
			// SHIELD: behavior profiles — apps' learned profiles once their window or relearn ends.
			const { restoreRaspBehaviorCron } = await import("@/lib/security/rasp/behavior-cron");
			await restoreRaspBehaviorCron(apiURL);
			console.log("✅ RASP behavior learning cron installed");
		} catch (error) {
			console.error("❌ Error installing RASP behavior learning cron:", error);
		}

		try {
			// SHIELD: control status history — each environment's controls for the day that ended.
			const { restoreControlHistoryCron } = await import("@/lib/platform/governance/controls/history-cron");
			await restoreControlHistoryCron(apiURL);
			console.log("✅ Control history cron installed");
		} catch (error) {
			console.error("❌ Error installing control history cron:", error);
		}

		try {
			// SHIELD: the public demo — a few minutes of fresh activity at a time, between nightly resets.
			const { restoreDemoTrickleCron } = await import("@/lib/demo/trickle-cron");
			if (await restoreDemoTrickleCron(apiURL)) console.log("✅ Demo trickle cron installed");
		} catch (error) {
			console.error("❌ Error installing demo trickle cron:", error);
		}

		try {
			// SHIELD: the AI analyst — run queued alert investigations.
			const { restoreAnalystCron } = await import("@/lib/platform/analyst/cron");
			await restoreAnalystCron(apiURL);
			console.log("✅ AI analyst cron installed");
		} catch (error) {
			console.error("❌ Error installing AI analyst cron:", error);
		}

		try {
			// SHIELD: detection rules — evaluate the rules that are due and raise their alerts.
			const { restoreDetectionScanCron } = await import("@/lib/platform/detections/cron");
			await restoreDetectionScanCron(apiURL);
			console.log("✅ Detection scan cron installed");
		} catch (error) {
			console.error("❌ Error installing detection scan cron:", error);
		}

		try {
			// SHIELD: "Secured by Shield360" badge — evaluate every enabled badge and revoke failing ones.
			const { restoreAppBadgeCron } = await import("@/lib/security/badges/cron");
			await restoreAppBadgeCron(apiURL);
			console.log("✅ Badge evaluation cron installed");
		} catch (error) {
			console.error("❌ Error installing badge evaluation cron:", error);
		}

		try {
			// SHIELD: the AI analyst's own checks — the plausibility auditor and cost waste finder, daily.
			const { restoreAnalystChecksCron } = await import("@/lib/platform/analyst/checks/schedule");
			await restoreAnalystChecksCron(apiURL);
			console.log("✅ AI analyst checks cron installed");
		} catch (error) {
			console.error("❌ Error installing AI analyst checks cron:", error);
		}

		try {
			// SHIELD: AI Defense — the missed-threat detectors (credential stuffing, enumeration, exfiltration, new surface, drift), hourly per environment.
			const { restoreMissedThreatsCron } = await import("@/lib/security/missed-threats/cron");
			await restoreMissedThreatsCron(apiURL);
			console.log("✅ Missed-threats cron installed");
		} catch (error) {
			console.error("❌ Error installing missed-threats cron:", error);
		}

		try {
			// SHIELD: AI Defense — the log pattern miner: new and bursting log templates, every few minutes.
			const { restoreLogPatternsCron } = await import("@/lib/platform/analyst/log-patterns/cron");
			await restoreLogPatternsCron(apiURL);
			console.log("✅ Log patterns cron installed");
		} catch (error) {
			console.error("❌ Error installing log patterns cron:", error);
		}

		try {
			// SHIELD: sequence policies — scan recent traces and gateway calls.
			const { restoreSequenceScanCron } = await import("@/lib/platform/sequence-policies/cron");
			await restoreSequenceScanCron(apiURL);
			console.log("✅ Sequence policy scan cron installed");
		} catch (error) {
			console.error("❌ Error installing sequence policy scan cron:", error);
		}

		try {
			// SHIELD: activity provenance integrity — sign checkpoints over the hash chain.
			const { restoreProvenanceCheckpointCron } = await import("@/lib/platform/provenance/cron");
			await restoreProvenanceCheckpointCron(apiURL);
			console.log("✅ Provenance checkpoint cron installed");
		} catch (error) {
			console.error("❌ Error installing provenance checkpoint cron:", error);
		}

		try {
			// SHIELD: sensitive-data inspection — scan recent content on a schedule.
			const { restoreInspectionScanCron } = await import("@/lib/platform/connectors/inspection/cron");
			await restoreInspectionScanCron(apiURL);
			console.log("✅ Inspection scan cron installed");
		} catch (error) {
			console.error("❌ Error installing inspection scan cron:", error);
		}

		try {
			// SHIELD: alerts — evaluate rules, send notifications, prune history.
			const { restoreAlertsCron } = await import("@/lib/alerts/cron");
			await restoreAlertsCron(apiURL);
			console.log("✅ Alerts crons installed");
		} catch (error) {
			console.error("❌ Error installing alerts crons:", error);
		}

		try {
			// SHIELD: budgets — measure spend, forecast period end, raise budget alerts.
			const { restoreBudgetsCron } = await import("@/lib/budgets/cron");
			await restoreBudgetsCron(apiURL);
			console.log("✅ Budgets cron installed");
		} catch (error) {
			console.error("❌ Error installing budgets cron:", error);
		}

		try {
			// SHIELD: behavior engine — learn each app's normal behavior, flag anomalies, predict breaches.
			const { restoreBehaviorCron } = await import("@/lib/behavior/cron");
			await restoreBehaviorCron(apiURL);
			console.log("✅ Behavior engine cron installed");
		} catch (error) {
			console.error("❌ Error installing behavior engine cron:", error);
		}

		try {
			// SHIELD: log-based metrics — compute each metric's latest buckets every minute.
			const { restoreLogMetricsCron } = await import("@/lib/platform/logs/metrics/cron");
			await restoreLogMetricsCron(apiURL);
			console.log("✅ Log metrics cron installed");
		} catch (error) {
			console.error("❌ Error installing log metrics cron:", error);
		}

		try {
			// SHIELD: data retention — run the purges a shortened retention period queued.
			const { restoreRetentionPurgeCron } = await import("@/lib/platform/retention/purge-cron");
			await restoreRetentionPurgeCron(apiURL);
			console.log("✅ Retention purge cron installed");
		} catch (error) {
			console.error("❌ Error installing retention purge cron:", error);
		}

		try {
			// SHIELD: feature flags — apply scheduled rollout steps.
			const { restoreFlagsCron } = await import("@/lib/platform/flags/cron");
			await restoreFlagsCron(apiURL);
			console.log("✅ Feature flags cron installed");
		} catch (error) {
			console.error("❌ Error installing feature flags cron:", error);
		}

		try {
			// SHIELD: the AI spend & risk report — the monthly email to chosen members.
			const { restoreAiSpendRiskReportCron } = await import("@/lib/reports/ai-spend-risk/cron");
			await restoreAiSpendRiskReportCron(apiURL);
			console.log("✅ AI spend & risk report cron installed");
		} catch (error) {
			console.error("❌ Error installing AI spend & risk report cron:", error);
		}

		try {
			// SHIELD: usage metering — monitored people and production AI apps per month.
			const { restoreUsageCron } = await import("@/lib/usage/cron");
			await restoreUsageCron(apiURL);
			console.log("✅ Usage metering cron installed");
		} catch (error) {
			console.error("❌ Error installing usage metering cron:", error);
		}

		try {
			// SHIELD: marketplace metering — Edge marketplace usage to Base316, hourly.
			const { restoreEdgeMeteringCron } = await import("@/lib/platform/edge/metering-cron");
			if (await restoreEdgeMeteringCron(apiURL)) console.log("✅ Edge metering cron installed");
		} catch (error) {
			console.error("❌ Error installing the Edge metering cron:", error);
		}

		try {
			// SHIELD: email connectors — Microsoft 365 and Google Workspace subscriptions, fallback reads and the queue.
			const { restoreEmailConnectorsCron } = await import("@/lib/security/email-safety/connectors/cron");
			if (await restoreEmailConnectorsCron(apiURL)) console.log("✅ Email connectors cron installed");
		} catch (error) {
			console.error("❌ Error installing the email connectors cron:", error);
		}

		try {
			// SHIELD: usage reporting — a licensed self-hosted install's daily report to Shield360.
			const { restoreUsageReportCron } = await import("@/lib/usage/reporting-cron");
			await restoreUsageReportCron(apiURL);
			console.log("✅ Usage reporting cron installed");
		} catch (error) {
			console.error("❌ Error installing usage reporting cron:", error);
		}

		// Registering the jobs above is idempotent, so every pod doing it is
		// harmless. Running them is not: only pods whose role includes jobs start
		// the scheduler, and it runs each job on exactly one of them.
		try {
			const { currentRole, runsJobs, startWorker } = await import(
				"@/lib/scheduler/worker"
			);
			const role = currentRole();
			if (runsJobs(role)) {
				startWorker();
				// SHIELD: fast alert rules — span-health rules every 15 seconds, in
				// process; each rule is claimed, so several workers are safe.
				try {
					const { startFastRuleEvaluation } = await import("@/lib/alerts/rules/fast");
					startFastRuleEvaluation();
				} catch (error) {
					console.error("❌ Error starting fast alert rules:", error);
				}
				// SHIELD: response rules — alarms that act on Edge traffic, every 30 seconds.
				try {
					const { startResponseRules } = await import("@/lib/platform/response-rules/cron");
					startResponseRules();
				} catch (error) {
					console.error("❌ Error starting response rules:", error);
				}
				// SHIELD: managed tiers — lapse undecided action requests and undo timed actions, every minute.
				try {
					const { startManagedActionSweep } = await import("@/lib/managed/cron");
					startManagedActionSweep();
				} catch (error) {
					console.error("❌ Error starting the managed action sweep:", error);
				}
				// SHIELD: managed relay — enabled relays send their redacted batch to the operator console, every 5 minutes.
				try {
					const { startManagedRelay } = await import("@/lib/managed/relay/cron");
					startManagedRelay();
				} catch (error) {
					console.error("❌ Error starting the managed relay:", error);
				}
				// SHIELD: external firewalls — expire blocks and retry failed entries, every minute.
				try {
					const { startExternalFirewallSweep } = await import("@/lib/platform/external-firewalls/cron");
					startExternalFirewallSweep();
					// The network layer's port rules reach attached AWS security groups.
					const { installNetworkFirewallResolver } = await import("@/lib/platform/external-firewalls/network-resolver");
					installNetworkFirewallResolver();
					// Block everywhere reaches the attached external firewalls.
					const { registerExternalFirewallEnforcer } = await import("@/lib/platform/blocking/layers");
					const { enforceOnExternalFirewalls, releaseFromExternalFirewalls } = await import("@/lib/platform/external-firewalls/service");
					registerExternalFirewallEnforcer({ enforce: (input) => enforceOnExternalFirewalls(input), release: (organisationId, source) => releaseFromExternalFirewalls(organisationId, source) });
				} catch (error) {
					console.error("❌ Error starting the external firewall sweep:", error);
				}
				// SHIELD: Defend — its block-everywhere layer.
				try {
					await import("@/lib/security/defend/register");
				} catch (error) {
					console.error("❌ Error registering Defend:", error);
				}
				// SHIELD: AI Defense — the backstop of the event-driven rogue score and attack chains, every 30 seconds.
				try {
					await import("@/lib/platform/rogue/register");
					const { startAiDefense } = await import("@/lib/platform/rogue/cron");
					startAiDefense();
				} catch (error) {
					console.error("❌ Error starting AI Defense:", error);
				}
				// SHIELD: security automation — playbook runs, threat-intel feeds and matching, risk scores, every minute.
				try {
					const { startSecurityAutomation } = await import("@/lib/security/automation/cron");
					startSecurityAutomation();
				} catch (error) {
					console.error("❌ Error starting security automation:", error);
				}
				// SHIELD: error tracking — new exceptions and error logs grouped into issues every minute.
				try {
					const { startIssueScanner } = await import("@/lib/issues/scan");
					startIssueScanner();
				} catch (error) {
					console.error("❌ Error starting the issue scanner:", error);
				}
				// SHIELD: uptime monitoring — HTTP(S) checks every 30 seconds; each monitor is claimed.
				try {
					const { startUptimeWorker } = await import("@/lib/uptime/worker");
					startUptimeWorker();
				} catch (error) {
					console.error("❌ Error starting uptime checks:", error);
				}
			} else {
				console.log(`⏭  Role "${role}": scheduled jobs run on the worker, not here`);
			}
		} catch (error) {
			console.error("❌ Error starting the scheduler:", error);
		}

		console.log("✨ Start-up jobs installed");
	}
}
