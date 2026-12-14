/**
 * @jest-environment node
 *
 * SHIELD: usage metering — production applications: production by the
 * span's deployment.environment, or by the Shield360 environment when the
 * span names none. Dev and test are never counted.
 */
import { isProductionEnvironment, isProductionRow, productionApps } from "@/lib/usage/apps";

describe("production detection", () => {
	it("production, prod and prd, however written", () => {
		for (const env of ["production", "PROD", " prd ", "Production"]) expect(isProductionEnvironment(env)).toBe(true);
		for (const env of ["staging", "dev", "test", "qa", "local", "production-eu", ""]) expect(isProductionEnvironment(env)).toBe(false);
	});

	it("a span with no environment (or an SDK's default) follows its Shield360 environment", () => {
		expect(isProductionRow({ service: "a", environment: "", calls: 1 }, true)).toBe(true);
		expect(isProductionRow({ service: "a", environment: "default", calls: 1 }, true)).toBe(true);
		expect(isProductionRow({ service: "a", environment: "", calls: 1 }, false)).toBe(false);
	});

	it("dev and test are never counted, even reporting into a production environment", () => {
		expect(isProductionRow({ service: "a", environment: "dev", calls: 1 }, true)).toBe(false);
		expect(isProductionRow({ service: "a", environment: "local", calls: 1 }, true)).toBe(false);
		expect(isProductionRow({ service: "a", environment: "prod", calls: 1 }, false)).toBe(true);
	});
});

describe("productionApps", () => {
	it("counts each service once across environments, with its production calls, most first", () => {
		const result = productionApps([
			{
				configProduction: true,
				rows: [
					{ service: "support-bot", environment: "", calls: 120 },
					{ service: "support-bot", environment: "staging", calls: 999 },
					{ service: "Search", environment: "production", calls: 40 },
				],
			},
			{
				configProduction: false,
				rows: [
					{ service: "search", environment: "prod", calls: 10 },
					{ service: "experiments", environment: "", calls: 500 },
					{ service: "", environment: "prod", calls: 5 },
				],
			},
		]);
		expect(result).toEqual({
			apps: [
				{ name: "support-bot", calls: 120 },
				{ name: "Search", calls: 50 },
			],
			calls: 170,
		});
	});

	it("nothing in production is no applications", () => {
		expect(productionApps([{ configProduction: false, rows: [{ service: "x", environment: "", calls: 3 }] }])).toEqual({ apps: [], calls: 0 });
	});
});
