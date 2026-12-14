/**
 * @jest-environment node
 */

// SHIELD: CORS for the browser extension answers extension origins only, and
// never allows credentials.

import { extensionCorsHeaders, isExtensionOrigin } from "@/lib/platform/collector/extension-cors";

const req = (origin?: string) => ({ headers: new Headers(origin ? { origin } : {}) });
const ID = "abcdefghijklmnopabcdefghijklmnop";

describe("isExtensionOrigin", () => {
	it.each([`chrome-extension://${ID}`, `extension://${ID}`])("accepts %s", (origin) => {
		expect(isExtensionOrigin(origin)).toBe(true);
	});

	it.each([
		undefined,
		null,
		"",
		"null",
		"https://app.shield360.ai",
		`https://${ID}`,
		`chrome-extension://${ID.slice(1)}`,
		`chrome-extension://${ID}z`,
		`chrome-extension://${ID.replace("a", "q")}`,
		`chrome-extension://${ID.toUpperCase()}`,
		`chrome-extension://${ID}/`,
		`chrome-extension://${ID}.evil.example`,
		`moz-extension://${ID}`,
		`safari-web-extension://${ID}`,
	])("refuses %p", (origin) => {
		expect(isExtensionOrigin(origin as string | null | undefined)).toBe(false);
	});
});

describe("extensionCorsHeaders", () => {
	it("reflects the extension's origin with the methods and headers it needs", () => {
		expect(extensionCorsHeaders(req(`chrome-extension://${ID}`))).toEqual({
			"Access-Control-Allow-Origin": `chrome-extension://${ID}`,
			"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
			"Access-Control-Allow-Headers": "content-type, x-shield360-collector-token",
			"Access-Control-Max-Age": "600",
			Vary: "Origin",
		});
	});

	it("never allows credentials", () => {
		const headers = extensionCorsHeaders(req(`extension://${ID}`)) || {};
		expect(Object.keys(headers).map((k) => k.toLowerCase())).not.toContain("access-control-allow-credentials");
	});

	it("gives nothing to a web page or a request without an origin", () => {
		expect(extensionCorsHeaders(req("https://evil.example"))).toBeNull();
		expect(extensionCorsHeaders(req())).toBeNull();
	});
});
