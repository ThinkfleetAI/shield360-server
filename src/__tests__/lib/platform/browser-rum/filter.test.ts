/**
 * @jest-environment node
 *
 * SHIELD: websites by domain — the Websites routes accept a domain filter only
 * when it is a hostname, and compare it in lower case.
 */
import { parseFilter } from "@/lib/platform/browser-rum/read";

const parse = (q: string) => parseFilter(new URLSearchParams(q));

describe("browser filter", () => {
	it("accepts a hostname, an IPv6 literal, or none", () => {
		expect(parse("host=Shield360.AI")?.host).toBe("shield360.ai");
		expect(parse("host=app.shield360.ai&service=web")).toEqual({ service: "web", path: null, host: "app.shield360.ai" });
		expect(parse("host=[::1]")?.host).toBe("[::1]");
		expect(parse("")?.host).toBeNull();
		expect(parse("host=")?.host).toBeNull();
	});

	it("refuses anything that is not a hostname", () => {
		for (const bad of ["a b.com", "x' OR 1=1 --", "shield360.ai/path", "-start.com", "under_score.com", "a".repeat(254)]) {
			expect(parse(`host=${encodeURIComponent(bad)}`)).toBeNull();
		}
	});
});
