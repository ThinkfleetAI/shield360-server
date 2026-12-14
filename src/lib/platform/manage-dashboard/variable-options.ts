// SHIELD: dashboard variables — each variable's allowed values, worked out on
// the server: a custom list as saved, a built-in or query variable by running
// its SQL through the widget path (read-only, the widget limits, trace reads
// scoped to the caller's own trace table). Kept for a minute per data source,
// board and variable, so a dashboard of ten widgets does not run a variable's
// query ten times.

import type { MetricParams } from "@/lib/platform/common";
import { optionsFromRows, optionsSql, resolveSelection, type DashboardVariable } from "./variables";

const TTL_MS = 60_000;
const MAX_ENTRIES = 500;
const cache = new Map<string, { at: number; values: string[] }>();

async function currentConfigKey(): Promise<string | null> {
	try {
		const { getDBConfigByUser } = await import("@/lib/db-config");
		const config = (await getDBConfigByUser(true)) as { id?: string } | undefined;
		return config?.id || null;
	} catch {
		return null;
	}
}

/** A filter without any `vars` a caller sent: only the server sets those. */
export function withoutVars<T>(filter: T): T {
	if (!filter || typeof filter !== "object") return filter;
	const { vars: _drop, ...rest } = filter as Record<string, unknown>;
	return rest as T;
}

export type OptionsResult = { values: string[]; error?: string };

/** One variable's allowed values (a failed query reads as none, with its error). */
export async function variableOptions(boardId: string, v: DashboardVariable, filter: MetricParams, now = Date.now()): Promise<OptionsResult> {
	if (v.kind === "custom") return { values: v.values || [] };
	const sql = optionsSql(v);
	if (!sql) return { values: [] };
	const config = await currentConfigKey();
	const key = config ? `${config}|${filter?.environment || ""}|${boardId}|${v.name}|${sql}` : null;
	const hit = key ? cache.get(key) : undefined;
	if (hit && now - hit.at < TTL_MS) return { values: hit.values };
	const { runDashboardSql } = await import("./widget");
	const res = await runDashboardSql(sql, withoutVars(filter));
	if (res.err) return { values: [], error: res.err };
	const values = optionsFromRows(res.data);
	if (key) {
		if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
		cache.set(key, { at: now, values });
	}
	return { values };
}

/**
 * The values to bind for a widget query: every variable's allowed values,
 * then the viewer's choice kept only where it is on that list.
 */
export async function validatedVariables(boardId: string, variables: DashboardVariable[], chosen: unknown, filter: MetricParams): Promise<Record<string, string | string[]>> {
	if (!variables.length) return {};
	const allowed: Record<string, string[]> = {};
	await Promise.all(
		variables.map(async (v) => {
			allowed[v.name] = (await variableOptions(boardId, v, filter)).values;
		})
	);
	return resolveSelection(variables, allowed, chosen);
}

/** For tests: forget cached option lists. */
export function clearVariableOptionsCache() {
	cache.clear();
}
