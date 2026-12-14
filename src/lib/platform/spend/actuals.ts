// SHIELD: what AI actually cost, for the Costs headline.
//
// A CFO reads the biggest number on the page as money spent. So the headline
// is built only from money someone is billed:
//
// - Subscriptions: the seats on file, prorated to the window. The contract
//   price is an actual; the proration is an allocation of it.
// - API billed: what OpenAI, Anthropic, Azure OpenAI and Bedrock charged for
//   usage, from their own billing APIs.
//
// Per-token usage the collector or an instrumented application saw on a key
// the company pays for is also a charge, but Shield360 prices it from list
// rates. SHIELD: it is counted per vendor — a vendor whose bill is connected
// is counted from that bill, and every other vendor's usage is counted at
// Shield360's price and labelled an estimate. Connecting OpenAI's bill must
// not make Anthropic's usage disappear.
//
// - Cloud AI services: Bedrock, SageMaker, Azure OpenAI, Vertex AI and the
//   like, from the cloud's own bill, less any service an AI vendor connector
//   already bills above (Bedrock through its own connector, say).
//
// What the plan usage would have cost at API rates is never in here.
//
// This is the one definition of "total AI cost". Home, Costs and Executive
// all read it through this function, so the three never disagree for a window.

export type ActualSpendInput = {
	/** Seats prorated to the window, from the subscriptions on file. */
	seatCost: number;
	/** Per-token usage on company keys, priced from list rates. */
	chargedCost: number;
	/** Per-token API billing from the vendors, or null when none is connected. */
	apiBilled: number | null;
	/**
	 * Priced usage on vendors with no connected bill, counted beside
	 * `apiBilled`. Ignored when no bill is connected: `chargedCost` is then the
	 * whole estimate.
	 */
	unbilledEstimate?: number;
	/** Narrowed to a person or a machine: vendor bills cannot be split that way. */
	scoped: boolean;
	/** AI services on the cloud bill not already in `apiBilled`, or null when no cloud is connected. */
	cloudAi?: number | null;
};

export type ActualSpend = {
	total: number;
	subscriptions: number;
	/** What vendors billed for API use; null when it is not part of the total. */
	apiBilled: number | null;
	/** Priced from usage rather than billed; 0 when a vendor bill stands in for it. */
	estimated: number;
	/** Cloud AI services in the total; null when not part of it (no cloud connected, or scoped). */
	cloudAi: number | null;
	basis: "billed" | "estimated-usage" | "scoped";
};

const cents = (v: number) => Math.round(v * 100) / 100;

export function actualSpend({ seatCost, chargedCost, apiBilled, scoped, cloudAi = null, unbilledEstimate = 0 }: ActualSpendInput): ActualSpend {
	const subscriptions = cents(Math.max(0, seatCost));
	if (scoped) {
		// A cloud bill cannot be split by person or machine either.
		const estimated = cents(Math.max(0, chargedCost));
		return { total: cents(subscriptions + estimated), subscriptions, apiBilled: null, estimated, cloudAi: null, basis: "scoped" };
	}
	const cloud = cloudAi === null ? null : cents(Math.max(0, cloudAi));
	if (apiBilled !== null) {
		const billed = cents(Math.max(0, apiBilled));
		const estimated = cents(Math.max(0, unbilledEstimate));
		return { total: cents(subscriptions + billed + estimated + (cloud ?? 0)), subscriptions, apiBilled: billed, estimated, cloudAi: cloud, basis: "billed" };
	}
	const estimated = cents(Math.max(0, chargedCost));
	return { total: cents(subscriptions + estimated + (cloud ?? 0)), subscriptions, apiBilled: null, estimated, cloudAi: cloud, basis: "estimated-usage" };
}

/**
 * Actual spend per day: vendor API bills on the day they were billed, and
 * each subscription day its even share of the window's seats. Plan usage
 * value is never part of it.
 */
export function actualSpendByDay(
	days: string[],
	spend: ActualSpend,
	apiDaily: { day: string; amount: number }[],
	chargedByDay: Map<string, number>,
	cloudDaily: { day: string; amount: number }[] = []
): { day: string; subscriptions: number; api: number; estimated: number; cloud: number }[] {
	const perDaySeats = days.length ? spend.subscriptions / days.length : 0;
	// SHIELD: the estimate's days follow the priced usage, scaled so the days
	// sum to the estimate in the total (a connected bill replaces part of it).
	const usageSum = days.reduce((sum, day) => sum + (chargedByDay.get(day) || 0), 0);
	const scale = usageSum > 0 ? spend.estimated / usageSum : 0;
	const evenEstimate = usageSum > 0 || !days.length ? 0 : spend.estimated / days.length;
	const api = new Map(apiDaily.map((d) => [d.day, d.amount]));
	const cloud = new Map(cloudDaily.map((d) => [d.day, d.amount]));
	return days.map((day) => ({
		day,
		subscriptions: cents(perDaySeats),
		api: spend.apiBilled === null ? 0 : cents(api.get(day) || 0),
		estimated: spend.estimated > 0 ? cents(usageSum > 0 ? (chargedByDay.get(day) || 0) * scale : evenEstimate) : 0,
		cloud: spend.cloudAi ? cents(cloud.get(day) || 0) : 0,
	}));
}

/**
 * SHIELD: the "API billed by vendors" card, from the same ledger as the
 * headline. The vendor-spend read counts whole billing days, so a 24-hour
 * window showed two days of bills beside a headline holding one. When the
 * headline's own figures are present they win; the daily series stays.
 */
export function apiBilledCard<T extends { total: number; bySource: { source: string; amount: number }[] }>(
	api: T,
	ledger: { apiBilled: number | null; apiBySource?: { source: string; amount: number }[] } | null | undefined
): T {
	if (!ledger || ledger.apiBilled === null || !ledger.apiBySource) return api;
	return { ...api, total: ledger.apiBilled, bySource: ledger.apiBySource.filter((row) => row.amount !== 0) };
}
