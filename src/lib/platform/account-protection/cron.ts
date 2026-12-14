import prisma from "@/lib/prisma";
import { withLease } from "@/lib/scheduler/lease";
import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { computeBaselines } from "./baselines";
import { detectAnomalies, type DetectedAnomaly } from "./anomaly-detect";
import { notifyAccountThreat } from "./notify";
import { SIGN_IN_EVENTS_TABLE } from "./table-details";
import { DEFAULT_CONFIG, type AccountProtectionConfig } from "./types";

// Hourly evaluation: for each tenant with account protection enabled,
// recompute baselines and run anomaly detection on new sign-in events.

const chTime = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");

async function query<T>(sql: string, tenantId: string): Promise<T[]> {
	const { data, err } = await dataCollector({ query: sql }, "query", tenantId);
	if (err) return [];
	return (Array.isArray(data) ? data : []) as T[];
}

type NotificationTargets = {
	webhookUrl?: string;
	emailAddress?: string;
	teamsWebhookUrl?: string;
	slackWebhookUrl?: string;
	pagerdutyRoutingKey?: string;
};

type TenantConfig = {
	config: AccountProtectionConfig;
	targets: NotificationTargets;
};

async function getConfig(databaseConfigId: string): Promise<TenantConfig> {
	const row = await prisma.accountProtectionConfig.findUnique({
		where: { databaseConfigId },
	});
	if (!row) return { config: DEFAULT_CONFIG, targets: {} };
	return {
		config: {
			learningDays: row.learningDays,
			serviceAccountLearningDays: row.serviceAccountLearningDays,
			impossibleTravelSpeedKph: row.impossibleTravelSpeedKph,
			bruteForceThreshold: row.bruteForceThreshold,
			bruteForceWindowMinutes: row.bruteForceWindowMinutes,
			serviceAccounts: safeJsonArray(row.serviceAccounts),
			enabled: row.enabled,
		},
		targets: {
			webhookUrl: row.webhookUrl || undefined,
			emailAddress: row.emailAddress || undefined,
			teamsWebhookUrl: row.teamsWebhookUrl || undefined,
			slackWebhookUrl: row.slackWebhookUrl || undefined,
			pagerdutyRoutingKey: row.pagerdutyRoutingKey || undefined,
		},
	};
}

function safeJsonArray(value: string): string[] {
	try {
		const parsed = JSON.parse(value);
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

async function evaluateTenant(tenantId: string): Promise<{ learned: number; anomalies: number }> {
	const { config, targets } = await getConfig(tenantId);
	if (!config.enabled) return { learned: 0, anomalies: 0 };

	const serviceAccountUpns = new Set(config.serviceAccounts.map((s) => s.toLowerCase()));

	const { learned } = await computeBaselines(
		tenantId,
		config.learningDays,
		config.serviceAccountLearningDays,
		serviceAccountUpns,
	);

	const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
	const { anomalies, detected } = await detectAnomalies(tenantId, config, oneHourAgo);

	const hasTargets = targets.webhookUrl || targets.teamsWebhookUrl || targets.slackWebhookUrl || targets.pagerdutyRoutingKey;
	if (hasTargets && detected.length > 0) {
		for (const d of detected) {
			await notifyAccountThreat(targets, d);
		}
	}

	return { learned, anomalies };
}

/**
 * Run the hourly account protection evaluation across all tenants that have
 * sign-in events. Uses a distributed lease so only one pod runs this.
 */
export async function runAccountProtectionEvaluation(): Promise<{
	tenants: number;
	learned: number;
	anomalies: number;
}> {
	const outcome = await withLease("account-protection-eval", 15 * 60_000, async () => {
		const configs = await prisma.databaseConfig.findMany({
			select: { id: true },
		});

		let totalLearned = 0;
		let totalAnomalies = 0;
		let tenantsProcessed = 0;

		for (const { id: tenantId } of configs) {
			const hasEvents = await query<{ c: number }>(
				`SELECT count() AS c FROM ${SIGN_IN_EVENTS_TABLE} WHERE ${tenantPredicate(tenantId)} LIMIT 1`,
				tenantId,
			);
			if (!hasEvents.length || hasEvents[0].c === 0) continue;

			const { learned, anomalies } = await evaluateTenant(tenantId);
			totalLearned += learned;
			totalAnomalies += anomalies;
			tenantsProcessed++;
		}

		return { tenants: tenantsProcessed, learned: totalLearned, anomalies: totalAnomalies };
	});

	if (!outcome.ran) return { tenants: 0, learned: 0, anomalies: 0 };
	return outcome.result;
}
