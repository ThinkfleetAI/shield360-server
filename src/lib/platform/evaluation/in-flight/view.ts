import getMessage from "@/constants/messages";
import { getDBConfigByUser } from "@/lib/db-config";
import { mayStoreContent } from "@/lib/platform/retention/apply";
import { clickhouseTime, coverageCounts, COVERAGE_OUTCOMES } from "@/lib/platform/evaluation/in-flight/coverage";
import { resolveInFlightCaps } from "@/lib/platform/evaluation/in-flight/caps";
import type { InFlightCoverageResponse } from "@/types/evaluation";
import { jsonParse } from "@/utils/json";
import prisma from "@/lib/prisma";
import asaw from "@/utils/asaw";

// SHIELD: in-flight evaluation — what the Evaluations page shows about it, for
// the current environment (the user's current database configuration).

export type CoverageView = { data: InFlightCoverageResponse } | { status: number; err: string };

export async function inFlightCoverage(start: unknown, end: unknown): Promise<CoverageView> {
	if (!clickhouseTime(start) || !clickhouseTime(end)) return { status: 400, err: getMessage().EVALUATION_IN_FLIGHT_LOAD_ERROR };
	const [, dbConfig] = await asaw(getDBConfigByUser(true));
	const databaseConfigId = (dbConfig as { id?: string } | undefined)?.id;
	if (!databaseConfigId) return { status: 404, err: getMessage().DATABASE_CONFIG_NOT_FOUND };

	const [stored, config] = await Promise.all([
		mayStoreContent(databaseConfigId, "prompt"),
		prisma.evaluationConfigs.findFirst({ where: { databaseConfigId }, select: { auto: true, meta: true } }).catch(() => null),
	]);
	const meta = jsonParse(config?.meta || "{}") as Record<string, unknown>;
	const empty = Object.fromEntries(COVERAGE_OUTCOMES.map((o) => [o, 0])) as InFlightCoverageResponse["counts"];
	const counts = stored ? { data: empty } : await coverageCounts(databaseConfigId, start, end);
	if (!counts.data) return { status: 502, err: getMessage().EVALUATION_IN_FLIGHT_LOAD_ERROR };
	return {
		data: {
			mode: stored ? "stored" : "in_flight",
			auto: !!config?.auto,
			counts: counts.data,
			caps: resolveInFlightCaps(meta || {}),
		},
	};
}
