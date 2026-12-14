import prisma from "@/lib/prisma";
import { toFindingViewFor } from "../findings";
import type { AnalystScope } from "../scope";
import type { NarrativeView } from "../types";
import { nextNarrativeRun } from "./schedule";

/** The latest weekly briefing in the caller's environment, for the Weekly briefing card. */
export async function narrativeView(scope: AnalystScope, now = new Date()): Promise<NarrativeView> {
	const [row, scan] = await Promise.all([
		prisma.analystFinding.findFirst({
			where: { databaseConfigId: scope.databaseConfigId, kind: "narrative" },
			orderBy: [{ createdAt: "desc" }, { id: "desc" }],
		}),
		prisma.analystCheckScan.findUnique({ where: { databaseConfigId: scope.databaseConfigId }, select: { narrativeStartedAt: true, narrativeLockedUntil: true } }),
	]);
	return {
		finding: row ? toFindingViewFor(row, scope.canSeePeople) : null,
		canManage: scope.canManage,
		nextManualRunAt: nextNarrativeRun(scan?.narrativeStartedAt, now)?.toISOString() ?? null,
		running: !!scan?.narrativeLockedUntil && scan.narrativeLockedUntil.getTime() > now.getTime(),
	};
}
