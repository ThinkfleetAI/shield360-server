jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));

import { feedbackForTrace, feedbackQueries, feedbackSummary, feedbackWindow, type FeedbackReader } from "@/lib/platform/feedback/read";

// SHIELD: user feedback — the reads name the tenant and bind every value.

const NOW = new Date("2026-10-29T12:00:00Z");
const HOSTILE = "x' OR 1=1 --";

describe("feedback queries", () => {
	it("scope every read to the tenant and bind the application", () => {
		const queries = feedbackQueries("cfg_a", feedbackWindow(30, NOW), HOSTILE, "otel_traces");
		for (const [name, q] of Object.entries(queries)) {
			const tenant = /database_config_id = \{(p\d+):String\}/.exec(q.sql);
			expect(tenant).toBeTruthy();
			expect(q.params[tenant![1]]).toBe("cfg_a");
			expect(q.sql).not.toContain(HOSTILE);
			if (name !== "apps") expect(Object.values(q.params)).toContain(HOSTILE);
			if (name !== "totals") expect(q.sql).toMatch(/LIMIT \d+/);
		}
		expect(queries.byVariant.sql).toContain("startsWith(k, {p");
	});

	it("bounds the window to 90 days", () => {
		const w = feedbackWindow(10_000, NOW);
		expect((w.end.getTime() - w.start.getTime()) / 86_400_000).toBe(90);
	});
});

const reader = (rows: Record<string, Record<string, unknown>[]>): FeedbackReader => ({
	tracesTable: async () => "otel_traces",
	read: async (_tenant, q) => {
		if (q.sql.includes("AS app")) return rows.apps || [];
		if (q.sql.includes("comment_withheld) AS") || q.sql.includes("AS withheld")) return rows.totals || [];
		if (q.sql.includes("AS day")) return rows.daily || [];
		if (q.sql.includes("GROUP BY trace_id")) return rows.worst || [];
		if (q.sql.includes("AS release")) return rows.byRelease || [];
		if (q.sql.includes("AS flag")) throw new Error("no spans");
		return rows.trace || [];
	},
});

describe("feedbackSummary", () => {
	it("shapes each part and survives the flag join failing", async () => {
		const s = await feedbackSummary(
			"cfg_a",
			{ days: 7, app: "checkout" },
			NOW,
			reader({
				totals: [{ rated: 4, score: 0.5, positive: 2, negative: 2, comments: 0, withheld: 1 }],
				worst: [{ trace_id: "a".repeat(32), span_id: "", rated: 2, score: 0, last: "2026-10-28 10:00:00.000" }],
			})
		);
		expect(s.totals).toEqual({ rated: 4, score: 0.5, positive: 2, negative: 2, comments: 0, withheld: 1 });
		expect(s.worst[0]).toEqual({ traceId: "a".repeat(32), spanId: "", rated: 2, score: 0, last: "2026-10-28T10:00:00.000Z" });
		expect(s.byVariant).toEqual([]);
		expect(s.window.days).toBe(7);
	});

	it("refuses a read without a valid tenant", async () => {
		await expect(feedbackSummary("", { days: 7, app: "" }, NOW, reader({}))).rejects.toThrow(/tenant/);
	});
});

describe("feedbackForTrace", () => {
	it("returns nothing for an invalid trace id without reading", async () => {
		const read = jest.fn();
		expect(await feedbackForTrace("cfg_a", "nope", { tracesTable: async () => "", read })).toEqual([]);
		expect(read).not.toHaveBeenCalled();
	});

	it("returns each rating with its comment as kept", async () => {
		const rows = await feedbackForTrace(
			"cfg_a",
			"A".repeat(32),
			reader({ trace: [{ feedback_id: "f1", span_id: "", created_at: "2026-10-28 10:00:00.000", score: -1, scale: "thumbs", normalised: 0, comment: "", comment_withheld: 1, service_version: "2.0.0", metadata: {} }] })
		);
		expect(rows).toEqual([
			{ feedbackId: "f1", spanId: "", createdAt: "2026-10-28T10:00:00.000Z", score: -1, scale: "thumbs", normalised: 0, comment: "", commentWithheld: true, release: "2.0.0", metadata: {} },
		]);
	});
});
