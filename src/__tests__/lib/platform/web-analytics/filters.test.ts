/**
 * @jest-environment node
 *
 * SHIELD: web analytics — the Visitors list's drill filters: each one
 * validated (the route answers 400 naming the field), the empty value kept
 * (it asks for "Direct", unknown country, "(no source)"), and the URL round
 * trip lossless.
 */
import { isWaDay, parseWaFilter, waFilterEntries, hasWaFilter } from "@/lib/platform/web-analytics/filters";

const parse = (q: string) => parseWaFilter(new URLSearchParams(q));

describe("parseWaFilter", () => {
	it("reads every filter, keeping empty values", () => {
		const r = parse("referrer=https%3A%2F%2Fnews.example&utm_source=&utm_medium=cpc&utm_campaign=spring&utm_term=shoes&utm_content=a&country=DE&device=mobile&browser=Samsung%20Internet&day=2026-11-08&bounced=1");
		expect(r).toEqual({
			ok: true,
			filter: { referrer: "https://news.example", utm_source: "", utm_medium: "cpc", utm_campaign: "spring", utm_term: "shoes", utm_content: "a", country: "DE", device: "mobile", browser: "Samsung Internet", day: "2026-11-08", bounced: true },
		});
		expect(parse("bounced=0")).toEqual({ ok: true, filter: { bounced: false } });
		expect(parse("country=")).toEqual({ ok: true, filter: { country: "" } });
		expect(parse("range=7d")).toEqual({ ok: true, filter: {} });
	});

	it.each([
		["country=de", "country"],
		["country=DEU", "country"],
		["day=2026-02-30", "day"],
		["day=yesterday", "day"],
		["day=", "day"],
		["bounced=yes", "bounced"],
		["bounced=", "bounced"],
		[`referrer=${"x".repeat(513)}`, "referrer"],
		[`utm_campaign=${"x".repeat(257)}`, "utm_campaign"],
		["utm_source=a%00b", "utm_source"],
		["device=a%0Ab", "device"],
		[`browser=${"x".repeat(65)}`, "browser"],
	])("%s is refused, naming %s", (q, field) => {
		expect(parse(q)).toEqual({ ok: false, field });
	});

	it("round-trips through the URL", () => {
		const filter = { referrer: "", utm_campaign: "spring", day: "2026-11-08", bounced: false };
		const q = new URLSearchParams(waFilterEntries(filter));
		expect(q.toString()).toBe("referrer=&utm_campaign=spring&day=2026-11-08&bounced=0");
		expect(parseWaFilter(q)).toEqual({ ok: true, filter });
		expect(hasWaFilter({})).toBe(false);
		expect(hasWaFilter({ referrer: "" })).toBe(true);
	});

	it("accepts only real calendar days", () => {
		expect(isWaDay("2024-02-29")).toBe(true);
		expect(isWaDay("2025-02-29")).toBe(false);
		expect(isWaDay("2026-13-01")).toBe(false);
	});
});
