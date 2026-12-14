import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { getInventory } from "@/lib/platform/governance/inventory";
import { assetHref } from "@/lib/platform/governance/inventory/links";
import type { InventoryReport } from "@/lib/platform/governance/inventory/types";
import { consoleLog } from "@/utils/log";
import { readAccountSignals, type AccountSignal } from "@/lib/platform/ai-accounts/signals";
import { risksByAsset, scoreAssets } from "./index";
import { lapsedAcceptances, planAutoRisks } from "./plan";
import { deriveRisks, type RiskCandidate, type ViolationSignal } from "./rules";
import { DEFAULT_SCORE_THRESHOLD, thresholdCrossings } from "./score";
import { RISK_WINDOW_DAYS, readViolationSignals } from "./signals";
import { riskScore, type RiskStatus } from "./types";

// The risk scan: on a schedule beside the inventory scan, for every database
// config that belongs to a project, it
//
// 1. reopens accepted risks whose acceptance has run out, and raises one
//    `risk.acceptance_expired` alert for each. The reopening is a conditional
//    update (still accepted), so of two runs at once only one reopens a risk
//    and only that one raises its alert;
// 2. runs the rules (rules.ts) over the AI inventory and the last 30 days of
//    violations, and creates, refreshes or reopens the risks they find as
//    plan.ts decides — at most MAX_CANDIDATES_PER_RUN, worst first;
// 3. scores every inventory asset and raises `risk.threshold` for each that
//    rose to the threshold since the previous run. Which assets were above it
//    is stored, so each crossing is raised once; the first run records them
//    without an alert, as the inventory scan's first run does.

export const MAX_ALERTS_PER_RUN = 25;
/** Lapsed acceptances one run reopens per database config; the rest wait for the next. */
export const MAX_LAPSES_PER_RUN = 100;

export type RiskScanTenant = { databaseConfigId: string; projectId: string; organisationId: string };

export type RiskScanResult = {
	databaseConfigId: string;
	baseline: boolean;
	created: number;
	refreshed: number;
	reopened: number;
	acceptancesLapsed: number;
	crossed: number;
	alerts: number;
	unavailable?: string[];
	error?: string;
};

export type RiskScanDeps = {
	inventory: (tenantId: string, now: Date) => Promise<InventoryReport>;
	violations: (tenantId: string, now: Date) => Promise<{ signals: ViolationSignal[]; unavailable: string[] }>;
	emit: typeof emitAlertEvent;
	/** SHIELD: AI account identity — personal and other-organisation accounts per tool. */
	accounts?: (tenantId: string) => Promise<AccountSignal[]>;
};

const liveDeps: RiskScanDeps = { inventory: getInventory, violations: readViolationSignals, emit: emitAlertEvent, accounts: readAccountSignals };

export function riskHref(id: string) {
	return `/compliance/risk-register?risk=${encodeURIComponent(id)}`;
}

const evidenceData = (c: RiskCandidate) => ({
	evidence: c.evidence as object,
	evidenceLastAt: c.evidenceLastAt,
	likelihood: c.likelihood,
});

export async function scanTenantRisks(tenant: RiskScanTenant, now = new Date(), deps: RiskScanDeps = liveDeps): Promise<RiskScanResult> {
	const m = getMessage();
	const { databaseConfigId } = tenant;
	const base = { organisationId: tenant.organisationId, projectId: tenant.projectId, databaseConfigId };
	const settings = await prisma.aiRiskSettings.findUnique({ where: { databaseConfigId } });
	const [report, violations] = await Promise.all([deps.inventory(databaseConfigId, now), deps.violations(databaseConfigId, now)]);
	let alerts = 0;

	// 1. Acceptances that ran out.
	const accepted = await prisma.aiRisk.findMany({
		where: { databaseConfigId, status: "accepted", OR: [{ acceptanceExpiresAt: null }, { acceptanceExpiresAt: { lte: now } }] },
		select: { id: true, category: true, likelihood: true, impact: true, status: true, acceptanceExpiresAt: true },
		take: MAX_LAPSES_PER_RUN,
	});
	const lapsed: typeof accepted = [];
	for (const risk of lapsedAcceptances(accepted.map((r) => ({ ...r, status: r.status as RiskStatus })), now)) {
		const { count } = await prisma.aiRisk.updateMany({ where: { id: risk.id, databaseConfigId, status: "accepted" }, data: { status: "open" } });
		if (count === 1) lapsed.push(risk);
	}
	for (const risk of lapsed.slice(0, MAX_ALERTS_PER_RUN)) {
		// The category and score, not the title: a risk entered by hand may name a person, and alerts go to chat and email.
		await deps.emit({
			...base,
			kind: "risk.acceptance_expired",
			severity: "warning",
			title: m.RISK_ALERT_ACCEPTANCE_TITLE(m.RISK_CATEGORY_LABELS[risk.category] || risk.category),
			body: m.RISK_ALERT_ACCEPTANCE_BODY(riskScore(risk.likelihood, risk.impact)),
			link: riskHref(risk.id),
			dedupeKey: `risk:acceptance:${risk.id}:${risk.acceptanceExpiresAt?.toISOString() ?? "none"}`,
			attributes: { category: risk.category, score: riskScore(risk.likelihood, risk.impact) },
		});
		alerts += 1;
	}

	// 2. Risks from what was observed.
	const accounts = deps.accounts ? await deps.accounts(databaseConfigId).catch(() => []) : [];
	const candidates = deriveRisks({ assets: report.assets, violations: violations.signals, now, lookbackDays: report.lookbackDays, windowDays: RISK_WINDOW_DAYS, accounts });
	const existing = candidates.length
		? await prisma.aiRisk.findMany({
				where: { databaseConfigId, autoKey: { in: candidates.map((c) => c.autoKey) } },
				select: { id: true, autoKey: true, status: true, closedAt: true, acceptanceExpiresAt: true, assetKeys: true },
			})
		: [];
	const plan = planAutoRisks(existing.map((r) => ({ ...r, status: r.status as RiskStatus })), candidates);
	const keysOf = new Map(existing.map((r) => [r.id, r.assetKeys]));
	// People may link more assets to a risk; the scan adds to them, never removes.
	const mergedKeys = (id: string, c: RiskCandidate) => Array.from(new Set([...(keysOf.get(id) ?? []), ...c.assetKeys])).slice(0, 50);

	let created = 0;
	if (plan.create.length) {
		created = (
			await prisma.aiRisk.createMany({
				data: plan.create.map((c) => ({
					databaseConfigId,
					title: c.title,
					description: c.description,
					category: c.category,
					impact: c.impact,
					status: "open",
					assetKeys: c.assetKeys,
					source: c.source,
					autoKey: c.autoKey,
					...evidenceData(c),
				})),
				// Another run created it first.
				skipDuplicates: true,
			})
		).count;
	}
	for (const { id, candidate } of plan.refresh) {
		await prisma.aiRisk.updateMany({ where: { id, databaseConfigId, status: { in: ["open", "treating"] } }, data: { ...evidenceData(candidate), assetKeys: mergedKeys(id, candidate) } });
	}
	let reopened = 0;
	for (const { id, candidate } of plan.reopen) {
		const { count } = await prisma.aiRisk.updateMany({
			where: { id, databaseConfigId, status: "closed" },
			data: { ...evidenceData(candidate), assetKeys: mergedKeys(id, candidate), status: "open", closedAt: null },
		});
		reopened += count;
	}

	// 3. Scores, and the assets that rose to the threshold.
	const threshold = settings?.scoreThreshold ?? DEFAULT_SCORE_THRESHOLD;
	const live = await prisma.aiRisk.findMany({
		where: { databaseConfigId, status: { in: ["open", "treating"] } },
		select: { assetKeys: true, likelihood: true, impact: true, status: true },
		take: 5000,
	});
	const scores = scoreAssets(report.assets, risksByAsset(live.map((r) => ({ ...r, status: r.status as RiskStatus }))), violations.signals, threshold);
	const { above, crossed } = thresholdCrossings(new Map(Array.from(scores.entries()).map(([key, s]) => [key, s.score])), settings?.assetsAboveThreshold ?? [], threshold);
	const baseline = !settings?.lastScanAt;
	if (!baseline) {
		const byKey = new Map(report.assets.map((a) => [a.key, a]));
		const day = now.toISOString().slice(0, 10);
		for (const key of crossed.slice(0, MAX_ALERTS_PER_RUN)) {
			const asset = byKey.get(key);
			const score = scores.get(key);
			if (!asset || !score) continue;
			const reasons = score.factors.slice(0, 3).map((f) => m.RISK_SCORE_FACTOR_LABELS[f.id] || f.id);
			await deps.emit({
				...base,
				kind: "risk.threshold",
				severity: "warning",
				title: m.RISK_ALERT_THRESHOLD_TITLE(m.INVENTORY_TYPE_LABELS[asset.type] || asset.type, asset.name, score.score),
				body: m.RISK_ALERT_THRESHOLD_BODY(threshold, reasons.join(", ")),
				link: assetHref(key),
				dedupeKey: `risk:threshold:${key}:${day}`,
				attributes: { assetType: asset.type, score: score.score, threshold },
			});
			alerts += 1;
		}
	}
	await prisma.aiRiskSettings.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, lastScanAt: now, assetsAboveThreshold: above },
		update: { lastScanAt: now, assetsAboveThreshold: above },
	});

	return {
		databaseConfigId,
		baseline,
		created,
		refreshed: plan.refresh.length,
		reopened,
		acceptancesLapsed: lapsed.length,
		crossed: baseline ? 0 : crossed.length,
		alerts,
		...(violations.unavailable.length ? { unavailable: violations.unavailable } : {}),
	};
}

/** Every database config that belongs to a project, scanned one after another. */
export async function runRiskScan(now = new Date(), deps: RiskScanDeps = liveDeps) {
	const configs = await prisma.databaseConfig.findMany({
		where: { projectId: { not: null } },
		select: { id: true, projectId: true, project: { select: { organisationId: true } } },
	});
	const results: RiskScanResult[] = [];
	// SHIELD: product modules — the risk register is Compliance's.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("compliance");
	for (const config of configs) {
		const organisationId = config.project?.organisationId;
		if (!config.projectId || !organisationId || !isValidTenantId(config.id)) continue;
		if (!(await gate.allows(organisationId))) continue;
		try {
			results.push(await scanTenantRisks({ databaseConfigId: config.id, projectId: config.projectId, organisationId }, now, deps));
		} catch (err) {
			const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
			consoleLog(`AI risk scan failed for ${config.id}: ${message}`);
			results.push({ databaseConfigId: config.id, baseline: false, created: 0, refreshed: 0, reopened: 0, acceptancesLapsed: 0, crossed: 0, alerts: 0, error: message });
		}
	}
	const sum = (pick: (r: RiskScanResult) => number) => results.reduce((total, r) => total + pick(r), 0);
	return {
		scanned: results.length,
		created: sum((r) => r.created),
		reopened: sum((r) => r.reopened + r.acceptancesLapsed),
		alerts: sum((r) => r.alerts),
		failed: results.filter((r) => r.error).length,
		results,
	};
}
