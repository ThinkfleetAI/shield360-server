import { CONTENT_STORAGE_ENV, contentStorageAllowedByDeployment } from "@/lib/platform/retention/content-policy";
import {
	CONTENT_TABLES,
	CONTENT_WITHHELD,
	isMetadataString,
	readsContentTable,
	STORED_CELL_MAX_CHARS,
	STORED_RESULT_MAX_BYTES,
	STORED_RESULT_MAX_ROWS,
	isContentName,
	prepareMessageForStorage,
	prepareRowsForStorage,
	storedQueryResultFromJson,
} from "@/lib/platform/retention/content-fields";

const KEY = "sk-proj-abcdefghijklmnopqrstuvwxyz0123";
/** A query over a metadata-only table: content is recognised by name. */
const META = "SELECT * FROM shield360_collector_usage";

describe("contentStorageAllowedByDeployment", () => {
	it("is off unless the deployment flag says true", () => {
		expect(contentStorageAllowedByDeployment({})).toBe(false);
		expect(contentStorageAllowedByDeployment({ [CONTENT_STORAGE_ENV]: "1" })).toBe(false);
		expect(contentStorageAllowedByDeployment({ [CONTENT_STORAGE_ENV]: " TRUE " })).toBe(true);
	});
});

describe("isContentName", () => {
	it.each([
		"prompt",
		"Body",
		"StatusMessage",
		"gen_ai.input.messages",
		"gen_ai.completion",
		"SpanAttributes['gen_ai.prompt']",
		"tool_result",
		"db.statement",
		"query_text",
		"user_prompt",
	])("treats %s as content", (name) => expect(isContentName(name)).toBe(true));

	it.each(["prompt_tokens", "gen_ai.usage.input_tokens", "message_count", "query_id", "input_cost", "TraceId", "SpanName", "model", "Timestamp"])(
		"keeps %s, which is about content but is not it",
		(name) => expect(isContentName(name)).toBe(false)
	);
});

describe("prepareRowsForStorage", () => {
	const rows = [
		{
			TraceId: "t1",
			prompt_tokens: "120",
			"gen_ai.prompt": "my SSN is 123-45-6789",
			SpanAttributes: {
				"gen_ai.request.model": "gpt-4o",
				"gen_ai.input.messages": "[{\"role\":\"user\",\"content\":\"secret plans\"}]",
				"gen_ai.usage.input_tokens": "120",
			},
			Events: [{ "Events.Attributes": { "gen_ai.completion": "here are the plans" } }],
			span_attributes: JSON.stringify({ "gen_ai.prompt": "json-string prompt", "service.name": "api" }),
		},
	];

	it("withholds content columns and attribute keys when content may not be stored", () => {
		const stored = prepareRowsForStorage(rows, { storeContent: false, sql: META });
		expect(stored.contentWithheld).toBe(true);
		const [row] = stored.rows as any[];
		expect(row.TraceId).toBe("t1");
		expect(row.prompt_tokens).toBe("120");
		expect(row["gen_ai.prompt"]).toBe(CONTENT_WITHHELD);
		expect(row.SpanAttributes["gen_ai.request.model"]).toBe("gpt-4o");
		expect(row.SpanAttributes["gen_ai.usage.input_tokens"]).toBe("120");
		expect(row.SpanAttributes["gen_ai.input.messages"]).toBe(CONTENT_WITHHELD);
		expect(row.Events[0]["Events.Attributes"]["gen_ai.completion"]).toBe(CONTENT_WITHHELD);
		expect(JSON.parse(row.span_attributes)).toEqual({ "gen_ai.prompt": CONTENT_WITHHELD, "service.name": "api" });
		const text = JSON.stringify(stored);
		for (const leaked of ["123-45-6789", "secret plans", "here are the plans", "json-string prompt"]) {
			expect(text).not.toContain(leaked);
		}
		expect(stored.withheldFields).toEqual(
			expect.arrayContaining(["gen_ai.prompt", "SpanAttributes.gen_ai.input.messages"])
		);
	});

	it("keeps content when the policy allows it, still scrubbing secrets", () => {
		const stored = prepareRowsForStorage([{ ...rows[0], note: `token ${KEY}` }], { storeContent: true });
		const [row] = stored.rows as any[];
		expect(stored.contentWithheld).toBe(false);
		expect(row["gen_ai.prompt"]).toBe("my SSN is 123-45-6789");
		expect(row.SpanAttributes["gen_ai.input.messages"]).toContain("secret plans");
		expect(row.note).not.toContain(KEY);
		expect(row.note).toContain("[REDACTED]");
	});

	it("caps rows, bytes and cell length", () => {
		const many = Array.from({ length: STORED_RESULT_MAX_ROWS + 50 }, (_, i) => ({ i }));
		const byRows = prepareRowsForStorage(many, { storeContent: true });
		expect(byRows.rows).toHaveLength(STORED_RESULT_MAX_ROWS);
		expect(byRows.truncated).toBe(true);
		expect(byRows.totalRows).toBe(STORED_RESULT_MAX_ROWS + 50);

		const wide = Array.from({ length: 80 }, () => ({ label: "x".repeat(STORED_CELL_MAX_CHARS * 2) }));
		const byBytes = prepareRowsForStorage(wide, { storeContent: true });
		expect(Buffer.byteLength(JSON.stringify(byBytes.rows))).toBeLessThanOrEqual(STORED_RESULT_MAX_BYTES);
		expect(byBytes.truncated).toBe(true);
		expect((byBytes.rows[0] as any).label.length).toBeLessThanOrEqual(STORED_CELL_MAX_CHARS + 1);
	});

	it("treats a metadata-only table query by name, leaving other text alone", () => {
		const stored = prepareRowsForStorage([{ label: "Engineering team", user_name: "ana lima", prompt: "hi there" }], {
			storeContent: false,
			sql: META,
		});
		expect(stored.mode).toBe("names");
		expect(stored.rows).toEqual([{ label: "Engineering team", user_name: "ana lima", prompt: CONTENT_WITHHELD }]);
	});

	it("keeps nothing it cannot read", () => {
		expect(JSON.parse(storedQueryResultFromJson("not json", { storeContent: false })).rows).toEqual([]);
		expect(storedQueryResultFromJson("", { storeContent: false })).toBe("");
	});
});

describe("prepareMessageForStorage", () => {
	const message = [
		`Here is your key: ${KEY}`,
		"```sql\nSELECT SpanAttributes['gen_ai.prompt'] AS p, prompt_tokens FROM otel_traces\n```",
		"```query-result\n" + JSON.stringify([{ "SpanAttributes['gen_ai.prompt']": "the raw prompt", prompt_tokens: 5 }]) + "\n```",
	].join("\n");

	it("scrubs secrets and withholds content inside query-result blocks", () => {
		const stored = prepareMessageForStorage(message, { storeContent: false });
		expect(stored).not.toContain(KEY);
		expect(stored).not.toContain("the raw prompt");
		const block = /```query-result\n([\s\S]*?)\n```/.exec(stored)![1];
		expect(JSON.parse(block)).toEqual([{ "SpanAttributes['gen_ai.prompt']": CONTENT_WITHHELD, prompt_tokens: 5 }]);
		// The SQL the person asked about is kept.
		expect(stored).toContain("SELECT SpanAttributes['gen_ai.prompt'] AS p");
	});

	it("keeps query-result content when allowed, still without secrets", () => {
		const stored = prepareMessageForStorage(message, { storeContent: true });
		expect(stored).toContain("the raw prompt");
		expect(stored).not.toContain(KEY);
	});

	it("leaves plain text without secrets as it is", () => {
		expect(prepareMessageForStorage("How many traces failed today?", { storeContent: false })).toBe("How many traces failed today?");
	});
});

describe("allowlist for queries over content tables", () => {
	const SQL = "SELECT TraceId, Body AS b, SpanAttributes AS sa, LogAttributes AS la FROM otel_logs JOIN otel_traces USING TraceId";
	const row = {
		TraceId: "4bf92f3577b34da6a3ce929d0e0e4736",
		span_id: "00f067aa0ba902b7",
		b: "the customer said: my card is 4111 1111 1111 1111",
		sa: { "gen_ai.request.model": "gpt-4o" },
		la: { "log.file": "x" },
		attrs_json: JSON.stringify({ k: "v" }),
		tags: ["a", "b"],
		model: "claude-sonnet-4.5",
		service: "checkout-api",
		status: "STATUS_CODE_ERROR",
		Timestamp: "2026-10-01 12:00:00.123456789",
		day: "2026-10-01",
		tokens: 120,
		tokens_str: "120",
		cost: 0.0042,
		ok: true,
		nothing: null,
		short_text: "hello world",
		long_word: "x".repeat(65),
	};

	it("withholds aliased Body, SpanAttributes and LogAttributes, and any text, whatever the column is called", () => {
		const stored = prepareRowsForStorage([row], { storeContent: false, sql: SQL });
		expect(stored.mode).toBe("allowlist");
		const [kept] = stored.rows as any[];
		for (const col of ["b", "sa", "la", "attrs_json", "tags", "short_text", "long_word"]) {
			expect(kept[col]).toBe(CONTENT_WITHHELD);
		}
		expect(JSON.stringify(stored)).not.toContain("4111");
		expect(stored.withheldFields).toEqual(expect.arrayContaining(["b", "sa", "la"]));
	});

	it("keeps ids, model and service names, enums, numbers, booleans and timestamps", () => {
		const [kept] = prepareRowsForStorage([row], { storeContent: false, sql: SQL }).rows as any[];
		for (const col of ["TraceId", "span_id", "model", "service", "status", "Timestamp", "day", "tokens", "tokens_str", "cost", "ok", "nothing"]) {
			expect(kept[col]).toEqual((row as any)[col]);
		}
	});

	it("applies whenever the SQL names a content table, or is unknown", () => {
		for (const table of CONTENT_TABLES) expect(readsContentTable(`select count() from ${table} where 1`)).toBe(true);
		expect(readsContentTable("SELECT * FROM default.OTEL_TRACES")).toBe(true);
		expect(readsContentTable(undefined)).toBe(true);
		expect(readsContentTable(META)).toBe(false);
		expect(readsContentTable("SELECT * FROM otel_traces_rollup_daily")).toBe(false);
		expect(prepareRowsForStorage([{ b: "free text" }], { storeContent: false }).rows).toEqual([{ b: CONTENT_WITHHELD }]);
	});

	it("does not apply when content may be stored", () => {
		const stored = prepareRowsForStorage([row], { storeContent: true, sql: SQL });
		expect(stored.mode).toBe("full");
		expect((stored.rows[0] as any).b).toContain("4111");
	});

	it("recognizes metadata shapes", () => {
		expect(isMetadataString("gpt-4o-mini")).toBe(true);
		expect(isMetadataString("us-east-2")).toBe(true);
		expect(isMetadataString("2026-10-01T12:00:00Z")).toBe(true);
		expect(isMetadataString("two words")).toBe(false);
		expect(isMetadataString("{\"a\":1}")).toBe(false);
	});

	it("pairs each query-result block in a message with the SQL before it", () => {
		const message = [
			"```sql\nSELECT label FROM shield360_collector_usage\n```",
			"```query-result\n" + JSON.stringify([{ label: "Engineering team" }]) + "\n```",
			"```sql\nSELECT Body AS b FROM otel_logs\n```",
			"```query-result\n" + JSON.stringify([{ b: "Engineering team" }]) + "\n```",
		].join("\n");
		const stored = prepareMessageForStorage(message, { storeContent: false });
		const blocks = Array.from(stored.matchAll(/```query-result\n([\s\S]*?)\n```/g)).map((m) => JSON.parse(m[1]));
		expect(blocks).toEqual([[{ label: "Engineering team" }], [{ b: CONTENT_WITHHELD }]]);
	});
});
