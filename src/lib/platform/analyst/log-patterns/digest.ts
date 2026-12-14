import prisma from "@/lib/prisma";
import { getAnalystSettings } from "../settings";
import type { DigestNotice, LogPatternDigest } from "./types";
import { buildDigest, type TemplateRow } from "./view";

// SHIELD: AI Defense — log patterns in real time: the provider. The log
// explorer's "New in your logs" strip and the AI Defense command center (phase
// 2) both call getLogPatternDigest: Postgres reads only, never ClickHouse, so
// it is cheap to show on every page load.

const MAX_ROWS = 200;

export type DigestTarget = { organisationId: string; databaseConfigId: string };

export async function getLogPatternDigest(target: DigestTarget, options: { windowMinutes?: number; now?: Date; maxItems?: number } = {}): Promise<LogPatternDigest> {
	const now = options.now ?? new Date();
	const windowMinutes = options.windowMinutes ?? 10;
	const since = new Date(now.getTime() - windowMinutes * 60_000);
	const [state, rows, pendingLabels, settings] = await Promise.all([
		prisma.analystLogPatternScan.findUnique({ where: { databaseConfigId: target.databaseConfigId }, select: { readTo: true, warmedAt: true, lastOutcome: true } }),
		prisma.analystLogTemplate.findMany({
			where: { databaseConfigId: target.databaseConfigId, OR: [{ baseline: false, firstSeenAt: { gte: since } }, { burstAt: { gte: since } }] },
			orderBy: { lastSeenAt: "desc" },
			take: MAX_ROWS,
			select: { hash: true, template: true, levels: true, services: true, firstSeenAt: true, lastSeenAt: true, windowCount: true, ratePerMinute: true, baseline: true, burstAt: true, labelStatus: true, label: true },
		}),
		prisma.analystLogTemplate.count({ where: { databaseConfigId: target.databaseConfigId, labelStatus: "pending" } }),
		getAnalystSettings(target.organisationId).catch(() => null),
	]);
	const notices: DigestNotice[] = [];
	if (state?.lastOutcome === "failed") notices.push("scan_failed");
	if (!settings?.enabled) notices.push("analyst_off");
	else if (!settings.autoRun && pendingLabels > 0) notices.push("labels_on_demand");
	return buildDigest({ rows: rows as TemplateRow[], windowMinutes, now, scannedAt: state?.readTo ?? null, warmed: !!state?.warmedAt, pendingLabels, notices, maxItems: options.maxItems });
}

/** One line for the AI Defense command center: the headline and the counts, no items. */
export async function getLogPatternHeadline(target: DigestTarget, now = new Date()) {
	const d = await getLogPatternDigest(target, { now, windowMinutes: 10, maxItems: 0 });
	return { headline: d.headline, newPatterns: d.newPatterns, newErrorPatterns: d.newErrorPatterns, bursts: d.bursts, securityRelevant: d.securityRelevant, notices: d.notices, href: "/logs?logView=patterns" };
}
