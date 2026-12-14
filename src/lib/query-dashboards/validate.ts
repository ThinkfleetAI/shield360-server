import getMessage from "@/constants/messages";
import { isQueryError } from "@/lib/query/errors";
import { parsePromQl } from "@/lib/query/promql/parse";
import { parseQueryRequest } from "@/lib/query/run";
import { DASHBOARD_LIMITS, parseDefinition, promqlOf, type DashboardDefinition, type Panel } from "@/lib/query-dashboards/definition";
import { QueryDashboardError } from "@/lib/query-dashboards/errors";
import { substituteVariables, type VariableSelection } from "@/lib/query-dashboards/variables";

// SHIELD: query dashboards — a definition is checked by the query engine's own
// validator before it is saved: each panel's request goes through
// parseQueryRequest (lib/query/run.ts: names, types, builder forms, fill,
// limits), and every query and formula through the engine's PromQL parser,
// with each variable written out (variables.ts) so a reference to a variable
// the dashboard does not define is refused too. Access to sources is not
// decided here: a dashboard may hold panels some viewers cannot read, and the
// engine refuses those per viewer when the panel loads.

/** One sample value per variable, enough for the parser to see the query's shape. */
const sampleSelection = (def: Pick<DashboardDefinition, "variables">): VariableSelection => Object.fromEntries(def.variables.map((v) => [v.name, ["sample"]]));

export function validatePanel(panel: Panel, def: Pick<DashboardDefinition, "variables">): void {
	// SHIELD: more panel types — text and list panels have no engine query (their shape is checked in definition.ts).
	if (panel.type !== "query") return;
	const sample = sampleSelection(def);
	try {
		parseQueryRequest({
			queries: panel.query.queries.map((q) => ({ ...q })),
			formulas: panel.query.formulas.map((f) => ({ ...f })),
			...(panel.query.step ? { step: panel.query.step } : {}),
		});
		for (const q of panel.query.queries) {
			try {
				parsePromQl(substituteVariables(promqlOf(q), def.variables, sample));
			} catch (err) {
				throw isQueryError(err) ? err.withRef(q.name) : err;
			}
		}
		for (const f of panel.query.formulas) {
			try {
				parsePromQl(f.expr);
			} catch (err) {
				throw isQueryError(err) ? err.withRef(f.name) : err;
			}
		}
	} catch (err) {
		if (err instanceof QueryDashboardError) throw new QueryDashboardError(err.status, err.code, err.message, panel.id);
		if (isQueryError(err)) {
			const where = panel.title || panel.id;
			throw new QueryDashboardError(400, "panel", getMessage().QD_PANEL_REFUSED(where, err.ref ? `${err.ref}: ${err.message}` : err.message), panel.id);
		}
		throw err;
	}
}

/** The definition's shape, then each panel through the engine. Throws a 400 QueryDashboardError. */
export function validateDefinition(input: unknown): DashboardDefinition {
	const def = parseDefinition(input);
	if (JSON.stringify(def).length > DASHBOARD_LIMITS.bytes) throw new QueryDashboardError(413, "limit", getMessage().QD_TOO_LARGE);
	for (const panel of def.panels) validatePanel(panel, def);
	return def;
}
