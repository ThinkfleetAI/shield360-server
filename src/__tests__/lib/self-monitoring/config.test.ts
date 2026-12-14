/**
 * @jest-environment node
 */

// SHIELD: self-monitoring — the console's own Web SDK tag is rendered only
// for a public browser key and a real http(s) address.

import { SELF_MONITORING_SCRIPT_PATH, selfMonitoringScript } from "@/lib/self-monitoring/config";

const KEY = `s360_web_${"a".repeat(32)}`;

describe("selfMonitoringScript", () => {
	it("is off without a key", () => {
		expect(selfMonitoringScript({ NEXTAUTH_URL: "https://app.shield360.ai" })).toBeNull();
	});

	it("never puts anything but a public browser key in a page", () => {
		for (const key of ["shield360-secret-value", "s360_web_short", `${KEY} `.repeat(2)]) {
			expect(selfMonitoringScript({ SHIELD360_SELF_RUM_KEY: key, NEXTAUTH_URL: "https://app.shield360.ai" })).toBeNull();
		}
	});

	it("needs an http(s) address", () => {
		expect(selfMonitoringScript({ SHIELD360_SELF_RUM_KEY: KEY })).toBeNull();
		expect(selfMonitoringScript({ SHIELD360_SELF_RUM_KEY: KEY, NEXTAUTH_URL: "javascript:alert(1)" })).toBeNull();
	});

	it("reports to the console's own origin by default", () => {
		expect(
			selfMonitoringScript({
				SHIELD360_SELF_RUM_KEY: KEY,
				NEXTAUTH_URL: "https://app.shield360.ai/some/path",
				SHIELD360_SELF_RUM_ENVIRONMENT: "production",
				SHIELD360_VERSION: "1.2.3",
			})
		).toEqual({
			src: SELF_MONITORING_SCRIPT_PATH,
			key: KEY,
			endpoint: "https://app.shield360.ai",
			service: "shield360-console",
			environment: "production",
			version: "1.2.3",
			sampleRate: undefined,
		});
	});

	it("takes an endpoint, service and sample rate, and drops bad ones", () => {
		const base = { SHIELD360_SELF_RUM_KEY: KEY, NEXTAUTH_URL: "https://app.shield360.ai" };
		const s = selfMonitoringScript({ ...base, SHIELD360_SELF_RUM_ENDPOINT: "https://collect.example.com", SHIELD360_SELF_RUM_SERVICE: "console-eu", SHIELD360_SELF_RUM_SAMPLE_RATE: "0.25" });
		expect(s).toMatchObject({ endpoint: "https://collect.example.com", service: "console-eu", sampleRate: "0.25" });
		const bad = selfMonitoringScript({ ...base, SHIELD360_SELF_RUM_SERVICE: "<b>", SHIELD360_SELF_RUM_SAMPLE_RATE: "2" });
		expect(bad).toMatchObject({ service: "shield360-console", sampleRate: undefined });
	});
});
