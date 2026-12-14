import getMessage from "@/constants/messages";
import { compareThreshold, reducePoints, stepSecondsFor, worstOf, QUERY_THRESHOLD_LIMITS, type QueryThresholdParams } from "@/lib/alerts/rules/query-threshold-shared";
import type { QueryPrincipal } from "@/lib/query/access";
import type { RunDeps } from "@/lib/query/run";

// SHIELD: query-threshold rules — reading one (query-threshold-shared.ts has
// what the rule is).
//
// Authorization: a rule reads data on its own schedule, with nobody asking,
// so it acts as the person who made it, in the rule's own environment
// (principalForBoundConfig): on save their role must reach every source the
// query names, and on every reading too, so a rule made by someone who has
// since lost access (or left) stops reading rather than keeps reading for
// them. The organization must still hold each source's module. The engine
// applies its own limits (steps, rows, series, timeout) to every reading.

export type QueryRuleDeps = {
	principalFor?: (userId: string, databaseConfigId: string) => Promise<QueryPrincipal | null>;
	run?: (request: Record<string, unknown>, deps: { tenant: string; principal: QueryPrincipal; organisationId: string }) => Promise<{ series: { labels: Record<string, string>; values: unknown[] }[] }>;
};

async function defaultPrincipal(userId: string, databaseConfigId: string): Promise<QueryPrincipal | null> {
	const { principalForBoundConfig } = await import("@/lib/rbac/permissions");
	return (await principalForBoundConfig("user", userId, databaseConfigId)) as QueryPrincipal | null;
}

async function defaultRun(body: Record<string, unknown>, ctx: { tenant: string; principal: QueryPrincipal; organisationId: string }) {
	const [{ parseQueryRequest, runQueries }, { fetchRows }, { otelCatalog }, { revealOf, pseudonymKey }] = await Promise.all([
		import("@/lib/query/run"),
		import("@/lib/query/server"),
		import("@/lib/query/catalog"),
		import("@/lib/query/access"),
	]);
	const parsed = parseQueryRequest(body);
	const deps: RunDeps = {
		tenant: ctx.tenant,
		principal: ctx.principal,
		reveal: await revealOf(ctx.principal),
		salt: pseudonymKey(ctx.organisationId),
		fetch: (built) => fetchRows(built, ctx.tenant),
		otelCatalog: () => otelCatalog(ctx.tenant),
	};
	const response = await runQueries(parsed, deps);
	return { series: response.results.find((r) => r.name === "q")?.series ?? [] };
}

/** On save: the person saving must be able to read every source the query names. Throws an AlertError. */
export async function checkQueryRuleAccess(scope: { userId: string; databaseConfigId: string }, params: Record<string, unknown>, deps: QueryRuleDeps = {}): Promise<void> {
	const [{ AlertError }, { parsePromQl }, { selectorsOf }, { staticSource, OTEL_METRICS }, { authorizeAccess, accessOfSource }, { isQueryError }] = await Promise.all([
		import("@/lib/alerts/scope"),
		import("@/lib/query/promql/parse"),
		import("@/lib/query/promql/ast"),
		import("@/lib/query/sources"),
		import("@/lib/query/access"),
		import("@/lib/query/errors"),
	]);
	const principal = await (deps.principalFor ?? defaultPrincipal)(scope.userId, scope.databaseConfigId);
	if (!principal) throw new AlertError(getMessage().ALERT_RULE_QUERY_NO_ACCESS, 403);
	const names = Array.from(new Set(selectorsOf(parsePromQl(String(params.expr ?? ""))).map((s) => s.sel.metric)));
	const access = names.map((name) => {
		const fixed = staticSource(name);
		return fixed ? accessOfSource({ type: "static", source: fixed }) : { name, workspace: OTEL_METRICS.workspace, module: OTEL_METRICS.module, permission: OTEL_METRICS.permission };
	});
	try {
		await authorizeAccess(principal, access);
	} catch (err) {
		if (isQueryError(err)) throw new AlertError(err.message, err.status === 402 ? 402 : 403);
		throw err;
	}
}

export type QueryRuleReading = { value: number; breached: boolean; title: string; link: string; attributes: Record<string, string | number | boolean> };

const round = (n: number) => Math.round(n * 10_000) / 10_000;

const labelText = (labels: Record<string, string>) =>
	Object.entries(labels)
		.filter(([, v]) => v)
		.slice(0, 4)
		.map(([k, v]) => `${k}=${v}`)
		.join(", ");

/** One reading of a query-threshold rule. */
export async function readQueryThresholdRule(
	rule: { name?: string; organisationId: string; databaseConfigId: string | null; createdByUserId?: string | null; params: unknown },
	now: Date,
	deps: QueryRuleDeps = {}
): Promise<QueryRuleReading> {
	const m = getMessage();
	const p = rule.params as QueryThresholdParams;
	if (!rule.databaseConfigId) throw new Error(m.ALERT_RULE_CONFIG_MISMATCH);
	if (!rule.createdByUserId) throw new Error(m.ALERT_RULE_QUERY_NO_ACCESS);
	const principal = await (deps.principalFor ?? defaultPrincipal)(rule.createdByUserId, rule.databaseConfigId);
	if (!principal) throw new Error(m.ALERT_RULE_QUERY_NO_ACCESS);
	const windowMinutes = Math.max(1, Math.min(QUERY_THRESHOLD_LIMITS.maxWindowMinutes, p.windowMinutes));
	const end = Math.floor(now.getTime() / 1000);
	const body = { start: end - windowMinutes * 60, end, step: stepSecondsFor(windowMinutes), queries: [{ name: "q", expr: p.expr }] };
	const { series } = await (deps.run ?? defaultRun)(body, { tenant: rule.databaseConfigId, principal, organisationId: rule.organisationId });
	const values: { labels: Record<string, string>; value: number }[] = [];
	for (const s of series) {
		const v = reducePoints(p.reduce, s.values);
		if (v !== null) values.push({ labels: s.labels, value: v });
	}
	const breaching = values.filter((v) => compareThreshold(p.op, v.value, p.threshold));
	const worst = worstOf(p.op, (breaching.length ? breaching : values).map((v) => v.value));
	const shown = worst === null ? null : (breaching.length ? breaching : values).find((v) => v.value === worst) ?? null;
	const value = worst ?? 0;
	const where = shown ? labelText(shown.labels) : "";
	return {
		value: round(value),
		breached: breaching.length > 0,
		title: breaching.length
			? m.ALERT_TITLE_QUERY_THRESHOLD(rule.name || m.ALERT_RULE_QUERY_DEFAULT_NAME, round(value), p.op, p.threshold, where, breaching.length)
			: m.ALERT_TITLE_QUERY_THRESHOLD_OK(rule.name || m.ALERT_RULE_QUERY_DEFAULT_NAME),
		link: "/telemetry/query",
		attributes: {
			value: round(value),
			threshold: p.threshold,
			op: p.op,
			reduce: p.reduce,
			windowMinutes,
			series: values.length,
			breaching: breaching.length,
			...(breaching.length
				? {
						breachingSeries: breaching
							.slice(0, 10)
							.map((b) => labelText(b.labels) || "-")
							.join("; ")
							.slice(0, 500),
					}
				: {}),
		},
	};
}
