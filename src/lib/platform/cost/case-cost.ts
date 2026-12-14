import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import type { CostPartial, EntityCost, EntityCostReport } from "./entity-cost-shared";
import { caseCostOf } from "./story-cost";

// SHIELD: cost behind everything — Security's cases list: what the activity
// behind each case cost, where it can be known. A case has a cost once its
// attack story is built: the story already prices the attacker's traffic
// (AI usage on the cost ledger, plus the apps' compute for the server time
// those requests used), so the list reads those totals, for one page of cases
// in one query, and prices nothing again. A case with no story has no figure.

type StoryRow = { caseId: string; story: unknown };

export type CaseCostDeps = { stories(tenantId: string, caseIds: string[]): Promise<StoryRow[]> };

export const liveCaseCostDeps: CaseCostDeps = {
	stories: (tenantId, caseIds) =>
		prisma.analystAttackStory.findMany({ where: { databaseConfigId: tenantId, caseId: { in: caseIds }, status: "done" }, select: { caseId: true, story: true } }),
};

export async function readCaseCosts(tenantId: string, caseIds: string[], deps: CaseCostDeps = liveCaseCostDeps, now = new Date()): Promise<EntityCostReport> {
	const partial: CostPartial[] = [];
	const costs: Record<string, EntityCost> = {};
	let starts: number[] = [];
	let ends: number[] = [];
	try {
		const rows = await deps.stories(tenantId, caseIds);
		const wanted = new Set(caseIds);
		for (const row of rows) {
			if (!wanted.has(row.caseId)) continue;
			const cost = caseCostOf(row.story);
			if (!cost) continue;
			costs[row.caseId] = cost;
			if (cost.window) {
				starts.push(Date.parse(cost.window.start));
				ends.push(Date.parse(cost.window.end));
			}
		}
	} catch (err) {
		consoleLog(`Case cost: stories unavailable (${err instanceof Error ? err.name : "error"})`);
		partial.push("stories");
	}
	starts = starts.filter(Number.isFinite);
	ends = ends.filter(Number.isFinite);
	const start = starts.length ? new Date(Math.min(...starts)) : now;
	const end = ends.length ? new Date(Math.max(...ends)) : now;
	return { kind: "case", window: { start: start.toISOString(), end: end.toISOString() }, scope: "project", currency: "USD", costs, partial, asOf: now.toISOString() };
}
