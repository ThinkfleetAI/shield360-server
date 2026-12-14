import { routeContext, withResolvedParams } from "@/lib/next/route-params";

// SHIELD: Next.js 15 — route handlers receive params as a promise.
describe("withResolvedParams", () => {
	const handler = jest.fn(async (_request: Request, context: { params: { id: string }; extra?: string }) => Response.json({ id: context.params.id, extra: context.extra ?? null }));
	const GET = withResolvedParams(handler);

	beforeEach(() => handler.mockClear());

	it("hands the handler the awaited params and keeps the rest of the context", async () => {
		const res = await GET(new Request("http://x"), { params: Promise.resolve({ id: "a1" }), extra: "kept" } as never);
		expect(await res.json()).toEqual({ id: "a1", extra: "kept" });
		expect(handler.mock.calls[0][1].params).toEqual({ id: "a1" });
	});

	it("accepts a context whose params are already resolved (callers inside the app, tests)", async () => {
		const res = await GET(new Request("http://x"), { params: { id: "b2" } } as never);
		expect(await res.json()).toEqual({ id: "b2", extra: null });
	});

	it("routeContext wraps params in a promise", async () => {
		const ctx = routeContext({ params: { id: "c3" } });
		await expect(ctx.params).resolves.toEqual({ id: "c3" });
		const res = await GET(new Request("http://x"), ctx);
		expect(await res.json()).toEqual({ id: "c3", extra: null });
	});

	it("passes a handler's rejection through", async () => {
		const failing = withResolvedParams(async (_r: Request, _c: { params: { id: string } }) => {
			throw new Error("boom");
		});
		await expect(failing(new Request("http://x"), routeContext({ params: { id: "x" } }))).rejects.toThrow("boom");
	});
});
