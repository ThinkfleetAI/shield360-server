// SHIELD: the protection triangle — where attacks were caught: at Edge only,
// in the app only (a verdict the app sent Edge), or by both for the same
// request. Edge's events carry it all (the verdict's event records whether
// Edge had already matched the request), so one bounded read of Edge events
// answers. Pure query builder and reader.

type Built = { sql: string; params: Record<string, unknown> };
const ev = (key: string) => `ev_attrs['${key}']`;

export const TRIANGLE_EDGE_RULES = ["waf.blocked", "waf.matched", "ai_app.injection", "ai_app.sensitive_data", "honeypot.hit"] as const;

export function buildTriangleQuery(table: string, window: { start: Date; end: Date }): Built {
	return {
		sql: `SELECT
			countIf(${ev("shield360.edge.rule")} = 'triangle.verdict' AND ${ev("shield360.triangle.caught")} = 'app') AS app,
			countIf(${ev("shield360.edge.rule")} = 'triangle.verdict' AND ${ev("shield360.triangle.caught")} = 'both') AS both,
			countIf(${ev("shield360.edge.rule")} IN {edgeRules:Array(String)}) AS edge
			FROM ${table} ARRAY JOIN Events.Timestamp AS ev_ts, Events.Name AS ev_name, Events.Attributes AS ev_attrs
			WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)
			AND has(Events.Name, 'shield360.edge.event') AND ev_name = 'shield360.edge.event'
			GROUP BY ev_name`,
		params: { start: Math.floor(window.start.getTime() / 1000), end: Math.ceil(window.end.getTime() / 1000), edgeRules: [...TRIANGLE_EDGE_RULES] },
	};
}

export type TriangleCaught = { edgeOnly: number; appOnly: number; both: number };

/** The query's one row as counts; "edge only" excludes requests the app also caught. */
export function triangleCaught(row: Record<string, unknown> | undefined): TriangleCaught | null {
	if (!row) return null;
	const n = (v: unknown) => {
		const x = Number(v);
		return Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0;
	};
	const both = n(row.both);
	return { edgeOnly: Math.max(0, n(row.edge) - both), appOnly: n(row.app), both };
}
