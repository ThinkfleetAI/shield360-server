// SHIELD: usage metering — which AI applications are in production. Pure:
// the usage job reads each environment's LLM spans per service and
// deployment.environment (lib/usage/collect.ts) and hands them here.
//
// A production application is a service (ServiceName) with AI spans — an LLM
// call, by the span's gen_ai attributes — in production in the month:
//
//   - its deployment.environment, trimmed and lower-cased, is one of
//     production, prod or prd; or
//   - it sets no environment (empty, or an SDK's own "default" when none was
//     configured) and the Shield360 environment it reports into is itself
//     production (production, prod or prd by name).
//
// Anything else — staging, dev, test, local, qa, a feature branch — is never
// counted, wherever it reports. The same service name in two projects is one
// application (names compared trimmed and lower-cased). People's own tools
// (coding agents the collector reports, the collector itself) are not
// applications and never reach here: the query leaves them out.
//
// An application's calls are its LLM spans in production that month.

export const PRODUCTION_ENVIRONMENTS: readonly string[] = Object.freeze(["production", "prod", "prd"]);

/** Labels an SDK writes when nobody set an environment: the same as none. */
const UNSET_ENVIRONMENTS: readonly string[] = Object.freeze(["", "default", "default_environment"]);

export const normaliseEnvironment = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");

export const isProductionEnvironment = (value: unknown) => PRODUCTION_ENVIRONMENTS.includes(normaliseEnvironment(value));

export const isUnsetEnvironment = (value: unknown) => UNSET_ENVIRONMENTS.includes(normaliseEnvironment(value));

/** One service's LLM spans in one deployment.environment, in one environment's telemetry. */
export type AppSpanRow = { service: string; environment: string; calls: number };

/** One environment's rows, and whether that Shield360 environment is production. */
export type AppSource = { configProduction: boolean; rows: AppSpanRow[] };

export type ProductionApps = { apps: { name: string; calls: number }[]; calls: number };

/** Whether one row is production traffic, by the rules above. */
export function isProductionRow(row: AppSpanRow, configProduction: boolean): boolean {
	if (isUnsetEnvironment(row.environment)) return configProduction;
	return isProductionEnvironment(row.environment);
}

/** The distinct production applications across every environment, most calls first. */
export function productionApps(sources: AppSource[]): ProductionApps {
	const apps = new Map<string, { name: string; calls: number }>();
	for (const source of sources) {
		for (const row of source.rows) {
			const name = String(row.service || "").trim();
			if (!name || !isProductionRow(row, source.configProduction)) continue;
			const calls = Number.isFinite(row.calls) && row.calls > 0 ? Math.floor(row.calls) : 0;
			const key = name.toLowerCase();
			const app = apps.get(key);
			if (app) app.calls += calls;
			else apps.set(key, { name, calls });
		}
	}
	const list = Array.from(apps.values()).sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
	return { apps: list, calls: list.reduce((sum, app) => sum + app.calls, 0) };
}
