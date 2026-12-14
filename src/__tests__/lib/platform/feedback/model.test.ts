import { normaliseScore, parseFeedback } from "@/lib/platform/feedback/model";

// SHIELD: user feedback — what an application may send.

const TRACE = "0af7651916cd43dd8448eb211c80319c";
const SPAN = "b7ad6b7169203331";

describe("parseFeedback", () => {
	it("accepts thumbs and stars and puts both on one 0–1 scale", () => {
		expect(parseFeedback({ traceId: TRACE, score: 1 })).toMatchObject({ ok: true, value: { scale: "thumbs", normalised: 1 } });
		expect(parseFeedback({ traceId: TRACE, score: -1 })).toMatchObject({ ok: true, value: { scale: "thumbs", normalised: 0 } });
		expect(parseFeedback({ traceId: TRACE, score: 4 })).toMatchObject({ ok: true, value: { scale: "stars", normalised: 0.75 } });
		// One star needs the scale said, since 1 alone is a thumbs up.
		expect(parseFeedback({ traceId: TRACE, score: 1, scale: "stars" })).toMatchObject({ ok: true, value: { scale: "stars", normalised: 0 } });
		expect(normaliseScore(5, "stars")).toBe(1);
	});

	it("lower-cases ids and keeps a span id when given", () => {
		const parsed = parseFeedback({ traceId: TRACE.toUpperCase(), spanId: SPAN.toUpperCase(), score: 1 });
		expect(parsed).toMatchObject({ ok: true, value: { traceId: TRACE, spanId: SPAN } });
	});

	it.each([
		[{ score: 1 }, "traceId"],
		[{ traceId: "abc", score: 1 }, "traceId"],
		[{ traceId: "0".repeat(32), score: 1 }, "traceId"],
		[{ traceId: TRACE, spanId: "xyz", score: 1 }, "spanId"],
		[{ traceId: TRACE, score: 0 }, "score"],
		[{ traceId: TRACE, score: 6 }, "score"],
		[{ traceId: TRACE, score: 2.5 }, "score"],
		[{ traceId: TRACE, score: "1" }, "score"],
		[{ traceId: TRACE, score: 3, scale: "thumbs" }, "score"],
		[{ traceId: TRACE, score: 1, comment: { x: 1 } }, "comment"],
		[{ traceId: TRACE, score: 1, metadata: [1] }, "metadata"],
		[{ traceId: TRACE, score: 1, metadata: { "bad key": "v" } }, "metadata"],
		[{ traceId: TRACE, score: 1, metadata: { k: { nested: true } } }, "metadata"],
		[{ traceId: TRACE, score: 1, metadata: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, "v"])) }, "metadata"],
		[{ traceId: TRACE, score: 1, feedbackId: "has space" }, "feedbackId"],
	])("refuses %j (%s)", (body, field) => {
		expect(parseFeedback(body)).toEqual({ ok: false, field });
	});

	it("refuses anything but an object", () => {
		expect(parseFeedback(null)).toEqual({ ok: false, field: "body" });
		expect(parseFeedback([])).toEqual({ ok: false, field: "body" });
	});

	it("bounds text and takes out control characters", () => {
		const parsed = parseFeedback({ traceId: TRACE, score: 1, comment: `a\u0000b${"c".repeat(5000)}`, userId: "u".repeat(1000), metadata: { plan: "pro\nmax" } });
		if (!parsed.ok) throw new Error("expected ok");
		expect(parsed.value.comment.startsWith("a b")).toBe(true);
		expect(parsed.value.comment.length).toBe(2000);
		expect(parsed.value.userId.length).toBe(256);
		expect(parsed.value.metadata).toEqual({ plan: "pro max" });
	});
});
