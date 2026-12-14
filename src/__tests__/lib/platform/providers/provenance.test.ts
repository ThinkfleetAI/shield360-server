/**
 * @jest-environment node
 */
import {
	PRICE_SOURCE_RANK,
	REFRESHABLE_SOURCES,
	priceChangeLooksWrong,
	priceSourceOf,
	pricesDiffer,
	rankOf,
} from "@/lib/platform/providers/provenance";

describe("price provenance", () => {
	it("ranks a person's price above the gateway, the list and the seed", () => {
		expect(PRICE_SOURCE_RANK.manual).toBeGreaterThan(PRICE_SOURCE_RANK.gateway);
		expect(PRICE_SOURCE_RANK.gateway).toBeGreaterThan(PRICE_SOURCE_RANK.litellm);
		expect(PRICE_SOURCE_RANK.litellm).toBeGreaterThan(PRICE_SOURCE_RANK.seed);
	});

	it("treats an unknown or missing source as manual, the safest reading", () => {
		expect(priceSourceOf(undefined)).toBe("manual");
		expect(priceSourceOf("")).toBe("manual");
		expect(priceSourceOf("something-else")).toBe("manual");
		expect(rankOf(null)).toBe(PRICE_SOURCE_RANK.manual);
	});

	it("never lets a refresh write a manual row", () => {
		expect(REFRESHABLE_SOURCES.has("manual")).toBe(false);
		expect(REFRESHABLE_SOURCES.has("litellm")).toBe(true);
		expect(REFRESHABLE_SOURCES.has("gateway")).toBe(true);
		expect(REFRESHABLE_SOURCES.has("seed")).toBe(true);
	});

	it("sees a change in any of the four prices", () => {
		const a = { inputPricePerMToken: 3, outputPricePerMToken: 15, cacheReadPricePerMToken: 0.3, cacheCreationPricePerMToken: 3.75 };
		expect(pricesDiffer(a, { ...a })).toBe(false);
		expect(pricesDiffer(a, { ...a, cacheCreationPricePerMToken: 0 })).toBe(true);
		expect(pricesDiffer(a, { inputPricePerMToken: 3, outputPricePerMToken: 15 })).toBe(true);
	});

	it("holds a price that moved more than fivefold, but not a price arriving where there was none", () => {
		expect(priceChangeLooksWrong(3, 15.1)).toBe(true);
		expect(priceChangeLooksWrong(15, 2.9)).toBe(true);
		expect(priceChangeLooksWrong(3, 5)).toBe(false);
		expect(priceChangeLooksWrong(0, 5)).toBe(false);
		expect(priceChangeLooksWrong(5, 0)).toBe(false);
	});
});
