/** @jest-environment node */
import fs from "fs";
import path from "path";
import {
	bindFilterPlaceholders,
	validateWidgetSql,
	widgetQuerySettings,
	MAX_WIDGET_SQL_LENGTH,
} from "@/lib/platform/manage-dashboard/widget-sql-safety";
import { scannableSql } from "@/lib/platform/manage-dashboard/sql-lexer";
import { shield360QueryToClickHouseSql } from "@/lib/platform/manage-dashboard/widget-sql-bridge";
import * as messages from "@/constants/messages/en";

const rejects = (sql: string, error: string) =>
	expect(validateWidgetSql(sql)).toEqual({ valid: false, error });

describe("validateWidgetSql", () => {
	it("accepts ordinary dashboard SELECT and WITH queries", () => {
		for (const sql of [
			"SELECT count() FROM otel_traces",
			"SELECT count() FROM otel_traces;",
			"WITH parseDateTimeBestEffort({shield360_f0:String}) AS start_time SELECT count() FROM otel_traces WHERE Timestamp >= start_time",
			"SELECT SpanAttributes['gen_ai.system'] AS s, ServiceName FROM otel_traces WHERE ServiceName = 'drop-table-service' GROUP BY s, ServiceName",
			"SELECT extract(YEAR FROM toDate(Timestamp)) AS y FROM otel_traces",
			"SELECT trim(BOTH ' ' FROM ServiceName) FROM otel_traces",
			"SELECT k FROM otel_traces ARRAY JOIN arrayZip(mapKeys(SpanAttributes), mapValues(SpanAttributes)) AS k",
			"SELECT formatDateTime(Timestamp, '%F') AS d, format('{}-{}', a, b) AS f FROM otel_traces",
			"SELECT a FROM otel_traces -- SETTINGS in a comment is not code\nLIMIT 10",
		]) {
			expect({ sql, result: validateWidgetSql(sql) }).toEqual({ sql, result: { valid: true } });
		}
	});

	it("refuses table functions the old blocklist missed", () => {
		for (const sql of [
			"SELECT * FROM remoteSecure('h:9440', db.t, 'u', 'p')",
			"SELECT * FROM cluster('c', db.t)",
			"SELECT * FROM postgresql('h:5432', 'db', 't', 'u', 'p')",
			"SELECT * FROM executable('x.sh', 'TSV', 'a String')",
			"SELECT count() FROM zeros(1000000000000)",
			"SELECT * FROM merge('other_db', '.*')",
			"SELECT count() FROM numbers(1e15)",
			"SELECT count() FROM numbers_mt/**/(1e15)",
			"SELECT count() FROM \"numbers\"(1e15)",
			"SELECT * FROM s3Cluster('c', 'https://x')",
			"SELECT * FROM otel_traces WHERE x IN (SELECT number FROM numbers(10))",
			"SELECT * FROM somethingNew(1)",
			"SELECT * FROM otel_traces JOIN view(SELECT 1) AS v ON 1",
		]) {
			expect({ sql, result: validateWidgetSql(sql) }).toEqual({
				sql,
				result: { valid: false, error: messages.WIDGET_QUERY_DISALLOWED_FUNCTIONS },
			});
		}
	});

	it("sees system tables through quoted identifiers and comments", () => {
		rejects('SELECT * FROM "system".query_log', messages.WIDGET_QUERY_SYSTEM_TABLES);
		rejects("SELECT * FROM `system`.`users`", messages.WIDGET_QUERY_SYSTEM_TABLES);
		rejects("SELECT * FROM system/**/.tables", messages.WIDGET_QUERY_SYSTEM_TABLES);
		rejects('SELECT * FROM "INFORMATION_SCHEMA".tables', messages.WIDGET_QUERY_INFORMATION_SCHEMA);
	});

	it("refuses SETTINGS clauses, FORMAT and more than one statement", () => {
		rejects(
			"SELECT count() FROM otel_traces SETTINGS max_execution_time=0, max_memory_usage=0",
			messages.WIDGET_QUERY_SETTINGS_NOT_ALLOWED
		);
		rejects("SELECT 1 FORMAT TabSeparated", messages.WIDGET_QUERY_FORMAT_NOT_ALLOWED);
		rejects("SELECT 1; SELECT 2", messages.WIDGET_QUERY_MULTIPLE_STATEMENTS);
		rejects("SELECT 1 /* x */; DROP TABLE otel_traces", messages.WIDGET_QUERY_MULTIPLE_STATEMENTS);
	});

	it("refuses anything that is not a read", () => {
		rejects("DROP TABLE otel_traces", messages.WIDGET_QUERY_ONLY_SELECT);
		rejects("/* SELECT */ ALTER TABLE otel_traces DELETE WHERE 1", messages.WIDGET_QUERY_ONLY_SELECT);
		rejects("WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x", messages.WIDGET_QUERY_DISALLOWED_OPERATIONS);
		rejects("SELECT * FROM otel_traces INTO OUTFILE 'x'", messages.WIDGET_QUERY_DISALLOWED_OPERATIONS);
	});

	it("refuses what the lexer cannot reason about", () => {
		rejects("SELECT 'unterminated", messages.WIDGET_QUERY_UNTERMINATED);
		rejects("SELECT 1 /* open", messages.WIDGET_QUERY_UNTERMINATED);
		rejects("SELECT $$x$$ AS a", messages.WIDGET_QUERY_UNSUPPORTED_SYNTAX);
		// A heredoc that would hide code behind a quote this lexer would see.
		expect(validateWidgetSql("SELECT $$ ' $$ AS a, count() FROM t WHERE '$$' = ''").valid).toBe(false);
		rejects(`SELECT '${"x".repeat(MAX_WIDGET_SQL_LENGTH)}'`, messages.WIDGET_QUERY_TOO_LONG);
	});

	it("accepts the SQL the structured builder generates", () => {
		for (const mode of ["aggregate", "timeseries", "list"] as const) {
			const sql = shield360QueryToClickHouseSql({ signal: "traces" } as never, mode);
			const bound = bindFilterPlaceholders(sql, {
				timeLimit: { start: "2026-07-01", end: "2026-07-02" },
			});
			expect(bound.err).toBeUndefined();
			expect(validateWidgetSql(bound.query as string)).toEqual({ valid: true });
		}
	});
});

describe("bindFilterPlaceholders", () => {
	it("binds a filter value that would have closed its literal", () => {
		const payload =
			"x') AS s, (SELECT count() FROM numbers(1e12)) AS b, parseDateTimeBestEffort('x";
		const bound = bindFilterPlaceholders(
			"WITH parseDateTimeBestEffort('{{filter.timeLimit.start}}') AS start_time SELECT count() FROM otel_traces WHERE Timestamp >= start_time",
			{ timeLimit: { start: payload } }
		);
		expect(bound).toEqual({
			query:
				"WITH parseDateTimeBestEffort({shield360_f0:String}) AS start_time SELECT count() FROM otel_traces WHERE Timestamp >= start_time",
			params: { shield360_f0: payload },
		});
		expect(validateWidgetSql(bound.query as string)).toEqual({ valid: true });
	});

	it("escapes a value placed inside a longer literal so it stays in it", () => {
		const bound = bindFilterPlaceholders(
			"SELECT 1 FROM otel_traces WHERE SpanName LIKE '%{{filter.q}}%'",
			{ q: "a\\' OR 1=1) FROM numbers(1e12) --" }
		);
		expect(bound.params).toEqual({});
		// One literal, and nothing of the value outside it.
		expect(scannableSql(bound.query as string).code).toBe(
			"SELECT 1 FROM otel_traces WHERE SpanName LIKE ''"
		);
	});

	it("types values used where code goes", () => {
		const bound = bindFilterPlaceholders(
			"SELECT 1 FROM t WHERE n > {{filter.n}} AND r < {{filter.r}} AND b = {{filter.b}} AND x IN {{filter.list}} LIMIT {{filter.limit}}{{filter.missing}}",
			{ n: 5, r: 0.5, b: true, list: ["a", "b"], limit: 10 }
		);
		expect(bound).toEqual({
			query:
				"SELECT 1 FROM t WHERE n > {shield360_f0:Int64} AND r < {shield360_f1:Float64} AND b = {shield360_f2:Bool} AND x IN {shield360_f3:Array(String)} LIMIT {shield360_f4:Int64}",
			params: {
				shield360_f0: 5,
				shield360_f1: 0.5,
				shield360_f2: true,
				shield360_f3: ["a", "b"],
				shield360_f4: 10,
			},
		});
	});

	it("refuses placeholders inside quoted identifiers and leaves comments alone", () => {
		expect(bindFilterPlaceholders('SELECT "{{filter.col}}" FROM t', { col: "x" })).toEqual({
			err: messages.WIDGET_FILTER_IN_IDENTIFIER,
		});
		expect(bindFilterPlaceholders("SELECT 1 -- {{filter.x}}\n", { x: "y" })).toEqual({
			query: "SELECT 1 -- {{filter.x}}\n",
			params: {},
		});
	});
});

describe("seeded dashboard widgets", () => {
	const seedDir = path.join(__dirname, "../../../../clickhouse/seed-data");
	const widgets = fs
		.readdirSync(seedDir)
		.filter((file) => file.endsWith(".json"))
		.flatMap((file) => {
			const layout = JSON.parse(fs.readFileSync(path.join(seedDir, file), "utf8"));
			return Object.values(layout.widgets || {}).map((widget) => ({
				file,
				widget: widget as { id: string; config?: { query?: string } },
			}));
		})
		.filter(({ widget }) => typeof widget.config?.query === "string" && widget.config.query.trim());

	it("has seeded SQL widgets to check", () => {
		expect(widgets.length).toBeGreaterThan(20);
	});

	it.each(widgets.map(({ file, widget }) => [`${file} ${widget.id}`, widget.config!.query!]))(
		"%s binds and validates with and without optional filters",
		async (_name, query) => {
			const filters = [
				{ timeLimit: { start: "2026-07-01T00:00:00.000Z", end: "2026-07-02T00:00:00.000Z" } },
				{
					timeLimit: { start: "2026-07-01T00:00:00.000Z", end: "2026-07-02T00:00:00.000Z" },
					vendor: "cursor",
					user: "o'brien@example.com",
				},
			];
			// Section expansion is widget.ts's; mimic it the simple way here.
			for (const filter of filters) {
				const expanded = query.replace(
					/\{\{([#^])filter\.([a-zA-Z0-9_.]+)\}\}([\s\S]*?)\{\{\/filter\.\2\}\}/g,
					(_m, kind: string, key: string, body: string) => {
						const set = Boolean((filter as Record<string, unknown>)[key]);
						return (kind === "#") === set ? body : "";
					}
				);
				const bound = bindFilterPlaceholders(expanded, filter);
				expect(bound.err).toBeUndefined();
				expect(bound.query).not.toMatch(/\{\{/);
				expect(bound.query).not.toContain("o'brien");
				expect(validateWidgetSql(bound.query as string)).toEqual({ valid: true });
			}
		}
	);
});

describe("widgetQuerySettings", () => {
	it("is read-only and bounded in time, rows and memory", () => {
		expect(widgetQuerySettings({})).toEqual({
			readonly: "1",
			max_execution_time: 60,
			max_rows_to_read: "10000000",
			read_overflow_mode: "throw",
			max_result_rows: "100000",
			result_overflow_mode: "throw",
			max_memory_usage: "2000000000",
			cancel_http_readonly_queries_on_client_close: 1,
		});
	});

	it("follows the OpenPlait limits when they are configured", () => {
		const settings = widgetQuerySettings({
			OPENPLAIT_CLICKHOUSE_QUERY_TIMEOUT_MS: "30000",
			OPENPLAIT_CLICKHOUSE_MAX_ROWS_TO_READ: "500",
			SHIELD360_WIDGET_QUERY_MAX_MEMORY_BYTES: "nonsense",
		});
		expect(settings).toMatchObject({
			max_execution_time: 30,
			max_rows_to_read: "500",
			max_memory_usage: "2000000000",
		});
	});
});
