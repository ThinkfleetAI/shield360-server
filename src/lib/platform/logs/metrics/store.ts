import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { SavedViewError, type SavedViewScope } from "@/lib/platform/saved-views/scope";
import { LOG_METRIC_LIMITS, parseLogMetric, type LogMetricDefinition } from "@/lib/platform/logs/metrics/model";
import type { LogCondition } from "@/lib/alerts/log-rules/health";

// SHIELD: log-based metrics — definitions in Postgres, per environment. The
// environment is the caller's session scope (saved-views/scope.ts), never an
// id from the request; a metric of another environment reads as not found.

export type LogMetricView = LogMetricDefinition & {
	id: string;
	computedUntil: string | null;
	lastRunAt: string | null;
	lastError: string | null;
	createdAt: string;
	updatedAt: string;
};

type Row = {
	id: string;
	key: string;
	name: string;
	description: string | null;
	aggregation: string;
	attribute: string | null;
	conditions: unknown;
	groupBy: unknown;
	intervalSec: number;
	enabled: boolean;
	computedUntil: Date | null;
	lastRunAt: Date | null;
	lastError: string | null;
	createdAt: Date;
	updatedAt: Date;
};

export function toLogMetricView(row: Row): LogMetricView {
	return {
		id: row.id,
		key: row.key,
		name: row.name,
		description: row.description,
		aggregation: row.aggregation as LogMetricDefinition["aggregation"],
		attribute: row.attribute,
		conditions: (Array.isArray(row.conditions) ? row.conditions : []) as LogCondition[],
		groupBy: (Array.isArray(row.groupBy) ? row.groupBy : []) as string[],
		intervalSec: row.intervalSec,
		enabled: row.enabled,
		computedUntil: row.computedUntil?.toISOString() ?? null,
		lastRunAt: row.lastRunAt?.toISOString() ?? null,
		lastError: row.lastError,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export async function listLogMetrics(scope: Pick<SavedViewScope, "databaseConfigId">): Promise<LogMetricView[]> {
	const rows = await prisma.logMetric.findMany({ where: { databaseConfigId: scope.databaseConfigId }, orderBy: { name: "asc" }, take: LOG_METRIC_LIMITS.perConfig });
	return rows.map(toLogMetricView);
}

export async function getLogMetric(scope: Pick<SavedViewScope, "databaseConfigId">, id: string): Promise<LogMetricView> {
	const row = await prisma.logMetric.findFirst({ where: { id, databaseConfigId: scope.databaseConfigId } });
	if (!row) throw new SavedViewError(getMessage().LOG_METRIC_NOT_FOUND, 404);
	return toLogMetricView(row);
}

const data = (def: LogMetricDefinition) => ({
	name: def.name,
	description: def.description,
	aggregation: def.aggregation,
	attribute: def.attribute,
	conditions: def.conditions as unknown as object,
	groupBy: def.groupBy as unknown as object,
	intervalSec: def.intervalSec,
	enabled: def.enabled,
});

export async function createLogMetric(scope: SavedViewScope, body: unknown): Promise<LogMetricView> {
	const m = getMessage();
	const [err, def] = parseLogMetric(body);
	if (err || !def) throw new SavedViewError(err || m.MALFORMED_INPUTS, 400);
	const count = await prisma.logMetric.count({ where: { databaseConfigId: scope.databaseConfigId } });
	if (count >= LOG_METRIC_LIMITS.perConfig) throw new SavedViewError(m.LOG_METRIC_LIMIT(LOG_METRIC_LIMITS.perConfig), 409);
	const clash = await prisma.logMetric.findFirst({ where: { databaseConfigId: scope.databaseConfigId, key: def.key }, select: { id: true } });
	if (clash) throw new SavedViewError(m.LOG_METRIC_KEY_TAKEN(def.key), 409);
	const row = await prisma.logMetric.create({
		data: { ...data(def), key: def.key, organisationId: scope.organisationId, projectId: scope.projectId, databaseConfigId: scope.databaseConfigId, createdByUserId: scope.userId },
	});
	return toLogMetricView(row);
}

/** What changes how points are computed; changing any starts the series again from now. */
const COMPUTED_FIELDS: (keyof LogMetricDefinition)[] = ["aggregation", "attribute", "conditions", "groupBy", "intervalSec"];

export async function updateLogMetric(scope: SavedViewScope, id: string, body: unknown): Promise<LogMetricView> {
	const m = getMessage();
	const current = await getLogMetric(scope, id);
	const [err, def] = parseLogMetric(body, current);
	if (err || !def) throw new SavedViewError(err || m.MALFORMED_INPUTS, 400);
	const recompute = COMPUTED_FIELDS.some((k) => JSON.stringify(def[k]) !== JSON.stringify(current[k]));
	const row = await prisma.logMetric.update({
		where: { id: current.id },
		data: { ...data(def), ...(recompute ? { computedUntil: null, lastError: null } : {}) },
	});
	return toLogMetricView(row);
}

export async function deleteLogMetric(scope: SavedViewScope, id: string): Promise<{ id: string }> {
	const current = await getLogMetric(scope, id);
	await prisma.logMetric.delete({ where: { id: current.id } });
	return { id: current.id };
}
