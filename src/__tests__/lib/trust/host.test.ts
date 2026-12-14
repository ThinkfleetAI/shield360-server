/** @jest-environment node */
// SHIELD: trust center — the trust host serves the trust page and nothing of the console.
import { configuredTrustHost, isTrustHostRequest, trustHostDecision } from "@/lib/trust/host";

const env = { SHIELD360_TRUST_HOST: "trust.shield360.ai" };
const headers = (host: string, forwarded?: string) => new Headers({ host, ...(forwarded ? { "x-forwarded-host": forwarded } : {}) });

describe("trust host", () => {
	it("is off unless configured, and refuses a malformed value", () => {
		expect(configuredTrustHost({})).toBeNull();
		expect(configuredTrustHost({ SHIELD360_TRUST_HOST: "https://trust.shield360.ai/" })).toBeNull();
		expect(isTrustHostRequest(headers("trust.shield360.ai"), {})).toBe(false);
	});

	it("recognizes the host by Host or X-Forwarded-Host, with or without a port", () => {
		expect(isTrustHostRequest(headers("trust.shield360.ai"), env)).toBe(true);
		expect(isTrustHostRequest(headers("TRUST.shield360.ai:443"), env)).toBe(true);
		expect(isTrustHostRequest(headers("internal", "trust.shield360.ai"), env)).toBe(true);
		expect(isTrustHostRequest(headers("app.shield360.ai"), env)).toBe(false);
	});

	it("shows the trust page at the root and passes only its own API, the Bot Check challenge and the probe", () => {
		expect(trustHostDecision("/home")).toEqual({ kind: "rewrite", pathname: "/trust" });
		expect(trustHostDecision("/api/trust/access-requests")).toEqual({ kind: "pass" });
		expect(trustHostDecision("/api/bot-check/challenge")).toEqual({ kind: "pass" });
		expect(trustHostDecision("/api/health")).toEqual({ kind: "pass" });
		for (const path of ["/login", "/settings/super-admin/trust-center", "/api/admin/trust", "/api/organisation", "/api/bot-check/siteverify", "/api/trust/../admin/trust", "/dashboard"]) {
			expect([path, trustHostDecision(path).kind]).toEqual([path, "not_found"]);
		}
	});
});
