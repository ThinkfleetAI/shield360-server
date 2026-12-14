import { actualSpend, actualSpendByDay, apiBilledCard } from "@/lib/platform/spend/actuals";

// SHIELD: the Costs headline is money someone is billed, never a what-if.

describe("actualSpend", () => {
	it("is subscriptions plus what vendors billed for API use, when billing is connected", () => {
		// Plan usage worth $739 at API rates is not an input at all.
		expect(actualSpend({ seatCost: 79.33, chargedCost: 12, apiBilled: 185.02, scoped: false })).toEqual({
			total: 264.35,
			subscriptions: 79.33,
			apiBilled: 185.02,
			// The vendor bill already holds the per-token use, so it is not added twice.
			estimated: 0,
			cloudAi: null,
			basis: "billed",
		});
	});

	it("counts $0 billed as billed, not as missing", () => {
		expect(actualSpend({ seatCost: 10, chargedCost: 5, apiBilled: 0, scoped: false })).toMatchObject({ total: 10, basis: "billed", estimated: 0 });
	});

	it("falls back to per-token use priced from list rates, marked estimated, when no vendor billing is connected", () => {
		expect(actualSpend({ seatCost: 10, chargedCost: 5.555, apiBilled: null, scoped: false })).toEqual({
			total: 15.56,
			subscriptions: 10,
			apiBilled: null,
			estimated: 5.56,
			cloudAi: null,
			basis: "estimated-usage",
		});
	});

	it("leaves vendor bills out when narrowed to a person or machine, which they cannot be split by", () => {
		expect(actualSpend({ seatCost: 20, chargedCost: 3, apiBilled: 185, scoped: true })).toEqual({
			total: 23,
			subscriptions: 20,
			apiBilled: null,
			estimated: 3,
			cloudAi: null,
			basis: "scoped",
		});
	});
});

describe("actualSpendByDay", () => {
	it("spreads the window's seats evenly and puts API bills on their day", () => {
		const spend = actualSpend({ seatCost: 30, chargedCost: 0, apiBilled: 40, scoped: false });
		const days = actualSpendByDay(["2026-09-23", "2026-09-24", "2026-09-25"], spend, [{ day: "2026-09-24", amount: 40 }], new Map());
		expect(days).toEqual([
			{ day: "2026-09-23", subscriptions: 10, api: 0, estimated: 0, cloud: 0 },
			{ day: "2026-09-24", subscriptions: 10, api: 40, estimated: 0, cloud: 0 },
			{ day: "2026-09-25", subscriptions: 10, api: 0, estimated: 0, cloud: 0 },
		]);
	});

	it("shows priced usage only when it is part of the total", () => {
		const charged = new Map([["2026-09-24", 7]]);
		const billed = actualSpend({ seatCost: 0, chargedCost: 7, apiBilled: 0, scoped: false });
		expect(actualSpendByDay(["2026-09-24"], billed, [], charged)[0].estimated).toBe(0);
		const unbilled = actualSpend({ seatCost: 0, chargedCost: 7, apiBilled: null, scoped: false });
		expect(actualSpendByDay(["2026-09-24"], unbilled, [], charged)[0].estimated).toBe(7);
	});
});

describe("total AI cost with the cloud's AI services", () => {
	it("adds cloud AI services to seats and API, whichever basis the API part is on", () => {
		expect(actualSpend({ seatCost: 60.87, chargedCost: 11.04, apiBilled: 12.88, scoped: false, cloudAi: 71.67 })).toMatchObject({
			total: 145.42,
			subscriptions: 60.87,
			apiBilled: 12.88,
			cloudAi: 71.67,
			basis: "billed",
		});
		expect(actualSpend({ seatCost: 10, chargedCost: 5, apiBilled: null, scoped: false, cloudAi: 2.5 })).toMatchObject({ total: 17.5, estimated: 5, cloudAi: 2.5 });
	});

	it("leaves the cloud out when narrowed to a person or machine", () => {
		expect(actualSpend({ seatCost: 10, chargedCost: 5, apiBilled: 40, scoped: true, cloudAi: 100 })).toMatchObject({ total: 15, cloudAi: null });
	});

	it("puts the cloud's AI services on their day", () => {
		const spend = actualSpend({ seatCost: 0, chargedCost: 0, apiBilled: 0, scoped: false, cloudAi: 9 });
		const days = actualSpendByDay(["2026-09-23", "2026-09-24"], spend, [], new Map(), [{ day: "2026-09-24", amount: 9 }]);
		expect(days.map((d) => d.cloud)).toEqual([0, 9]);
	});
});

describe("apiBilledCard", () => {
	// SHIELD: at 24H the card showed whole days of bills ($27.42) beside a
	// headline holding the window's share ($10.81). The card now reads the
	// headline's ledger, so Bedrock is counted once and the two agree.
	const vendorRead = {
		total: 27.42,
		bySource: [
			{ source: "aws_bedrock", amount: 21.72 },
			{ source: "anthropic_costs", amount: 3.74 },
			{ source: "openai_costs", amount: 1.96 },
		],
		daily: [{ day: "2026-10-13", amount: 27.42 }],
	};
	const ledger = {
		apiBilled: 10.81,
		apiBySource: [
			{ source: "aws_bedrock", amount: 8.56 },
			{ source: "anthropic_costs", amount: 1.47 },
			{ source: "openai_costs", amount: 0.78 },
			{ source: "azure_openai", amount: 0 },
		],
	};

	it("shows the same API billed figure as the headline, and its lines add up to it", () => {
		const spend = actualSpend({ seatCost: 60.87, chargedCost: 0, apiBilled: ledger.apiBilled, scoped: false, cloudAi: 15.22, unbilledEstimate: 0.36 });
		const card = apiBilledCard(vendorRead, ledger);
		expect(card.total).toBe(spend.apiBilled);
		expect(Math.round(card.bySource.reduce((sum, row) => sum + row.amount, 0) * 100) / 100).toBe(card.total);
		expect(card.bySource.map((row) => row.source)).toEqual(["aws_bedrock", "anthropic_costs", "openai_costs"]);
		expect(card.daily).toBe(vendorRead.daily);
	});

	it("keeps the vendor read when there is no ledger figure", () => {
		expect(apiBilledCard(vendorRead, null)).toBe(vendorRead);
		expect(apiBilledCard(vendorRead, { apiBilled: null, apiBySource: [] })).toBe(vendorRead);
	});
});
