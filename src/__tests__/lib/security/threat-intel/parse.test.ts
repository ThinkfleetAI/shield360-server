/**
 * @jest-environment node
 *
 * SHIELD: threat intel — every value from a feed or a person is normalised
 * or dropped: addresses, networks (host bits cleared), domains, URLs and
 * hashes; CSV, TXT, JSON lines and STIX 2.1 indicator patterns; expiry; and
 * feed bodies (https only, no credentials in the URL, built-ins from the
 * catalogue).
 */

import {
	canonicalCidr,
	expiryOf,
	isExpired,
	normaliseIndicator,
	parseFeedInput,
	parseJsonLines,
	parseList,
	parseManualInput,
	parseStixBundle,
	parseStixPattern,
} from "@/lib/security/threat-intel/parse";

const now = new Date("2027-02-15T10:00:00Z");

describe("normaliseIndicator", () => {
	it.each([
		["203.0.113.7", { type: "ip", value: "203.0.113.7" }],
		["::FFFF:203.0.113.7", { type: "ip", value: "203.0.113.7" }],
		["2001:DB8:0:0:0:0:0:1", { type: "ip", value: "2001:db8::1" }],
		["203.0.113.77/24", { type: "cidr", value: "203.0.113.0/24" }],
		["203.0.113.7/32", { type: "ip", value: "203.0.113.7" }],
		["Evil.Example.", { type: "domain", value: "evil.example" }],
		["evil[.]example", { type: "domain", value: "evil.example" }],
		["hxxps://bad[.]example/login#x", { type: "url", value: "https://bad.example/login" }],
		["D41D8CD98F00B204E9800998ECF8427E", { type: "md5", value: "d41d8cd98f00b204e9800998ecf8427e" }],
		["e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", { type: "sha256", value: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" }],
	])("%s", (raw, want) => expect(normaliseIndicator(raw)).toEqual(want));

	it.each(["", "not a thing", "300.1.1.1", "1.2.3.4/33", "localhost", "ftp://x.example/", "https://user:pw@x.example/", "-bad-.example", "a.123", "203.000.113.007"])("drops %j", (raw) => {
		expect(normaliseIndicator(raw)).toBeNull();
	});

	it("checks a value against the type given", () => {
		expect(normaliseIndicator("evil.example", "ip")).toBeNull();
		expect(normaliseIndicator("10.0.0.0/8", "cidr")).toEqual({ type: "cidr", value: "10.0.0.0/8" });
		expect(canonicalCidr("2001:db8::1/48")).toBe("2001:db8::/48");
	});
});

describe("lists", () => {
	it("reads a text list with comments and trailing notes, de-duplicated", () => {
		const r = parseList("# Feodo\n1.2.3.4\n1.2.3.4\n5.6.7.0/24 ; SBL1\n\nnot-valid\n", "txt");
		expect(r.indicators.map((i) => i.value)).toEqual(["1.2.3.4", "5.6.7.0/24"]);
		expect(r.skipped).toBe(1);
	});

	it("reads a CSV by its header: value, type, confidence, description", () => {
		const r = parseList('indicator,type,confidence,description\n"evil.example",domain,90,"Phishing, kit"\n1.2.3.4,ip,abc,\n', "csv");
		expect(r.indicators).toEqual([
			{ type: "domain", value: "evil.example", confidence: 90, description: "Phishing, kit" },
			{ type: "ip", value: "1.2.3.4", confidence: undefined },
		]);
	});

	it("reads a CSV without a header by its first indicator cell", () => {
		const r = parseList("2027-01-01,1.2.3.4,botnet\n2027-01-01,evil.example,x\n", "csv");
		expect(r.indicators.map((i) => i.value)).toEqual(["1.2.3.4", "evil.example"]);
	});

	it("stops at the cap and says so", () => {
		const r = parseList("1.1.1.1\n2.2.2.2\n3.3.3.3\n", "txt", 2);
		expect(r.indicators).toHaveLength(2);
		expect(r.truncated).toBe(true);
	});

	it("reads Spamhaus DROP JSON lines and skips the metadata line", () => {
		const r = parseJsonLines('{"cidr":"1.10.16.0/20","sblid":"SBL256894","rir":"apnic"}\n{"type":"metadata","timestamp":1}\nnot json\n');
		expect(r.indicators).toEqual([{ type: "cidr", value: "1.10.16.0/20", description: "SBL256894" }]);
		expect(r.skipped).toBe(1);
	});
});

describe("STIX 2.1", () => {
	it("reads equality and network comparisons joined by OR", () => {
		expect(parseStixPattern("[ipv4-addr:value = '198.51.100.1'] OR [domain-name:value = 'evil.example']")).toEqual([
			{ type: "ip", value: "198.51.100.1" },
			{ type: "domain", value: "evil.example" },
		]);
		expect(parseStixPattern("[ipv4-addr:value ISSUBSET '198.51.100.0/24']")).toEqual([{ type: "cidr", value: "198.51.100.0/24" }]);
		expect(parseStixPattern("[file:hashes.'SHA-256' = 'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855']")[0].type).toBe("sha256");
		expect(parseStixPattern("[url:value = 'https://bad.example/x']")).toEqual([{ type: "url", value: "https://bad.example/x" }]);
	});

	it("skips patterns about combinations it cannot read whole", () => {
		expect(parseStixPattern("[ipv4-addr:value = '1.2.3.4' AND network-traffic:dst_port = 443]")).toEqual([]);
		expect(parseStixPattern("[process:name = 'evil.exe']")).toEqual([]);
		expect(parseStixPattern("[ipv4-addr:value = '1.2.3.4'] FOLLOWEDBY [domain-name:value = 'x.example']")).toEqual([]);
	});

	it("reads a bundle's indicators with confidence and valid_until, skipping revoked and expired ones", () => {
		const bundle = {
			type: "bundle",
			objects: [
				{ type: "indicator", pattern_type: "stix", pattern: "[ipv4-addr:value = '1.2.3.4']", confidence: 80, name: "C2", valid_until: "2027-03-01T00:00:00Z" },
				{ type: "indicator", pattern_type: "stix", pattern: "[ipv4-addr:value = '5.6.7.8']", revoked: true },
				{ type: "indicator", pattern_type: "stix", pattern: "[ipv4-addr:value = '9.9.9.9']", valid_until: "2027-01-01T00:00:00Z" },
				{ type: "indicator", pattern_type: "sigma", pattern: "title: x" },
				{ type: "malware", name: "x" },
			],
		};
		const r = parseStixBundle(JSON.stringify(bundle), now);
		expect(r.indicators).toEqual([{ type: "ip", value: "1.2.3.4", confidence: 80, description: "C2", expiresAt: new Date("2027-03-01T00:00:00Z") }]);
		expect(r.skipped).toBe(3);
		expect(parseStixBundle("{not json", now).indicators).toEqual([]);
	});
});

describe("expiry", () => {
	it("is the feed's own date when later than now, else the TTL", () => {
		expect(expiryOf({ type: "ip", value: "1.2.3.4", expiresAt: new Date("2027-03-01T00:00:00Z") }, 30, now).toISOString()).toBe("2027-03-01T00:00:00.000Z");
		expect(expiryOf({ type: "ip", value: "1.2.3.4" }, 2, now).toISOString()).toBe("2027-02-17T10:00:00.000Z");
		expect(isExpired(new Date("2027-02-15T09:59:59Z"), now)).toBe(true);
		expect(isExpired(null, now)).toBe(false);
	});
});

describe("feed bodies", () => {
	it("needs https without credentials in the URL", () => {
		expect(parseFeedInput({ kind: "csv", name: "x", url: "http://feeds.example/list.csv" })).toMatchObject({ ok: false, field: "url" });
		expect(parseFeedInput({ kind: "csv", name: "x", url: "https://u:p@feeds.example/list.csv" })).toMatchObject({ ok: false, field: "url" });
		expect(parseFeedInput({ kind: "csv", name: "x", url: "file:///etc/passwd" })).toMatchObject({ ok: false, field: "url" });
		expect(parseFeedInput({ kind: "csv", name: "x", url: "https://feeds.example/list.csv" })).toMatchObject({ ok: true });
	});

	it("takes a built-in feed's URL and refresh from the catalogue, never the body", () => {
		const r = parseFeedInput({ kind: "builtin", collection: "spamhaus_drop_v4", url: "https://attacker.example/", refreshMinutes: 60 });
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.value.url).toBe("https://www.spamhaus.org/drop/drop_v4.json");
			// Spamhaus asks for at most one download a day.
			expect(r.value.refreshMinutes).toBe(1440);
		}
		expect(parseFeedInput({ kind: "builtin", collection: "urlhaus" })).toMatchObject({ ok: false, field: "collection" });
		expect(parseFeedInput({ kind: "builtin", collection: "feodo_recommended", credential: { apiKey: "k" } })).toMatchObject({ ok: false, field: "credential" });
	});

	it("checks TAXII collections and credentials", () => {
		const r = parseFeedInput({ kind: "taxii", name: "TAXII", url: "https://taxii.example/api1", collection: "91a7b528-80eb-42ed-a74d-c6fbd5a26116", credential: { username: "u", password: "p" } });
		expect(r.ok && r.value.url).toBe("https://taxii.example/api1/");
		expect(parseFeedInput({ kind: "taxii", name: "T", url: "https://taxii.example/", collection: "../x" })).toMatchObject({ ok: false, field: "collection" });
		expect(parseFeedInput({ kind: "taxii", name: "T", url: "https://taxii.example/", collection: "c", credential: { password: "p" } })).toMatchObject({ ok: false, field: "credential" });
	});

	it("reads a manual list and reports what is not an indicator", () => {
		const r = parseManualInput({ values: "1.2.3.4\nnope\nevil.example\n1.2.3.4", confidence: 60, expiresInDays: 7 });
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.value.indicators.map((i) => i.value)).toEqual(["1.2.3.4", "evil.example"]);
			expect(r.value.rejected).toEqual(["nope"]);
		}
		expect(parseManualInput({ values: ["nope"] })).toMatchObject({ ok: false, field: "values" });
		expect(parseManualInput({ values: "1.2.3.4", confidence: 101 })).toMatchObject({ ok: false, field: "confidence" });
		expect(parseManualInput({ values: "1.2.3.4", expiresInDays: 0 })).toMatchObject({ ok: false, field: "expiresInDays" });
	});
});
