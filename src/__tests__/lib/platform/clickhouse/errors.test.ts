import { errorMessage, isMissingTable, isQueryLimitError } from "@/lib/platform/clickhouse/errors";

describe("isMissingTable", () => {
	// The message ClickHouse actually produces. Guards written against
	// "UNKNOWN_TABLE" never matched it, because that string only appears in the
	// error's `type` field — which is how a signed-up tenant with no telemetry
	// was shown a database error instead of an empty page.
	it("recognizes the message ClickHouse really sends", () => {
		const err = new Error(
			"Unknown table expression identifier 'otel_traces' in scope SELECT SpanId ..."
		);
		expect(isMissingTable(err)).toBe(true);
	});

	it("recognizes it from the structured fields", () => {
		expect(isMissingTable(Object.assign(new Error("boom"), { type: "UNKNOWN_TABLE" }))).toBe(
			true
		);
		expect(isMissingTable(Object.assign(new Error("boom"), { code: "60" }))).toBe(true);
	});

	it("recognizes the other phrasings", () => {
		expect(isMissingTable(new Error("Table x doesn't exist"))).toBe(true);
		expect(isMissingTable(new Error("relation does not exist"))).toBe(true);
	});

	it("does not swallow a real failure", () => {
		expect(isMissingTable(new Error("Connection refused"))).toBe(false);
		expect(isMissingTable(new Error("Memory limit exceeded"))).toBe(false);
		expect(isMissingTable(new Error("Not enough privileges"))).toBe(false);
	});

	it("copes with whatever it is handed", () => {
		expect(isMissingTable(null)).toBe(false);
		expect(isMissingTable(undefined)).toBe(false);
		expect(isMissingTable("Unknown table expression identifier")).toBe(true);
	});
});

describe("errorMessage", () => {
	// The bug this exists to prevent: `typeof err === "string" ? err : ""`
	// discarded the Error the ClickHouse client rejects with.
	it("keeps an Error's message", () => {
		expect(errorMessage(new Error("boom"))).toBe("boom");
	});

	it("passes a string through", () => {
		expect(errorMessage("boom")).toBe("boom");
	});

	it("returns empty for nothing, rather than 'undefined'", () => {
		expect(errorMessage(null)).toBe("");
		expect(errorMessage(undefined)).toBe("");
	});

	// runtime → adapter → client: the reason can sit two wrappers down.
	it("reads the whole cause chain, not one level of it", () => {
		const client = new Error("Unknown table expression identifier 'otel_traces' in scope SELECT 1");
		const adapter = new Error("ClickHouse query execution failed.", { cause: client });
		const runtime = new Error("Runtime execution failed.", { cause: adapter });
		expect(errorMessage(runtime)).toBe(
			"Runtime execution failed. ClickHouse query execution failed. Unknown table expression identifier 'otel_traces' in scope SELECT 1"
		);
	});

	it("includes a response body carried in details", () => {
		const err = Object.assign(new Error("Tempo request failed"), {
			details: { body: "parse error at line 1" },
		});
		expect(errorMessage(err)).toBe("Tempo request failed parse error at line 1");
	});
});

describe("isMissingTelemetryTable", () => {
	const { isMissingTelemetryTable } = jest.requireActual(
		"@/lib/platform/clickhouse/errors"
	);

	// The otel_* tables are created by the exporter on first write, so before
	// any telemetry arrives they are genuinely absent and reading them is empty.
	it.each([["otel_traces"], ["otel_logs"], ["otel_metrics"]])(
		"treats a missing %s as no telemetry yet",
		(table) => {
			const err = new Error(
				`Unknown table expression identifier 'shield360_t_abc.${table}' in scope SELECT ...`
			);
			expect(isMissingTelemetryTable(err)).toBe(true);
		}
	);

	// Everything else comes from a migration. A production deploy once came up
	// with 30 of 57 tables; swallowing that would have hidden it.
	it("does not excuse a missing application table", () => {
		const err = new Error(
			"Unknown table expression identifier 'shield360_prompts' in scope SELECT ..."
		);
		expect(isMissingTelemetryTable(err)).toBe(false);
	});

	it("does not excuse a real failure that happens to mention traces", () => {
		expect(isMissingTelemetryTable(new Error("Connection refused reading otel_traces"))).toBe(
			false
		);
	});
});

describe("errors that arrive wrapped", () => {
	const { errorMessage: msg, isMissingTelemetryTable: missing } = jest.requireActual(
		"@/lib/platform/clickhouse/errors"
	);

	// An adapter reports "ClickHouse query execution failed" and carries what
	// the server actually said underneath. Reading only the top of the chain
	// meant a missing otel_traces looked like a real failure.
	it("reads the detail an adapter carries", () => {
		const err = Object.assign(new Error("ClickHouse query execution failed."), {
			details: {
				body: "Unknown table expression identifier 'shield360_t_abc.otel_traces' in scope SELECT ...",
			},
		});
		expect(msg(err)).toMatch(/otel_traces/);
		expect(missing(err)).toBe(true);
	});

	it("reads a cause too", () => {
		const err = new Error("wrapped", {
			cause: new Error("Unknown table expression identifier 'x.otel_logs'"),
		});
		expect(missing(err)).toBe(true);
	});

	it("still refuses a wrapped failure that is genuinely broken", () => {
		const err = Object.assign(new Error("ClickHouse query execution failed."), {
			details: { body: "Memory limit exceeded" },
		});
		expect(missing(err)).toBe(false);
	});
});

// SHIELD: a read refused by a per-query cap is shown as "range too large".
describe("isQueryLimitError", () => {
	it("recognizes the rows cap as production reported it, through the adapter's wrapper", () => {
		const err = new Error("ClickHouse query execution failed.", {
			cause: new Error(
				"Limit for rows (controlled by 'max_rows_to_read' setting) exceeded, max rows: 10.00 million, current rows: 11.99 million"
			),
		});
		expect(isQueryLimitError(err)).toBe(true);
		expect(isQueryLimitError(errorMessage(err))).toBe(true);
	});

	it("recognizes the time, bytes and per-query memory caps, by name, code or prose", () => {
		expect(isQueryLimitError(Object.assign(new Error("boom"), { code: "158" }))).toBe(true);
		expect(isQueryLimitError(Object.assign(new Error("boom"), { code: 159 }))).toBe(true);
		expect(isQueryLimitError("Code: 159. DB::Exception: Timeout exceeded: elapsed 60.1 seconds, maximum: 60. (TIMEOUT_EXCEEDED)")).toBe(true);
		expect(isQueryLimitError("Limit for bytes to read exceeded. (TOO_MANY_BYTES)")).toBe(true);
		expect(isQueryLimitError("Memory limit (for query) exceeded: would use 9.31 GiB")).toBe(true);
	});

	it("leaves every other failure as it is", () => {
		expect(isQueryLimitError(null)).toBe(false);
		expect(isQueryLimitError(new Error("Connection refused"))).toBe(false);
		expect(isQueryLimitError(new Error("Unknown table expression identifier 'otel_traces'"))).toBe(false);
		// The server running out of memory overall is not the request's range.
		expect(isQueryLimitError(new Error("Memory limit (total) exceeded: would use 9.13 GiB"))).toBe(false);
		expect(isQueryLimitError(new Error("Syntax error: failed at position 8"))).toBe(false);
	});
});
