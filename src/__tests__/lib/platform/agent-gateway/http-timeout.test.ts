/**
 * @jest-environment node
 */
import { gatewayJson } from "@/lib/platform/agent-gateway/http";

describe("gatewayJson timeout", () => {
	const realFetch = global.fetch;
	afterEach(() => {
		global.fetch = realFetch;
	});

	/** A server that answers after `ms`, or never if the request is aborted first. */
	const answerAfter = (ms: number) =>
		jest.fn((_url: string, init: RequestInit) =>
			new Promise<Response>((resolve, reject) => {
				const bytes = new TextEncoder().encode(JSON.stringify({ ok: true }));
				let sent = false;
				const response = {
					status: 200,
					headers: new Headers(),
					body: {
						getReader: () => ({
							read: async () => (sent ? { done: true, value: undefined } : ((sent = true), { done: false, value: bytes })),
							cancel: async () => undefined,
						}),
					},
				} as unknown as Response;
				const timer = setTimeout(() => resolve(response), ms);
				init.signal?.addEventListener("abort", () => {
					clearTimeout(timer);
					const error = new Error("aborted");
					error.name = "AbortError";
					reject(error);
				});
			})
		);

	it("aborts at the caller's timeout", async () => {
		global.fetch = answerAfter(200) as unknown as typeof fetch;
		await expect(gatewayJson("https://203.0.113.10/x", {}, {}, { timeoutMs: 20 })).rejects.toThrow("timed out");
	});

	it("waits as long as the caller allows", async () => {
		global.fetch = answerAfter(30) as unknown as typeof fetch;
		await expect(gatewayJson("https://203.0.113.10/x", {}, {}, { timeoutMs: 1_000 })).resolves.toEqual({ ok: true });
	});
});
