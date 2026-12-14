/**
 * @jest-environment node
 *
 * SHIELD: browser monitoring (RUM) — a browser key's origin allow-list.
 */
import { normaliseOrigin, originAllowed } from "@/lib/platform/browser-rum/origins";
import { isBrowserKey, looksLikeSecretKey, newBrowserKey } from "@/lib/platform/browser-rum/keys";

describe("normaliseOrigin", () => {
	it("accepts https origins, one-level wildcards and local http", () => {
		expect(normaliseOrigin("https://Shop.Example.com/")).toBe("https://shop.example.com");
		expect(normaliseOrigin("https://shop.example.com:443")).toBe("https://shop.example.com");
		expect(normaliseOrigin("https://shop.example.com:8443")).toBe("https://shop.example.com:8443");
		expect(normaliseOrigin("https://*.example.com")).toBe("https://*.example.com");
		expect(normaliseOrigin("http://localhost:3000")).toBe("http://localhost:3000");
	});

	it("refuses http on public hosts, paths, wildcard TLDs and junk", () => {
		for (const bad of ["http://shop.example.com", "https://shop.example.com/path", "https://*.com", "*", "shop.example.com", "https://a b.com", "https://x.com:99999", "", "ftp://x.com"]) {
			expect(normaliseOrigin(bad)).toBeNull();
		}
	});
});

describe("originAllowed", () => {
	const list = ["https://shop.example.com", "https://*.example.org", "http://localhost:3000"];
	it("matches scheme, host and port exactly", () => {
		expect(originAllowed("https://shop.example.com", list)).toBe(true);
		expect(originAllowed("https://eu.example.org", list)).toBe(true);
		expect(originAllowed("http://localhost:3000", list)).toBe(true);
		expect(originAllowed("http://shop.example.com", list)).toBe(false);
		expect(originAllowed("https://shop.example.com:8443", list)).toBe(false);
		expect(originAllowed("https://example.org", list)).toBe(false);
		expect(originAllowed("https://shop.example.com.evil.io", list)).toBe(false);
		expect(originAllowed("http://localhost:4000", list)).toBe(false);
	});
	it("never allows a missing or opaque origin", () => {
		expect(originAllowed(null, list)).toBe(false);
		expect(originAllowed("null", list)).toBe(false);
		expect(originAllowed("https://shop.example.com/x", list)).toBe(false);
	});
});

describe("keys", () => {
	it("makes public keys the SDK accepts and tells secret keys apart", () => {
		const key = newBrowserKey();
		expect(isBrowserKey(key)).toBe(true);
		expect(isBrowserKey("s360_web_short")).toBe(false);
		expect(looksLikeSecretKey("shield360-abc")).toBe(true);
		expect(looksLikeSecretKey(key)).toBe(false);
	});
});
