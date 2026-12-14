/**
 * jsdom does not expose a Fetch API Response with static `.json()` the way
 * Next route helpers expect. Always install a minimal polyfill for unit tests.
 */
export function ensureResponsePolyfill() {
	class TestResponse {
		status: number;
		private body: unknown;
		// SHIELD: customer portal — headers kept, so tests can check Set-Cookie and Cache-Control.
		headers: Headers;

		constructor(body: unknown, init?: { status?: number; headers?: HeadersInit }) {
			this.body = body;
			this.status = init?.status || 200;
			this.headers = new Headers(init?.headers);
		}

		static json(body: unknown, init?: { status?: number; headers?: HeadersInit }) {
			return new TestResponse(body, init);
		}

		async json() {
			return this.body;
		}

		// SHIELD: licensing — plain-text routes (the signed revocation list).
		async text() {
			return typeof this.body === "string" ? this.body : JSON.stringify(this.body);
		}
	}

	(globalThis as any).Response = TestResponse;
}

ensureResponsePolyfill();
