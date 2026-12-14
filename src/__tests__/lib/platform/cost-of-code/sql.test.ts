import { assertTableRef, codePathsSql, LLM_SPAN_WHERE, redundantSql, retriesSql, totalsSql, versionsSql } from "@/lib/platform/cost-of-code/sql";

const TABLE = "tenant_db.otel_traces";
const all = () => [codePathsSql(TABLE), totalsSql(TABLE), retriesSql(TABLE), redundantSql(TABLE, 50, 300), versionsSql(TABLE)];

describe("cost-of-code SQL", () => {
	it("binds the window, midpoint and service as parameters, never as literals", () => {
		for (const sql of all()) {
			expect(sql).toContain("{start:String}");
			expect(sql).toContain("{end:String}");
			expect(sql).toContain("{service:String}");
			// No date literal or quoted service value ever reaches the text.
			expect(sql).not.toMatch(/'\d{4}-\d{2}-\d{2}/);
		}
		expect(codePathsSql(TABLE)).toContain("{mid:String}");
	});

	it("only ever names the tenant's own traces table", () => {
		for (const sql of all()) {
			const tables = Array.from(sql.matchAll(/\bFROM\s+([A-Za-z0-9_.`]+)/g)).map((m) => m[1]);
			for (const table of tables) expect([TABLE, "llm", "groups"]).toContain(table);
		}
	});

	it("groups builds by service and version, reading build attributes from the resource first", () => {
		const sql = versionsSql(TABLE, 99999);
		expect(sql).toContain("GROUP BY service, version");
		expect(sql).toContain("LIMIT 20 BY service");
		expect(sql).toContain("LIMIT 2000");
		expect(sql).toContain("ResourceAttributes['vcs.ref.head.revision']");
		expect(sql).toContain("ResourceAttributes['vcs.repository.url.full']");
		expect(sql).toContain("uniqExact(llm.TraceId) AS requests");
		expect(() => versionsSql("db.t; DROP TABLE x")).toThrow();
	});

	it("refuses a table reference that is not a plain db.table", () => {
		expect(assertTableRef("db.otel_traces")).toBe("db.otel_traces");
		expect(assertTableRef("otel_traces")).toBe("otel_traces");
		expect(assertTableRef("`tenant_db`.`otel_traces`")).toBe("`tenant_db`.`otel_traces`");
		for (const bad of ["db.t; DROP TABLE x", "db.t WHERE 1=1", "url('http://x')", "db.t--", "a.b.c", ""]) {
			expect(() => assertTableRef(bad)).toThrow();
			expect(() => codePathsSql(bad)).toThrow();
		}
	});

	it("leaves coding-agent hook telemetry, vector stores and embeddings out", () => {
		expect(LLM_SPAN_WHERE).toContain("coding_agent.session.id");
		expect(LLM_SPAN_WHERE).toContain("NOT startsWith(SpanName, 'coding_agent.')");
		expect(LLM_SPAN_WHERE).toContain("'embeddings'");
		expect(LLM_SPAN_WHERE).toContain("'vectordb'");
	});

	it("clamps numeric knobs to integers in range", () => {
		expect(codePathsSql(TABLE, 99999)).toMatch(/LIMIT 5000\s*$/);
		expect(codePathsSql(TABLE, -4)).toMatch(/LIMIT 1\s*$/);
		const sql = redundantSql(TABLE, 12.7, 0);
		expect(sql).toContain("input_tokens >= 12");
		expect(sql).toContain("<= 1");
	});

	it("finds the request a call served from the trace's root span", () => {
		const sql = codePathsSql(TABLE);
		expect(sql).toContain("ParentSpanId = ''");
		expect(sql).toContain("SpanAttributes['http.route']");
		expect(sql).toContain("LEFT JOIN roots");
	});
});

describe("model-span filter and the attribute-key index", () => {
	it("narrows by mapContains on the model keys, so the bloom-filter index on mapKeys(SpanAttributes) can skip granules", () => {
		expect(LLM_SPAN_WHERE).toContain("mapContains(SpanAttributes, 'gen_ai.request.model')");
		expect(LLM_SPAN_WHERE).toContain("mapContains(SpanAttributes, 'gen_ai.response.model')");
		// The hint narrows; the exact test still applies.
		expect(LLM_SPAN_WHERE).toMatch(/notEmpty\(multiIf\(/);
	});
});
