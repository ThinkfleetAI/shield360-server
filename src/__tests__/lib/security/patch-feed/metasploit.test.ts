/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — the Metasploit Framework "exploit module
 * available" signal. Never downloads the real file: a small fixture shaped
 * like db/modules_metadata_base.json, with malformed entries, and mocked
 * fetches. Covers parsing (exploit and auxiliary only, CVE references only,
 * best rank, no-login, latest date, bounded names), the size cap and failed
 * reads, the stored columns, merging an advisory's CVE ids, and riskOrder
 * (KEV, then an excellent/great no-login module, then EPSS, ...).
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { riskOrder } from "@/lib/security/patch-feed/auto-protect";
import { signalsFor, type Exposure } from "@/lib/security/patch-feed/exposure";
import { msfColumns, msfFromRow } from "@/lib/security/patch-feed/import-store";
import { fetchMetasploit, isReadyExploit, MAX_MSF_BYTES, MAX_MSF_NAMES, MSF_URL, parseMetasploit, type MsfSignal } from "@/lib/security/patch-feed/metasploit";

const MSF_FIXTURE: Record<string, unknown> = {
	"exploit_multi/http/struts2_content_type_ognl": {
		fullname: "exploit/multi/http/struts2_content_type_ognl",
		type: "exploit",
		rank: 600,
		disclosure_date: "2017-03-07",
		references: ["CVE-2017-5638", "URL-https://example.com", "EDB-41570"],
		post_auth: false,
		check: true,
	},
	"auxiliary_scanner/http/struts2_check": { fullname: "auxiliary/scanner/http/struts2_check", type: "auxiliary", rank: 300, disclosure_date: "2017-04-01", references: ["cve-2017-5638"], post_auth: true },
	"exploit_linux/http/app_rce_auth": { fullname: "exploit/linux/http/app_rce_auth", type: "exploit", rank: 500, disclosure_date: "2021-05-01", references: ["CVE-2021-1111", "CVE-2021-2222"], post_auth: true },
	"post_windows/gather/creds": { fullname: "post/windows/gather/creds", type: "post", rank: 600, references: ["CVE-2020-9999"], post_auth: false },
	"payload_x": { fullname: "payload/x", type: "payload", references: ["CVE-2020-9998"] },
	"exploit_no_refs": { fullname: "exploit/no/refs", type: "exploit", rank: 600, post_auth: false },
	"exploit_bad_refs": { fullname: "exploit/bad/refs", type: "exploit", rank: 600, references: "CVE-2020-1234" },
	"exploit_bad_name": { fullname: "exploit/<script>", type: "exploit", rank: 600, references: ["CVE-2020-1235"] },
	"exploit_not_cve": { fullname: "exploit/osvdb/only", type: "exploit", rank: 600, references: ["OSVDB-1", "CVE-12-1"] },
	"exploit_bad_rank": { fullname: "exploit/linux/http/bad_rank", type: "exploit", rank: "excellent", disclosure_date: "not a date", references: ["CVE-2022-3333"], post_auth: "no" },
	broken: null,
	alsoBroken: 42,
};

describe("parseMetasploit", () => {
	it("keeps exploit and auxiliary modules with CVE references, per CVE", () => {
		const out = parseMetasploit(MSF_FIXTURE)!;
		expect(Array.from(out.keys()).sort()).toEqual(["CVE-2017-5638", "CVE-2021-1111", "CVE-2021-2222", "CVE-2022-3333"]);
		expect(out.get("CVE-2017-5638")).toEqual({
			modules: 2,
			bestRank: 600,
			noLogin: true,
			latest: "2017-04-01",
			names: ["exploit/multi/http/struts2_content_type_ognl", "auxiliary/scanner/http/struts2_check"],
		});
		expect(out.get("CVE-2021-1111")).toEqual({ modules: 1, bestRank: 500, noLogin: false, latest: "2021-05-01", names: ["exploit/linux/http/app_rce_auth"] });
		// A rank, date or post_auth of the wrong type is ignored, not trusted.
		expect(out.get("CVE-2022-3333")).toEqual({ modules: 1, bestRank: null, noLogin: false, latest: null, names: ["exploit/linux/http/bad_rank"] });
	});

	it("bounds the module names kept per CVE, best rank first", () => {
		const many: Record<string, unknown> = {};
		for (let i = 0; i < MAX_MSF_NAMES + 4; i++) many[`m${i}`] = { fullname: `exploit/x/m${String(i).padStart(2, "0")}`, type: "exploit", rank: i === 7 ? 600 : 300, references: ["CVE-2024-0001"], post_auth: true };
		const s = parseMetasploit(many)!.get("CVE-2024-0001")!;
		expect(s.modules).toBe(MAX_MSF_NAMES + 4);
		expect(s.names).toHaveLength(MAX_MSF_NAMES);
		expect(s.names[0]).toBe("exploit/x/m07");
	});

	it("refuses what is not the module metadata document", () => {
		expect(parseMetasploit(null)).toBeNull();
		expect(parseMetasploit([])).toBeNull();
		expect(parseMetasploit("x")).toBeNull();
		expect(parseMetasploit({})!.size).toBe(0);
	});
});

describe("fetchMetasploit", () => {
	it("reads the raw GitHub file with a GET and no redirects", async () => {
		const fetchImpl = jest.fn(async () => Response.json(MSF_FIXTURE));
		const out = await fetchMetasploit(fetchImpl as unknown as typeof fetch);
		expect(out!.get("CVE-2017-5638")!.bestRank).toBe(600);
		expect(fetchImpl).toHaveBeenCalledWith(MSF_URL, expect.objectContaining({ method: "GET", redirect: "error" }));
	});

	it("returns null on an error status, malformed JSON, a wrong shape or a file over the size cap", async () => {
		const status = jest.fn(async () => new Response("no", { status: 404 }));
		expect(await fetchMetasploit(status as unknown as typeof fetch)).toBeNull();
		const malformed = jest.fn(async () => new Response("{not json", { status: 200 }));
		expect(await fetchMetasploit(malformed as unknown as typeof fetch)).toBeNull();
		const wrong = jest.fn(async () => Response.json([1, 2]));
		expect(await fetchMetasploit(wrong as unknown as typeof fetch)).toBeNull();
		const big = jest.fn(async () => new Response("{}", { status: 200, headers: { "content-length": String(MAX_MSF_BYTES + 1) } }));
		expect(await fetchMetasploit(big as unknown as typeof fetch)).toBeNull();
		const down = jest.fn(async () => {
			throw new TypeError("network");
		});
		expect(await fetchMetasploit(down as unknown as typeof fetch)).toBeNull();
	});
});

describe("stored columns", () => {
	it("round-trips a signal and clears a CVE no module references any more", () => {
		const s: MsfSignal = { modules: 2, bestRank: 600, noLogin: true, latest: "2017-04-01", names: ["exploit/a"] };
		const cols = msfColumns(s);
		expect(cols).toEqual({ msfModules: 2, msfBestRank: 600, msfNoLogin: true, msfLatest: new Date("2017-04-01T00:00:00Z"), msfNames: ["exploit/a"] });
		expect(msfFromRow(cols)).toEqual(s);
		expect(msfColumns(null)).toEqual({ msfModules: 0, msfBestRank: null, msfNoLogin: false, msfLatest: null, msfNames: [] });
		expect(msfFromRow(msfColumns(null))).toBeNull();
		expect(msfFromRow({})).toBeNull();
	});

	it("takes an advisory's strongest module among its CVE ids", () => {
		const weak: MsfSignal = { modules: 3, bestRank: 600, noLogin: false, latest: null, names: ["a"] };
		const ready: MsfSignal = { modules: 1, bestRank: 500, noLogin: true, latest: null, names: ["b"] };
		const sig = (msf: MsfSignal | null) => ({ kev: false, kevDateAdded: null, epss: null, epssPercentile: null, msf });
		expect(signalsFor(["CVE-2024-1", "cve-2024-2"], { "CVE-2024-1": sig(weak), "CVE-2024-2": sig(ready) }).metasploit).toEqual(ready);
		expect(signalsFor(["CVE-2024-1"], { "CVE-2024-1": sig(null) })).toEqual({ kev: null, epss: null });
	});
});

describe("isReadyExploit", () => {
	it.each([
		[{ bestRank: 600, noLogin: true }, true],
		[{ bestRank: 500, noLogin: true }, true],
		[{ bestRank: 400, noLogin: true }, false],
		[{ bestRank: 600, noLogin: false }, false],
		[{ bestRank: null, noLogin: true }, false],
		[null, false],
		[undefined, false],
	])("%j → %s", (msf, want) => {
		expect(isReadyExploit(msf)).toBe(want);
	});
});

const exp = (advisory: string, over: Partial<Exposure> = {}): Exposure =>
	({ advisory, aliases: [], title: advisory, severity: "medium", ecosystem: "npm", packages: [], ranges: [], references: [], protections: { edge: [], sdk: [] }, assets: [], resolved: false, firstSeen: "", lastSeen: "", origins: [], osv: [], cvss: null, kev: null, epss: null, coverage: "upgrade", ...over }) as Exposure;
const msf = (bestRank: number | null, noLogin: boolean): MsfSignal => ({ modules: 1, bestRank, noLogin, latest: null, names: [] });

describe("riskOrder", () => {
	it.each<[string, Partial<Exposure>, Partial<Exposure>]>([
		["KEV beats a ready Metasploit module", { kev: { dateAdded: null } }, { metasploit: msf(600, true), epss: { score: 0.9, percentile: 0.99 } }],
		["an excellent no-login module beats a high EPSS", { metasploit: msf(600, true) }, { epss: { score: 0.97, percentile: 0.99 } }],
		["a great no-login module beats a high EPSS", { metasploit: msf(500, true) }, { epss: { score: 0.97, percentile: 0.99 }, severity: "critical" }],
		["a good no-login module does not beat EPSS", { epss: { score: 0.2, percentile: 0.9 } }, { metasploit: msf(400, true) }],
		["a post-auth excellent module does not beat EPSS", { epss: { score: 0.2, percentile: 0.9 } }, { metasploit: msf(600, false) }],
		["EPSS beats severity", { epss: { score: 0.2, percentile: 0.9 } }, { severity: "critical" }],
		["severity beats CVSS", { severity: "critical", cvss: 5 }, { severity: "high", cvss: 9.8 }],
		["CVSS breaks a severity tie", { cvss: 9.8 }, { cvss: 5 }],
		["the advisory id breaks the rest", {}, {}],
	])("%s", (_name, first, second) => {
		const a = exp("CVE-A", first);
		const b = exp("CVE-B", second);
		expect([b, a].sort(riskOrder).map((e) => e.advisory)).toEqual(["CVE-A", "CVE-B"]);
		expect(riskOrder(a, b)).toBeLessThan(0);
		expect(riskOrder(b, a)).toBeGreaterThan(0);
	});
});
