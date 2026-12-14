/**
 * @jest-environment node
 *
 * SHIELD: the response headers next.config.js sets. Every page keeps
 * `frame-ancestors 'none'` and X-Frame-Options: DENY, except the Office
 * add-in's static pages (/office-addin), which Office on the web frames: they
 * may be framed by Microsoft 365's origins only, and load Office.js from
 * Microsoft's CDN. Matched with the same path-to-regexp Next.js uses.
 */
const { pathToRegexp } = require("next/dist/compiled/path-to-regexp");
const nextConfig = require("../../next.config.js");

type Rule = { source: string; headers: { key: string; value: string }[] };

async function headersFor(path: string): Promise<Record<string, string>> {
	const rules: Rule[] = await nextConfig.headers();
	const out: Record<string, string> = {};
	for (const rule of rules) {
		if (!pathToRegexp(rule.source, []).test(path)) continue;
		for (const h of rule.headers) out[h.key] = h.value;
	}
	return out;
}

it.each(["/", "/home", "/login", "/api/office-addin/me", "/office-addinx"])("keeps %s unframeable", async (path) => {
	const headers = await headersFor(path);
	expect(headers["X-Frame-Options"]).toBe("DENY");
	expect(headers["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
});

it.each(["/office-addin/taskpane.html", "/office-addin/connect.html", "/office-addin/assets/icon-32.png"])("lets Office frame %s", async (path) => {
	const headers = await headersFor(path);
	expect(headers["X-Frame-Options"]).toBeUndefined();
	const csp = headers["Content-Security-Policy"];
	expect(csp).toContain("frame-ancestors 'self' https://*.officeapps.live.com");
	expect(csp).not.toContain("frame-ancestors 'none'");
	expect(csp).toContain("script-src 'self' https://appsforoffice.microsoft.com");
	expect(csp).not.toContain("unsafe-eval");
	expect(headers["X-Content-Type-Options"]).toBe("nosniff");
});

it.each(["/", "/login", "/api/health", "/office-addin/taskpane.html"])("sends HSTS, nosniff and a referrer policy on %s", async (path) => {
	const headers = await headersFor(path);
	expect(headers["Strict-Transport-Security"]).toMatch(/^max-age=\d{8,}; includeSubDomains$/);
	expect(headers["X-Content-Type-Options"]).toBe("nosniff");
	expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
});

it("does not advertise the framework", () => {
	expect(nextConfig.poweredByHeader).toBe(false);
});
