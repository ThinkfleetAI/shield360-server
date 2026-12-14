// SHIELD: web analytics — the filters the Visitors list takes when a chart,
// tile or row drills into it: an acquisition source (referrer origin or a UTM
// field), an audience slice (country, device, browser), one day of the trend,
// or bounced sessions. Pure and safe in the browser: the console keeps the
// filter in the URL with these keys, and the visitors route validates them
// with the same parser (400 for anything malformed).
//
// A string filter may be present and empty: that asks for the empty value
// itself ("Direct or unknown" referrer, unknown country, "(no source)").

/** Session-level string filters, each a column of the page view table's page-load record. */
export const WA_STRING_FILTERS = ["referrer", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "country", "device", "browser"] as const;
export type WaStringFilter = (typeof WA_STRING_FILTERS)[number];

export const WA_FILTER_KEYS = [...WA_STRING_FILTERS, "day", "bounced"] as const;
export type WaFilterKey = (typeof WA_FILTER_KEYS)[number];

export type WaFilter = Partial<Record<WaStringFilter, string>> & {
	/** One UTC day, YYYY-MM-DD: only page views started on it. */
	day?: string;
	/** true: only sessions that bounced; false: only sessions that did not. */
	bounced?: boolean;
};

export type WaFilterParse = { ok: true; filter: WaFilter } | { ok: false; field: WaFilterKey };

const MAX_LEN: Record<WaStringFilter, number> = {
	referrer: 512,
	utm_source: 256,
	utm_medium: 256,
	utm_campaign: 256,
	utm_term: 256,
	utm_content: 256,
	country: 2,
	device: 64,
	browser: 64,
};
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
/** As the ingest keeps it (extract.ts): two capital letters, or empty. */
const COUNTRY = /^[A-Z]{2}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function validString(key: WaStringFilter, value: string): boolean {
	if (value === "") return true;
	if (value.length > MAX_LEN[key] || CONTROL.test(value)) return false;
	return key === "country" ? COUNTRY.test(value) : true;
}

/** A real calendar day, YYYY-MM-DD. */
export function isWaDay(value: string): boolean {
	const m = DAY.exec(value);
	if (!m) return false;
	const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
	return d.toISOString().slice(0, 10) === value;
}

/** The filters in a query string; ok: false names the first malformed one. */
export function parseWaFilter(params: URLSearchParams): WaFilterParse {
	const filter: WaFilter = {};
	for (const key of WA_STRING_FILTERS) {
		if (!params.has(key)) continue;
		const value = params.get(key) ?? "";
		if (!validString(key, value)) return { ok: false, field: key };
		filter[key] = value;
	}
	if (params.has("day")) {
		const day = params.get("day") ?? "";
		if (!isWaDay(day)) return { ok: false, field: "day" };
		filter.day = day;
	}
	if (params.has("bounced")) {
		const bounced = params.get("bounced");
		if (bounced !== "1" && bounced !== "0") return { ok: false, field: "bounced" };
		filter.bounced = bounced === "1";
	}
	return { ok: true, filter };
}

/** The filter as query-string entries (empty strings kept: they ask for the empty value). */
export function waFilterEntries(filter: WaFilter): [WaFilterKey, string][] {
	const out: [WaFilterKey, string][] = [];
	for (const key of WA_STRING_FILTERS) if (filter[key] !== undefined) out.push([key, filter[key] as string]);
	if (filter.day) out.push(["day", filter.day]);
	if (filter.bounced !== undefined) out.push(["bounced", filter.bounced ? "1" : "0"]);
	return out;
}

export const hasWaFilter = (filter: WaFilter): boolean => waFilterEntries(filter).length > 0;
