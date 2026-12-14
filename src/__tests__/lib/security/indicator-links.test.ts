/**
 * @jest-environment node
 *
 * SHIELD: inline enrichment links — what counts as an indicator, that only
 * the validated indicator reaches the URL, and that private or reserved
 * addresses, trace-id-shaped hex in facts and anything else get no link.
 */
import { detectIndicator, enrichmentLinks, FACT_INDICATOR_KINDS, isNonPublicIpv4 } from "@/lib/security/indicator-links";

describe("detectIndicator", () => {
	it.each([
		["CVE-2021-44228", "cve", "CVE-2021-44228"],
		[" cve-2025-1234567 ", "cve", "CVE-2025-1234567"],
		["GHSA-f82v-jwr5-mffw", "ghsa", "GHSA-f82v-jwr5-mffw"],
		["d41d8cd98f00b204e9800998ecf8427e", "md5", "d41d8cd98f00b204e9800998ecf8427e"],
		["DA39A3EE5E6B4B0D3255BFEF95601890AFD80709", "sha1", "da39a3ee5e6b4b0d3255bfef95601890afd80709"],
		["e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "sha256", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
		["8.8.8.8", "ipv4", "8.8.8.8"],
		["2606:4700:4700::1111", "ipv6", "2606:4700:4700::1111"],
		["Evil.Example.ORG", "domain", "evil.example.org"],
	])("reads %s as %s", (raw, kind, value) => {
		expect(detectIndicator(raw)).toEqual({ kind, value });
	});

	it.each([
		"",
		"CVE-21-1",
		"GHSA-aaaa-bbbb-cccc",
		"10.0.0.1",
		"192.168.1.20",
		"172.16.4.4",
		"127.0.0.1",
		"169.254.169.254",
		"100.64.0.1",
		"203.0.113.9",
		"224.0.0.1",
		"8.8.8.08",
		"256.1.1.1",
		"::1",
		"fe80::1",
		"fd00::1",
		"::ffff:10.0.0.1",
		"2001:db8::1",
		"host.internal",
		"printer.local",
		"localhost",
		"https://example.com/x",
		"a b.com",
		"abc123",
		"evil.example.org/path?q=1",
	])("gives no indicator for %p", (raw) => {
		expect(detectIndicator(raw)).toBeNull();
	});

	it("honours the allowed kinds", () => {
		expect(detectIndicator("lodash.merge", FACT_INDICATOR_KINDS)).toBeNull();
		// A 32-hex trace id never leaves from a fact.
		expect(detectIndicator("4bf92f3577b34da6a3ce929d0e0e4736", FACT_INDICATOR_KINDS)).toBeNull();
		expect(detectIndicator("8.8.8.8", ["cve"])).toBeNull();
	});

	it("knows the reserved IPv4 ranges at their edges", () => {
		expect(isNonPublicIpv4([172, 15, 0, 1])).toBe(false);
		expect(isNonPublicIpv4([172, 32, 0, 1])).toBe(false);
		expect(isNonPublicIpv4([172, 31, 255, 255])).toBe(true);
		expect(isNonPublicIpv4([100, 63, 0, 1])).toBe(false);
	});
});

describe("enrichmentLinks", () => {
	it("builds OSV and CISA KEV links for a CVE", () => {
		expect(enrichmentLinks("CVE-2021-44228")).toEqual([
			{ source: "osv", href: "https://osv.dev/vulnerability/CVE-2021-44228" },
			{ source: "cisa_kev", href: "https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search_api_fulltext=CVE-2021-44228" },
		]);
	});

	it("builds GitHub and OSV links for a GHSA", () => {
		expect(enrichmentLinks("GHSA-f82v-jwr5-mffw").map((l) => l.href)).toEqual(["https://github.com/advisories/GHSA-f82v-jwr5-mffw", "https://osv.dev/vulnerability/GHSA-f82v-jwr5-mffw"]);
	});

	it("builds VirusTotal and AbuseIPDB for a public IP, VirusTotal for hashes and domains", () => {
		expect(enrichmentLinks("2606:4700:4700::1111").map((l) => l.href)).toEqual([
			"https://www.virustotal.com/gui/ip-address/2606%3A4700%3A4700%3A%3A1111",
			"https://www.abuseipdb.com/check/2606%3A4700%3A4700%3A%3A1111",
		]);
		expect(enrichmentLinks("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")).toEqual([
			{ source: "virustotal", href: "https://www.virustotal.com/gui/file/e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" },
		]);
		expect(enrichmentLinks("evil.example.org")).toEqual([{ source: "virustotal", href: "https://www.virustotal.com/gui/domain/evil.example.org" }]);
	});

	it("puts nothing but the indicator in the URL", () => {
		for (const raw of ["CVE-2021-44228", "8.8.8.8", "evil.example.org", "GHSA-f82v-jwr5-mffw"]) {
			for (const link of enrichmentLinks(raw)) {
				const url = new URL(link.href);
				expect(url.protocol).toBe("https:");
				expect(decodeURIComponent(link.href)).toContain(raw);
				expect(url.hash).toBe("");
			}
		}
		expect(enrichmentLinks("8.8.8.8?x=<script>")).toEqual([]);
	});
});
