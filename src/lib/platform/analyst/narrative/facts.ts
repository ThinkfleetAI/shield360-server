import prisma from "@/lib/prisma";
import { getSpendReport } from "@/lib/platform/collector/spend-report";
import { FEED_CATEGORIES, getViolationFeed } from "@/lib/platform/compliance/violations-feed";
import { getControlsReport } from "@/lib/platform/governance/controls";
import { getRiskRegister } from "@/lib/platform/governance/risk";
import { isLive } from "@/lib/platform/governance/risk/types";
import { consoleLog } from "@/utils/log";
import { monthlySavings } from "../checks/status";
import type { NarrativeFacts, NarrativeFramework } from "../types";
import type { BriefingWeek } from "./week";

// The weekly briefing's numbers, assembled before any model sees them. Each
// source is read on its own, scoped to the environment the way its own page
// reads it: one that fails is left out (null) and named in `unavailable`, and
// the briefing is written from the rest.
//
//   spend        what left the bank (seats and charged usage), this week and the
//                last, from the spend report the executive summary is built on
//   risks        the risk register's live risks and the top three by score
//   controls     each framework's met and gap counts, and the change since the
//                last briefing
//   findings     the analyst's findings raised this week, by kind, the most
//                severe of them, and the open cost findings' monthly saving
//   violations   every enforcement outcome but "allowed", this week and the last
//   inventory    assets first detected this week, and the register's size
//   decisions    inventory decisions and accepted risks lapsing in the next fortnight

export const DECISION_DAYS = 14;
const DAY_MS = 86_400_000;
const round = (v: number) => Math.round(v * 100) / 100;

export type FactsTarget = { organisationId: string; projectId: string; databaseConfigId: string };

const SEVERITY_RANK: Record<string, number> = { critical: 0, warning: 1, info: 2 };

export async function assembleFacts(
	target: FactsTarget,
	week: BriefingWeek,
	label: string,
	previous: NarrativeFacts | null,
	now: Date
): Promise<{ facts: NarrativeFacts; unavailable: string[] }> {
	const tenantId = target.databaseConfigId;
	const unavailable: string[] = [];
	const attempt = async <T>(name: string, read: () => Promise<T>): Promise<T | null> => {
		try {
			return await read();
		} catch (err) {
			consoleLog(`AI analyst briefing: ${name} could not be read: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
			unavailable.push(name);
			return null;
		}
	};

	const [spend, risks, controls, findings, violations, inventory, decisions] = await Promise.all([
		attempt("spend", async () => {
			const [thisWeek, lastWeek] = await Promise.all([
				getSpendReport(week.thisWeek, tenantId, {}, week.zone),
				getSpendReport(week.lastWeek, tenantId, {}, week.zone),
			]);
			// SHIELD: the headline total, as Home and Costs show it for the week.
			const { readAiCost } = await import("@/lib/platform/spend/ai-cost");
			const [costNow, costBefore] = await Promise.all([
				readAiCost(tenantId, week.thisWeek, thisWeek.totals),
				readAiCost(tenantId, week.lastWeek, lastWeek.totals),
			]);
			const a = round(costNow.total);
			const b = round(costBefore.total);
			return { thisWeek: a, lastWeek: b, changePct: b > 0 ? Math.round(((a - b) / b) * 100) : null };
		}),
		attempt("risks", async () => {
			const register = await getRiskRegister(tenantId, now);
			const live = register.risks.filter((r) => isLive(r.status));
			return {
				live: live.length,
				highOrCritical: register.summary.highOrCritical,
				top: live.slice(0, 3).map((r) => ({ title: r.title.slice(0, 160), score: r.score, level: r.level })),
			};
		}),
		attempt("controls", async () => {
			const report = await getControlsReport(tenantId, { framework: null, period: "7d" }, now);
			const before = new Map((previous?.controls?.frameworks ?? []).map((f) => [f.id, f]));
			const frameworks: NarrativeFramework[] = report.frameworks.map((f) => {
				const was = before.get(f.id);
				return {
					id: f.id,
					name: f.name,
					met: f.summary.met,
					gap: f.summary.gap,
					total: f.summary.total,
					change: was ? { met: f.summary.met - was.met, gap: f.summary.gap - was.gap } : null,
				};
			});
			return { frameworks };
		}),
		attempt("findings", async () => {
			const [rows, savings] = await Promise.all([
				prisma.analystFinding.findMany({
					where: { databaseConfigId: tenantId, kind: { not: "narrative" }, createdAt: { gte: week.thisWeek.start, lt: week.thisWeek.end } },
					select: { kind: true, title: true, severity: true, createdAt: true },
					orderBy: { createdAt: "desc" },
					take: 500,
				}),
				monthlySavings(tenantId),
			]);
			const byKind: Record<string, number> = {};
			for (const r of rows) byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
			const notable = [...rows]
				.sort((a, b) => (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3) || b.createdAt.getTime() - a.createdAt.getTime())
				.slice(0, 3)
				.map((r) => ({ title: r.title.slice(0, 160), kind: r.kind, severity: r.severity }));
			return {
				newThisWeek: rows.length,
				byKind,
				notable,
				savings: { monthlyLow: Math.round(savings.monthlyLow), monthlyHigh: Math.round(savings.monthlyHigh), findings: savings.findings },
			};
		}),
		attempt("violations", async () => {
			const input = { filters: {}, cursor: null, limit: 1 };
			const [thisWeek, lastWeek] = await Promise.all([
				getViolationFeed(tenantId, week.thisWeek, input, FEED_CATEGORIES, week.zone),
				getViolationFeed(tenantId, week.lastWeek, input, FEED_CATEGORIES, week.zone),
			]);
			return { thisWeek: thisWeek.summary.violations, lastWeek: lastWeek.summary.violations, blocked: thisWeek.summary.blocked, sentAnyway: thisWeek.summary.sentAnyway };
		}),
		attempt("inventory", async () => {
			const [newAssets, total] = await Promise.all([
				prisma.aiInventoryRecord.count({ where: { databaseConfigId: tenantId, detectedAt: { gte: week.thisWeek.start, lt: week.thisWeek.end } } }),
				prisma.aiInventoryRecord.count({ where: { databaseConfigId: tenantId } }),
			]);
			return { newAssets, total };
		}),
		attempt("decisions", async () => {
			const until = new Date(now.getTime() + DECISION_DAYS * DAY_MS);
			const [inventory, risks] = await Promise.all([
				prisma.aiInventoryRecord.count({ where: { databaseConfigId: tenantId, statusOverride: { not: null }, decisionExpiresAt: { gte: now, lte: until } } }),
				prisma.aiRisk.count({ where: { databaseConfigId: tenantId, status: "accepted", acceptanceExpiresAt: { gte: now, lte: until } } }),
			]);
			return { withinDays: DECISION_DAYS, inventory, risks };
		}),
	]);

	return {
		facts: {
			week: { start: week.thisWeek.start.toISOString(), end: week.thisWeek.end.toISOString(), label },
			currency: "USD",
			spend,
			risks,
			controls,
			findings,
			violations,
			inventory,
			decisions,
		},
		unavailable,
	};
}
