import { lexClickHouseSql, quotedContent } from "./sql-lexer";

// SHIELD: dashboards as code — what a widget's SQL means outside Shield360.
//
// Perses's ClickHouse plugin (perses/plugins clickhouse, ClickHouseTimeSeriesQuery)
// fills `{start}` and `{end}` with the panel's time range; Shield360 widgets
// read `{{filter.timeLimit.start}}` and `{{filter.timeLimit.end}}`. Both sit in
// a string literal that parseDateTimeBestEffort reads, so the swap keeps the
// query's meaning. `$name` variables are written the same way in both.
//
// outputColumns names the columns the outermost SELECT returns, so an imported
// chart knows which ones to draw. It reads the statement with the dashboard
// SQL lexer (literals and comments are never mistaken for code) and answers
// null rather than guess when a column has no plain name.

const TO_PERSES: [RegExp, string][] = [
	[/\{\{\{?\s*filter\.timeLimit\.start\s*\}?\}\}/g, "{start}"],
	[/\{\{\{?\s*filter\.timeLimit\.end\s*\}?\}\}/g, "{end}"],
];

/** Widget SQL as Perses ClickHouse SQL, and the Shield360 placeholders Perses cannot fill. */
export function toPersesSql(sql: string): { sql: string; unfilled: string[] } {
	let out = sql;
	for (const [pattern, value] of TO_PERSES) out = out.replace(pattern, value);
	const unfilled = Array.from(new Set(Array.from(out.matchAll(/\{\{\{?\s*(filter\.[a-zA-Z0-9_.]+)\s*\}?\}\}/g), (m) => m[1])));
	return { sql: out, unfilled };
}

/** Perses ClickHouse SQL as widget SQL, and the Perses variables Shield360 will not fill. */
export function fromPersesSql(sql: string, knownVariables: Set<string>): { sql: string; unfilled: string[] } {
	const out = sql.replace(/\{start\}/g, "{{filter.timeLimit.start}}").replace(/\{end\}/g, "{{filter.timeLimit.end}}");
	const { segments } = lexClickHouseSql(out);
	const names = new Set<string>();
	for (const s of segments) {
		if (s.kind === "comment") continue;
		for (const m of Array.from(s.text.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g))) if (!knownVariables.has(m[1])) names.add(m[1]);
	}
	return { sql: out, unfilled: Array.from(names) };
}

/**
 * The SQL with Shield360's optional `{{#filter.x}}…{{/filter.x}}` section tags
 * removed and their content kept: what the statement is at its widest. The
 * tags hold a `#`, which the lexer would read as a comment.
 */
export const withoutSectionTags = (sql: string) => sql.replace(/\{\{[#^/]\s*filter\.[a-zA-Z0-9_.]+\s*\}\}/g, "");

const MARK = "\u0001";
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The names of the columns the outermost SELECT returns, or null when one has no plain name. */
export function outputColumns(sql: string): string[] | null {
	const { segments, error } = lexClickHouseSql(withoutSectionTags(sql));
	if (error) return null;
	// Literals and quoted identifiers become one marked token each; comments become a space.
	const masked = segments.map((s, i) => (s.kind === "code" ? s.text : s.kind === "comment" ? " " : `${MARK}${i}${MARK}`)).join("");
	const depthAt: number[] = [];
	let depth = 0;
	for (const c of masked) {
		if (c === "(") depth++;
		depthAt.push(depth);
		if (c === ")") depth = Math.max(0, depth - 1);
	}
	const topLevel = (re: RegExp, from: number) => {
		re.lastIndex = from;
		for (let m = re.exec(masked); m; m = re.exec(masked)) if (depthAt[m.index] === 0) return m;
		return null;
	};
	const select = topLevel(/\bSELECT\b/gi, 0);
	if (!select) return null;
	const start = select.index + select[0].length;
	const from = topLevel(/\b(?:FROM|UNION|ORDER\s+BY|GROUP\s+BY|LIMIT|WHERE)\b/gi, start);
	let list = masked.slice(start, from ? from.index : masked.length).trim();
	list = list.replace(/^DISTINCT\b/i, "").trim();
	const parts: string[] = [];
	let current = "";
	let d = 0;
	for (const c of list) {
		if (c === "(") d++;
		if (c === ")") d--;
		if (c === "," && d === 0) {
			parts.push(current.trim());
			current = "";
		} else current += c;
	}
	parts.push(current.trim());
	const quoted = (token: string): string | null => {
		const m = new RegExp(`^${MARK}(\\d+)${MARK}$`).exec(token);
		if (!m) return IDENT.test(token) ? token : null;
		const seg = segments[Number(m[1])];
		return seg && (seg.kind === "double" || seg.kind === "backtick") ? quotedContent(seg) : null;
	};
	const names: string[] = [];
	for (const part of parts) {
		if (!part || part === "*") return null;
		const alias = new RegExp(`\\bAS\\s+((?:${MARK}\\d+${MARK})|[A-Za-z_][A-Za-z0-9_]*)\\s*$`, "i").exec(part);
		const name = alias ? quoted(alias[1]) : /^[A-Za-z_][A-Za-z0-9_.]*$/.test(part) ? part.split(".").pop()! : quoted(part);
		if (!name) return null;
		names.push(name);
	}
	return names.length ? names : null;
}
