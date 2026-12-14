/** @jest-environment node */
import { clientAddress } from "@/lib/ratelimit/client-ip";

describe("the caller's address for per-address limits", () => {
	it("believes only the entry the trusted load balancer appended", () => {
		expect(clientAddress({ "x-forwarded-for": "203.0.113.7" }, {})).toBe("203.0.113.7");
		expect(clientAddress({ "x-forwarded-for": "1.2.3.4, 203.0.113.7" }, {})).toBe("203.0.113.7");
		expect(clientAddress(new Headers({ "x-forwarded-for": "evil, 1.2.3.4 , 203.0.113.7" }), {})).toBe("203.0.113.7");
	});

	it("never believes X-Real-IP, which the load balancer does not set", () => {
		expect(clientAddress({ "x-real-ip": "9.9.9.9" }, {})).toBeNull();
		expect(clientAddress(null, {})).toBeNull();
	});

	it("follows the configured number of proxy hops", () => {
		const env = { SHIELD360_TRUSTED_PROXY_HOPS: "2" };
		expect(clientAddress({ "x-forwarded-for": "1.2.3.4, 203.0.113.7, 10.0.0.5" }, env)).toBe("203.0.113.7");
		expect(clientAddress({ "x-forwarded-for": "203.0.113.7" }, env)).toBe("203.0.113.7");
		expect(clientAddress({ "x-forwarded-for": "203.0.113.7" }, { SHIELD360_TRUSTED_PROXY_HOPS: "0" })).toBeNull();
		// Nonsense falls back to one hop.
		expect(clientAddress({ "x-forwarded-for": "1.2.3.4, 203.0.113.7" }, { SHIELD360_TRUSTED_PROXY_HOPS: "lots" })).toBe("203.0.113.7");
	});

	it("rejects anything that is not shaped like an address", () => {
		expect(clientAddress({ "x-forwarded-for": "1.2.3.4, not-an-ip" }, {})).toBeNull();
		expect(clientAddress({ "x-forwarded-for": "1.2.3.4, demo:sign-in:x" }, {})).toBeNull();
		expect(clientAddress({ "x-forwarded-for": "2001:DB8::1" }, {})).toBe("2001:db8::1");
		expect(clientAddress({ "x-forwarded-for": " , " }, {})).toBeNull();
	});
});
