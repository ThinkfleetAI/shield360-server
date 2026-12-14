/**
 * @jest-environment node
 */
// SHIELD: where the hosted proxy is offered, and what a key and a tenant id look like.
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { hostedProxyInfo, hostedTenantId, isProxyKeyShaped, ttlFor } from "@/lib/platform/collector/proxy-keys";

const SECRET = "hosted-proxy-service-secret-0123456789abcdef";

describe("hostedProxyInfo", () => {
	const env = { ...process.env };
	afterEach(() => {
		process.env = { ...env };
	});

	it("needs both an https URL and the service secret", () => {
		delete process.env.SHIELD360_HOSTED_PROXY_SECRET;
		process.env.SHIELD360_HOSTED_PROXY_URL = "https://proxy.shield360.ai";
		expect(hostedProxyInfo()).toBeNull();
		process.env.SHIELD360_HOSTED_PROXY_SECRET = SECRET;
		expect(hostedProxyInfo()).toEqual({ url: "https://proxy.shield360.ai", region: null });
		process.env.SHIELD360_HOSTED_PROXY_REGION = "AWS us-east-2 (Ohio)";
		process.env.SHIELD360_HOSTED_PROXY_URL = "https://qa-proxy.shield360.ai/";
		expect(hostedProxyInfo()).toEqual({ url: "https://qa-proxy.shield360.ai", region: "AWS us-east-2 (Ohio)" });
		for (const bad of ["http://proxy.shield360.ai", "https://u:p@proxy.shield360.ai", "https://proxy.shield360.ai/?x=1", "not a url", ""]) {
			process.env.SHIELD360_HOSTED_PROXY_URL = bad;
			expect([bad, hostedProxyInfo()]).toEqual([bad, null]);
		}
	});
});

describe("keys and tenants", () => {
	it("recognizes key-shaped values only", () => {
		expect(isProxyKeyShaped("s360p_" + "a".repeat(43))).toBe(true);
		for (const bad of ["s360p_short", "s360i_" + "a".repeat(43), "s360p_" + "a".repeat(42) + "/", 42, null]) {
			expect(isProxyKeyShaped(bad)).toBe(false);
		}
	});

	it("makes an opaque tenant id per environment, keyed by the service secret", () => {
		const a = hostedTenantId("db_a", SECRET);
		expect(a).toMatch(/^t_[0-9a-f]{32}$/);
		expect(a).toBe(hostedTenantId("db_a", SECRET));
		expect(a).not.toBe(hostedTenantId("db_b", SECRET));
		expect(a).not.toBe(hostedTenantId("db_a", `${SECRET}x`));
	});

	it("never lets the proxy keep a key past its expiry or a minute", () => {
		const now = new Date("2026-09-30T00:00:00Z");
		expect(ttlFor({ id: "k", databaseConfigId: "d", expiresAt: null }, now)).toBe(60);
		expect(ttlFor({ id: "k", databaseConfigId: "d", expiresAt: new Date(now.getTime() + 10_500) }, now)).toBe(10);
		expect(ttlFor({ id: "k", databaseConfigId: "d", expiresAt: new Date(now.getTime() + 3600_000) }, now)).toBe(60);
	});
});
