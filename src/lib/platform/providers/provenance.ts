// Where a price came from, and whether somebody has since overruled it.
//
// Two things pull against each other in the price table. Defaults must keep
// up with the providers, who release a model most weeks and reprice one now
// and then; and a customer who negotiated a rate must never see it quietly
// put back to list price by a refresh. Neither is possible unless a row says
// which it is. So every row carries its source, and an edit that changes a
// price stamps the row as overridden. A refresh updates what it imported and
// leaves the rest alone; a reset clears the stamp and takes the default back.

export const PRICE_SOURCES = ["manual", "gateway", "litellm", "seed"] as const;

export type PriceSource = (typeof PRICE_SOURCES)[number];

/**
 * When the same model is priced more than once, which row wins.
 *
 * A row somebody overrode always wins. Among the rest: what a customer typed
 * in beats what the gateway reported, which beats the public list, which
 * beats the seed that ships with the platform.
 */
export const PRICE_SOURCE_RANK: Record<PriceSource, number> = {
	manual: 3,
	gateway: 2,
	litellm: 1,
	seed: 0,
};

/** Sources a refresh is allowed to update. Manual rows belong to the tenant. */
export const REFRESHABLE_SOURCES: ReadonlySet<PriceSource> = new Set<PriceSource>([
	"litellm",
	"gateway",
	"seed",
]);

export function isPriceSource(value: unknown): value is PriceSource {
	return typeof value === "string" && (PRICE_SOURCES as readonly string[]).includes(value);
}

export function priceSourceOf(value: unknown): PriceSource {
	return isPriceSource(value) ? value : "manual";
}

export function rankOf(source: unknown): number {
	return PRICE_SOURCE_RANK[priceSourceOf(source)];
}

/** The prices a person edits on a row, per million tokens. */
export type PriceFields = {
	inputPricePerMToken: number;
	outputPricePerMToken: number;
	cacheReadPricePerMToken: number;
	cacheCreationPricePerMToken: number;
	/** SHIELD: one-hour cache writes. */
	cacheCreation1hPricePerMToken?: number;
};

export const PRICE_FIELD_KEYS = [
	"inputPricePerMToken",
	"outputPricePerMToken",
	"cacheReadPricePerMToken",
	"cacheCreationPricePerMToken",
	"cacheCreation1hPricePerMToken",
] as const;

const near = (a: number, b: number) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 1e-9;

/** True when any of the prices differ. */
export function pricesDiffer(a: Partial<PriceFields>, b: Partial<PriceFields>): boolean {
	return PRICE_FIELD_KEYS.some((key) => !near(a[key] ?? 0, b[key] ?? 0));
}

/**
 * A price move a refresh should not apply on its own.
 *
 * The public list is edited by hand upstream and a misplaced digit is not
 * unheard of. A price that jumps or drops by more than this factor against
 * what the table already holds is held back and reported instead of applied;
 * a genuine reprice of that size is rare enough to be worth a person's look.
 * A price arriving where there was none (zero) is never suspicious.
 */
export const SUSPICIOUS_PRICE_RATIO = 5;

export function priceChangeLooksWrong(current: number, incoming: number): boolean {
	const was = Number(current) || 0;
	const now = Number(incoming) || 0;
	if (was <= 0 || now <= 0) return false;
	const ratio = now > was ? now / was : was / now;
	return ratio > SUSPICIOUS_PRICE_RATIO;
}
