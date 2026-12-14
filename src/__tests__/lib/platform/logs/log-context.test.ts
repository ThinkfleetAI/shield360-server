import { buildLogContextQueries, logContextScopeOf, logStreamOf, toLogContext } from "@/lib/platform/logs/context";

// SHIELD: log explorer — surrounding lines.

const anchor = { at: "2026-11-02 12:00:05.000000000", service: "orders", lines: 2 };

it("binds every value, bounds both sides by time and limits each", () => {
	const q = buildLogContextQueries("otel_logs", { ...anchor, service: "x'; DROP", scope: { key: "k8s.pod.name", value: "pod'--" } });
	for (const side of [q.before, q.after]) {
		expect(side.sql).not.toMatch(/DROP|pod'/);
		expect(side.sql).toContain("TimestampTime");
		expect(side.params).toMatchObject({ service: "x'; DROP", scopeKey: "k8s.pod.name", scopeValue: "pod'--" });
	}
	expect(q.before.sql).toMatch(/DESC\nLIMIT 2$/);
	expect(q.after.sql).toMatch(/ASC\nLIMIT 3$/);
});

it("ignores a scope key off the list and clamps the line count", () => {
	const q = buildLogContextQueries("otel_logs", { ...anchor, lines: 5000, scope: { key: "user.email" as never, value: "a" } });
	expect(q.before.sql).not.toContain("scopeKey");
	expect(q.before.sql).toMatch(/LIMIT 100$/);
});

it("keeps to one stream of the place when asked, bound, and ignores anything else", () => {
	const q = buildLogContextQueries("otel_logs", { ...anchor, scope: { key: "k8s.pod.name", value: "p1" }, stream: "stderr" });
	expect(q.before.sql).toContain("LogAttributes['log.iostream'] = {stream:String}");
	expect(q.after.params).toMatchObject({ stream: "stderr" });
	const bad = buildLogContextQueries("otel_logs", { ...anchor, stream: "x' OR 1" as never });
	expect(bad.before.sql).not.toContain("{stream:String}");
	expect(bad.before.params).not.toHaveProperty("stream");
	expect(logStreamOf({ "log.iostream": "stdout" })).toBe("stdout");
	expect(logStreamOf({ "log.iostream": "other" })).toBeNull();
});

it("picks the most specific place a log names", () => {
	expect(logContextScopeOf({ "host.name": "h1", "k8s.pod.name": "p1" })).toEqual({ key: "k8s.pod.name", value: "p1" });
	expect(logContextScopeOf({ "host.name": "h1" })).toEqual({ key: "host.name", value: "h1" });
	expect(logContextScopeOf({})).toBeNull();
});

it("puts the earlier lines first, oldest first", () => {
	const lines = toLogContext([{ rowId: "2", Body: "b" }, { rowId: "1", Body: "a" }], [{ rowId: "3", Body: "c" }]);
	expect(lines.map((l) => l.Body)).toEqual(["a", "b", "c"]);
});

const CLICKHOUSE = process.env.CLICKHOUSE_TEST_URL;
(CLICKHOUSE ? it : it.skip)("runs on ClickHouse", async () => {
	const exec = async (sql: string, params: Record<string, unknown> = {}) => {
		const url = new URL(CLICKHOUSE!);
		url.searchParams.set("default_format", "JSON");
		for (const [k, v] of Object.entries(params)) url.searchParams.set(`param_${k}`, String(v));
		const res = await fetch(url, { method: "POST", body: sql });
		const text = await res.text();
		if (!res.ok) throw new Error(text);
		return text ? JSON.parse(text).data : [];
	};
	await exec("DROP TABLE IF EXISTS otel_logs");
	await exec(`CREATE TABLE otel_logs (Timestamp DateTime64(9), TimestampTime DateTime DEFAULT toDateTime(Timestamp), TraceId String, SpanId String, SeverityText LowCardinality(String), SeverityNumber UInt8, ServiceName LowCardinality(String), Body String, ResourceAttributes Map(LowCardinality(String), String)) ENGINE = MergeTree ORDER BY (ServiceName, TimestampTime)`);
	const row = (sec: string, service: string, body: string, pod = "p1") => `('2026-11-02 ${sec}', '', '', 'INFO', 9, '${service}', '${body}', {'k8s.pod.name':'${pod}'})`;
	await exec(`INSERT INTO otel_logs (Timestamp, TraceId, SpanId, SeverityText, SeverityNumber, ServiceName, Body, ResourceAttributes) VALUES
		${[row("10:00:00", "orders", "too early"), row("12:00:01", "orders", "one"), row("12:00:02", "orders", "two"), row("12:00:03", "orders", "three", "p2"),
		row("12:00:04", "orders", "four"), row("12:00:05", "orders", "anchor"), row("12:00:06", "orders", "six"), row("12:00:06", "billing", "other service"),
		row("12:00:07", "orders", "seven"), row("12:00:08", "orders", "eight")].join(",")}`);
	const read = async (a: Parameters<typeof buildLogContextQueries>[1]) => {
		const q = buildLogContextQueries("otel_logs", a);
		return toLogContext(await exec(q.before.sql, q.before.params), await exec(q.after.sql, q.after.params)).map((l) => l.Body);
	};
	expect(await read(anchor)).toEqual(["three", "four", "anchor", "six", "seven"]);
	expect(await read({ ...anchor, scope: { key: "k8s.pod.name", value: "p1" } })).toEqual(["two", "four", "anchor", "six", "seven"]);
	expect(await read({ ...anchor, lines: 50 })).not.toContain("too early");
});
