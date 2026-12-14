import { costOfCodeQuerySettings, isReportLimitError, mapLimited } from "@/lib/platform/cost-of-code/limits";

describe("costOfCodeQuerySettings", () => {
	it("uses the widget memory cap with its own rows, time and threads, all configurable", () => {
		// A month of a busy organisation's traces is far past a widget's 10 million rows.
		expect(costOfCodeQuerySettings({})).toEqual(
			expect.objectContaining({ readonly: "1", max_rows_to_read: "500000000", max_execution_time: 120, max_memory_usage: "2000000000", max_threads: 4 })
		);
		expect(
			costOfCodeQuerySettings({ SHIELD360_COST_OF_CODE_MAX_ROWS_TO_READ: "1000", SHIELD360_COST_OF_CODE_MAX_EXECUTION_SECONDS: "30" })
		).toEqual(expect.objectContaining({ max_rows_to_read: "1000", max_execution_time: 30 }));
		expect(costOfCodeQuerySettings({ SHIELD360_COST_OF_CODE_MAX_THREADS: "2", SHIELD360_WIDGET_QUERY_MAX_MEMORY_BYTES: "1000" })).toEqual(
			expect.objectContaining({ max_threads: 2, max_memory_usage: "1000" })
		);
		expect(costOfCodeQuerySettings({ SHIELD360_COST_OF_CODE_MAX_THREADS: "-1" })).toEqual(expect.objectContaining({ max_threads: 4 }));
	});
});

describe("mapLimited", () => {
	it("keeps order and the concurrency bound", async () => {
		let inFlight = 0;
		let peak = 0;
		const out = await mapLimited([5, 1, 3, 2], 2, async (n) => {
			inFlight += 1;
			peak = Math.max(peak, inFlight);
			await new Promise((resolve) => setTimeout(resolve, n));
			inFlight -= 1;
			return n * 10;
		});
		expect(out).toEqual([50, 10, 30, 20]);
		expect(peak).toBe(2);
	});

	it("handles an empty list and stops on abort", async () => {
		await expect(mapLimited([], 2, async () => 1)).resolves.toEqual([]);
		const controller = new AbortController();
		const fn = jest.fn(async () => controller.abort());
		await expect(mapLimited([1, 2, 3, 4], 1, fn, controller.signal)).rejects.toThrow();
		expect(fn).toHaveBeenCalledTimes(1);
	});
});

describe("isReportLimitError", () => {
	it.each([
		"Limit for rows (controlled by 'max_rows_to_read' setting) exceeded, max rows: 500.00 million, current rows: 501.00 million",
		"Timeout exceeded: elapsed 120.1 seconds, maximum: 120",
		"Memory limit (for query) exceeded: would use 2.01 GiB",
		"Timeout error.",
		"Code: 158. DB::Exception: something (TOO_MANY_ROWS)",
	])("reads %s as a limit", (message) => {
		expect(isReportLimitError(new Error(message))).toBe(true);
	});

	it("leaves other failures alone", () => {
		expect(isReportLimitError(new Error("Unknown identifier 'foo'"))).toBe(false);
		expect(isReportLimitError("Code: 47 Missing columns")).toBe(false);
	});
});
