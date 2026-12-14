/**
 * @jest-environment node
 *
 * SHIELD: threat intel — fetching feeds through safeFetch: https only, a
 * host resolving to a private or metadata address refused (after DNS, and on
 * a redirect), size limits, and the credential sent only to the feed and
 * never in an error. TAXII 2.1 pages are followed from the cursor.
 */

import { safeFetch, type SafeFetchOptions } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { FeedFetchError, fetchFeed, type Fetcher } from "@/lib/security/threat-intel/fetch";

const now = new Date("2027-02-15T10:00:00Z");

/** safeFetch with a fake resolver and transport: the real SSRF checks run. */
type Fake = { ok: boolean; status: number; headers: { get: (name: string) => string | null }; text: () => Promise<string> };

function fetcherWith(resolve: Record<string, string>, respond: (url: string, init: RequestInit) => Fake): { fetcher: Fetcher; seen: { url: string; headers: Record<string, string> }[] } {
	const seen: { url: string; headers: Record<string, string> }[] = [];
	const fetcher: Fetcher = (url: string, options: SafeFetchOptions) =>
		safeFetch(url, {
			...options,
			lookup: async (host) => (resolve[host] ? [{ address: resolve[host] }] : []),
			fetchImpl: (async (u: string, init: RequestInit) => {
				seen.push({ url: u, headers: { ...(init.headers as Record<string, string>) } });
				return respond(u, init);
			}) as unknown as typeof fetch,
		});
	return { fetcher, seen };
}

const text = (body: string, status = 200, headers: Record<string, string> = {}): Fake => ({
	ok: status >= 200 && status < 300,
	status,
	headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
	text: async () => body,
});

describe("fetchFeed", () => {
	it("reads a public list", async () => {
		const { fetcher } = fetcherWith({ "feeds.example": "93.184.216.34" }, () => text("1.2.3.4\nevil.example\n"));
		const r = await fetchFeed({ kind: "txt", url: "https://feeds.example/list.txt", collection: "", credential: null, cursor: null }, now, fetcher);
		expect(r.indicators.map((i) => i.value)).toEqual(["1.2.3.4", "evil.example"]);
	});

	it("refuses a host that resolves to a private address", async () => {
		const { fetcher, seen } = fetcherWith({ "intranet.example": "10.0.0.5" }, () => text("1.2.3.4"));
		await expect(fetchFeed({ kind: "txt", url: "https://intranet.example/x", collection: "", credential: null, cursor: null }, now, fetcher)).rejects.toMatchObject({ code: "blocked_address" });
		expect(seen).toHaveLength(0);
	});

	it("refuses a redirect to a metadata address", async () => {
		const { fetcher } = fetcherWith({ "feeds.example": "93.184.216.34" }, () => text("", 302, { location: "https://169.254.169.254/latest/meta-data" }));
		await expect(fetchFeed({ kind: "csv", url: "https://feeds.example/x.csv", collection: "", credential: null, cursor: null }, now, fetcher)).rejects.toMatchObject({ code: "blocked_address" });
	});

	it("refuses plain http and literal private addresses", async () => {
		const { fetcher } = fetcherWith({}, () => text("1.2.3.4"));
		await expect(fetchFeed({ kind: "txt", url: "http://feeds.example/x", collection: "", credential: null, cursor: null }, now, fetcher)).rejects.toBeInstanceOf(FeedFetchError);
		await expect(fetchFeed({ kind: "txt", url: "https://127.0.0.1/x", collection: "", credential: null, cursor: null }, now, fetcher)).rejects.toMatchObject({ code: "blocked_address" });
	});

	it("stops at the size limit", async () => {
		const { fetcher } = fetcherWith({ "feeds.example": "93.184.216.34" }, () => text("1.2.3.4\n".repeat(1_300_000)));
		await expect(fetchFeed({ kind: "txt", url: "https://feeds.example/big", collection: "", credential: null, cursor: null }, now, fetcher)).rejects.toBeInstanceOf(FeedFetchError);
	});

	it("sends the credential to the feed only, and a failure never carries it", async () => {
		const secret = "super-secret-feed-key-123";
		const { fetcher, seen } = fetcherWith({ "taxii.example": "93.184.216.34" }, () => text(`denied ${secret}`, 401));
		const err = await fetchFeed({ kind: "csv", url: "https://taxii.example/x", collection: "", credential: { apiKey: secret }, cursor: null }, now, fetcher).catch((e) => e);
		expect(err).toMatchObject({ code: "http_status", status: 401 });
		expect(JSON.stringify(err) + String(err.message)).not.toContain(secret);
		expect(seen[0].headers.Authorization).toBe(`Bearer ${secret}`);
	});

	it("reads TAXII 2.1 pages from the cursor and moves the cursor on", async () => {
		const pages = [
			{ more: true, next: "p2", objects: [{ type: "indicator", pattern_type: "stix", pattern: "[ipv4-addr:value = '1.2.3.4']", modified: "2027-02-10T00:00:00Z" }] },
			{ more: false, objects: [{ type: "indicator", pattern_type: "stix", pattern: "[domain-name:value = 'evil.example']", modified: "2027-02-12T00:00:00Z" }] },
		];
		let i = 0;
		const { fetcher, seen } = fetcherWith({ "taxii.example": "93.184.216.34" }, () => text(JSON.stringify(pages[i++]), 200, { "content-type": "application/taxii+json;version=2.1" }));
		const r = await fetchFeed({ kind: "taxii", url: "https://taxii.example/api1/", collection: "c1", credential: { username: "u", password: "p" }, cursor: "2027-02-01T00:00:00Z" }, now, fetcher);
		expect(r.indicators.map((x) => x.value)).toEqual(["1.2.3.4", "evil.example"]);
		expect(r.cursor).toBe("2027-02-12T00:00:00Z");
		expect(seen[0].url).toContain("/api1/collections/c1/objects/?limit=1000&added_after=2027-02-01T00%3A00%3A00Z");
		expect(seen[1].url).toContain("next=p2");
		expect(seen[0].headers.Accept).toBe("application/taxii+json;version=2.1");
		expect(seen[0].headers.Authorization).toMatch(/^Basic /);
	});

	it("reads a built-in feed from the catalogue's own URL", async () => {
		const { fetcher, seen } = fetcherWith({ "www.spamhaus.org": "93.184.216.34" }, () => text('{"cidr":"1.10.16.0/20","sblid":"SBL1"}\n{"type":"metadata"}\n'));
		const r = await fetchFeed({ kind: "builtin", url: "https://ignored.example/", collection: "spamhaus_drop_v4", credential: null, cursor: null }, now, fetcher);
		expect(seen[0].url).toBe("https://www.spamhaus.org/drop/drop_v4.json");
		expect(r.indicators).toEqual([{ type: "cidr", value: "1.10.16.0/20", description: "SBL1" }]);
	});
});
