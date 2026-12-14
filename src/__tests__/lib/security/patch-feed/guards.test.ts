/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — CVE function guards, the generator. An advisory
 * gives guards from the curated map (by its ids) and from the functions OSV
 * names (checked by its CWE ids); never a guess. Guards are monitor-only
 * sink rules with the advisory's CVE ids, ids by the contract's pattern (at
 * most 59 characters), and the advisory's affected ranges as `versions`.
 */
import { checkForCwe, CURATED_GUARDS, guardId, guardsForAdvisory, guardVersions, isGuardId, MAX_VERSION_RANGES, osvAffectedFunctions, parseGuardRule, type GuardAdvisory } from "@/lib/security/patch-feed/guards";
import { normalizeOsvRecord } from "@/lib/security/patch-feed/osv-normalize";
import { catalogEntries } from "@/lib/security/patch-feed/imported";

const advisory = (over: Partial<GuardAdvisory> = {}): GuardAdvisory => ({
	id: "CVE-2021-23337",
	aliases: ["GHSA-35jh-r3h4-6jhm"],
	ecosystem: "npm",
	packages: ["lodash"],
	title: "Command Injection in lodash",
	ranges: [["0", "4.17.21"]],
	cwe: ["CWE-77", "CWE-94"],
	...over,
});

describe("guardsForAdvisory: the curated map", () => {
	it("gives the contract's lodash template guard", () => {
		const [g] = guardsForAdvisory(advisory());
		expect(g.source).toBe("curated");
		expect(g.package).toBe("lodash");
		expect(g.rule).toEqual({
			id: "guard.cve_2021_23337.lodash_template",
			title: "lodash template code injection through the variable option (CVE-2021-23337)",
			cves: ["CVE-2021-23337", "GHSA-35jh-r3h4-6jhm"],
			runtimes: ["node"],
			module: "lodash",
			target: "template",
			check: "code",
			arg: 1,
			field: "variable",
			versions: [["0", "4.17.21"]],
			action: "monitor",
		});
	});

	it("matches by alias, and only the entries of the advisory's ids", () => {
		const guards = guardsForAdvisory(advisory({ id: "GHSA-p6mc-m468-83gw", aliases: ["CVE-2020-8203"], ranges: [["3.7.0", "4.17.19"]] }));
		expect(guards.map((g) => g.rule.target).sort()).toEqual(["set", "setWith", "zipObjectDeep"]);
		expect(guards.every((g) => g.rule.check === "proto" && g.rule.cves[0] === "CVE-2020-8203")).toBe(true);
		expect(guards.find((g) => g.rule.target === "set")?.rule.arg).toBe(1);
	});

	it("gives a budget guard its maxLength, and a deser guard its format", () => {
		const redos = guardsForAdvisory(advisory({ id: "CVE-2020-28500", aliases: [] }));
		expect(redos.map((g) => [g.rule.target, g.rule.check, g.rule.maxLength])).toEqual([
			["toNumber", "budget", 10000],
			["trim", "budget", 10000],
			["trimEnd", "budget", 10000],
		]);
		const [yaml] = guardsForAdvisory({ ...advisory(), id: "CVE-2020-14343", aliases: [], ecosystem: "pypi", packages: ["PyYAML"], ranges: [["0", "5.4"]] });
		expect(yaml.rule).toMatchObject({ module: "yaml", target: "load", check: "deser", format: "yaml", runtimes: ["python"] });
	});

	it("names a method of a Python class by its dotted target", () => {
		const guards = guardsForAdvisory({ ...advisory(), id: "CVE-2024-56326", aliases: [], ecosystem: "pypi", packages: ["Jinja2"], ranges: [["0", "3.1.5"]] });
		expect(guards.map((g) => g.rule)).toEqual([expect.objectContaining({ module: "jinja2", target: "Environment.from_string", check: "input", id: "guard.cve_2024_56326.jinja2_environment_from_string" })]);
	});

	it("gives nothing for another package, another ecosystem, or an advisory without a named function", () => {
		expect(guardsForAdvisory(advisory({ packages: ["underscore"] }))).toEqual([]);
		expect(guardsForAdvisory(advisory({ ecosystem: "go" }))).toEqual([]);
		expect(guardsForAdvisory(advisory({ id: "CVE-2099-0001", aliases: [] }))).toEqual([]);
	});

	it("every curated entry gives one valid guard for its own ids", () => {
		for (const entry of CURATED_GUARDS) {
			const guards = guardsForAdvisory({ id: entry.ids[0], aliases: entry.ids.slice(1), ecosystem: entry.ecosystem, packages: [entry.package], title: "t", ranges: [["0", "1.0.0"]] });
			const mine = guards.filter((g) => g.rule.module === entry.module && g.rule.target === entry.target);
			expect(mine).toHaveLength(1);
			expect(parseGuardRule(mine[0].rule)).toEqual(mine[0].rule);
			expect(isGuardId(mine[0].rule.id)).toBe(true);
		}
	});
});

describe("guardsForAdvisory: functions OSV names", () => {
	it("checks a named function by the advisory's CWE ids", () => {
		const guards = guardsForAdvisory(advisory({ id: "CVE-2099-0002", aliases: [], packages: ["tinylib"], cwe: ["CWE-1321"], functions: [{ package: "tinylib", module: "tinylib", target: "deepSet" }] }));
		expect(guards).toEqual([{ package: "tinylib", source: "osv", rule: expect.objectContaining({ module: "tinylib", target: "deepSet", check: "proto", arg: 0, id: "guard.cve_2099_0002.tinylib_deepset" }) }]);
	});

	it("takes a function the curated map also names from the map", () => {
		const guards = guardsForAdvisory(advisory({ functions: [{ package: "lodash", module: "lodash", target: "template" }] }));
		expect(guards).toHaveLength(1);
		expect(guards[0]).toMatchObject({ source: "curated", rule: { arg: 1, field: "variable" } });
	});

	it("never guesses a deserialization format: a 502 function gets the input check", () => {
		const [g] = guardsForAdvisory(advisory({ id: "CVE-2099-0003", aliases: [], packages: ["x"], cwe: ["CWE-502"], functions: [{ package: "x", module: "x", target: "load" }] }));
		expect(g.rule.check).toBe("input");
	});

	it("reads affected_functions and imports[].symbols from an OSV record, and keeps them through the catalog", () => {
		const record = {
			id: "PYSEC-2099-1",
			modified: "2026-11-01T00:00:00Z",
			aliases: ["CVE-2099-0004"],
			database_specific: { cwe_ids: ["CWE-918"] },
			affected: [
				{
					package: { ecosystem: "PyPI", name: "Fetchy" },
					ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "0" }, { fixed: "2.0" }] }],
					ecosystem_specific: { affected_functions: ["fetchy.client.Session.get", "fetchy.get", "bad name", 7], imports: [{ path: "fetchy.compat", symbols: ["urlopen", "__proto__"] }] },
				},
			],
		};
		const norm = normalizeOsvRecord(record)!;
		expect(norm.advisories[0].functions).toEqual([
			{ module: "fetchy.client", target: "Session.get" },
			{ module: "fetchy", target: "get" },
			{ module: "fetchy.compat", target: "urlopen" },
		]);
		const [entry] = catalogEntries([], norm.advisories);
		const guards = guardsForAdvisory(entry.advisory);
		expect(guards.map((g) => [g.rule.module, g.rule.target, g.rule.check])).toEqual([
			["fetchy.client", "Session.get", "ssrf"],
			["fetchy", "get", "ssrf"],
			["fetchy.compat", "urlopen", "ssrf"],
		]);
		expect(guards[0].rule.versions).toEqual([["0", "2.0"]]);
	});

	it("reads npm names with or without the package prefix, and ignores Go and bad input", () => {
		expect(osvAffectedFunctions({ ecosystem_specific: { affected_functions: ["pkg.render", "compile", "a.b.c.d.e"] } }, "npm", "pkg")).toEqual([
			{ module: "pkg", target: "render" },
			{ module: "pkg", target: "compile" },
		]);
		expect(osvAffectedFunctions({ ecosystem_specific: { imports: [{ path: "golang.org/x/net/html", symbols: ["Parse"] }] } }, "go", "golang.org/x/net")).toEqual([]);
		expect(osvAffectedFunctions(null, "npm", "pkg")).toEqual([]);
		expect(osvAffectedFunctions({ ecosystem_specific: "nope", database_specific: { affected_functions: "x" } }, "npm", "pkg")).toEqual([]);
	});
});

describe("CWE fallback", () => {
	it.each([
		[["CWE-1321"], "proto"],
		[["CWE-1333"], "budget"],
		[["CWE-400"], "budget"],
		[["CWE-770"], "budget"],
		[["CWE-94"], "code"],
		[["CWE-95"], "code"],
		[["CWE-78"], "command"],
		[["CWE-22"], "path"],
		[["CWE-918"], "ssrf"],
		[["CWE-502"], "deser"],
		[["CWE-611"], "xml"],
		[["CWE-89"], "sql"],
		[["CWE-943"], "nosql"],
		[["CWE-79"], "input"],
		[[], "input"],
		[["CWE-400", "CWE-1321"], "proto"],
	])("%j -> %s", (cwe, check) => {
		expect(checkForCwe(cwe as string[])).toBe(check);
	});
});

describe("versions and ids", () => {
	it("keeps bounded ranges, and drops versions when a range is open or unreadable", () => {
		expect(guardVersions([["0", "4.17.21"], ["5.0.0", "5.0.3"]])).toEqual([["0", "4.17.21"], ["5.0.0", "5.0.3"]]);
		expect(guardVersions([["0", null]])).toBeUndefined();
		expect(guardVersions([["0", "1.0"], ["2.0", null]])).toBeUndefined();
		expect(guardVersions([["0", "bad version!"]])).toBeUndefined();
		expect(guardVersions([])).toBeUndefined();
		expect(guardVersions(Array.from({ length: MAX_VERSION_RANGES + 1 }, (_, i) => [`${i}.0`, `${i}.1`] as [string, string]))).toBeUndefined();
		const [g] = guardsForAdvisory(advisory({ ranges: [["0", null]] }));
		expect(g.rule.versions).toBeUndefined();
	});

	it("builds ids by the contract's pattern, clipped to 59 characters with a stable suffix", () => {
		expect(guardId("CVE-2021-23337", "lodash", "template")).toBe("guard.cve_2021_23337.lodash_template");
		const long = guardId("GHSA-xxxx-yyyy-zzzz", "@scope/some-really-long-package-name", "Client.prototype.requestWithRetries");
		const other = guardId("GHSA-xxxx-yyyy-zzzz", "@scope/some-really-long-package-name", "Client.prototype.requestWithTimeouts");
		expect(long.length).toBeLessThanOrEqual(59);
		expect(isGuardId(long)).toBe(true);
		expect(long).not.toBe(other);
		expect(guardId("CVE-2021-23337", "lodash", "template")).toBe(guardId("CVE-2021-23337", "lodash", "template"));
	});

	it("carries a GitHub advisory id (lower case, as the SDKs read it) when there is no CVE id", () => {
		const [g] = guardsForAdvisory(advisory({ id: "GHSA-8J8C-7JFH-H6HX", aliases: [], packages: ["js-yaml"], ranges: [["0", "3.13.1"]] }));
		expect(g.rule).toMatchObject({ id: "guard.ghsa_8j8c_7jfh_h6hx.js_yaml_load", cves: ["GHSA-8j8c-7jfh-h6hx"], check: "deser", format: "yaml" });
	});

	it("gives no guard to an advisory with neither a CVE nor a GitHub advisory id", () => {
		expect(guardsForAdvisory(advisory({ id: "PYSEC-2099-1", aliases: ["OSV-2099-2"], packages: ["tinylib"], functions: [{ package: "tinylib", module: "tinylib", target: "run" }] }))).toEqual([]);
	});
});

describe("parseGuardRule", () => {
	const good = guardsForAdvisory(advisory())[0].rule;

	it("accepts a guard and drops unknown fields", () => {
		expect(parseGuardRule({ ...good, extra: 1 })).toEqual(good);
	});

	it.each([
		["block action", { action: "block" }],
		["no cves", { cves: [] }],
		["bad id", { id: "Guard.Lodash" }],
		["not a CVE or GHSA id", { cves: ["PYSEC-2021-1"] }],
		["too many ids", { cves: Array.from({ length: 17 }, (_, i) => `CVE-2021-${String(10000 + i)}`) }],
		["id too long", { id: `guard.cve.${"a".repeat(60)}` }],
		["unknown check", { check: "magic" }],
		["no runtimes", { runtimes: [] }],
		["refused target", { target: "constructor" }],
		["deep target", { target: "a.b.c.d.e" }],
		["budget fields on code", { maxLength: 10 }],
		["bad versions", { versions: [["0"]] }],
		["empty title", { title: "" }],
	])("refuses %s", (_, patch) => {
		expect(parseGuardRule({ ...good, ...patch })).toBeNull();
	});

	it("checks the new checks' parameters", () => {
		const base = { ...good, field: undefined, arg: 0 };
		expect(parseGuardRule({ ...base, check: "budget" })).toBeNull();
		expect(parseGuardRule({ ...base, check: "budget", maxLength: 0 })).toBeNull();
		expect(parseGuardRule({ ...base, check: "budget", maxLength: 10_000_001 })).toBeNull();
		expect(parseGuardRule({ ...base, check: "budget", maxLength: 100, maxMs: 50 })).toMatchObject({ check: "budget", maxLength: 100, maxMs: 50 });
		expect(parseGuardRule({ ...base, check: "input", minLength: 12, pattern: "^[a-z]+$" })).toMatchObject({ check: "input", minLength: 12, pattern: "^[a-z]+$" });
		expect(parseGuardRule({ ...base, check: "input", minLength: 4097 })).toBeNull();
		expect(parseGuardRule({ ...base, check: "code", minLength: 8 })).toBeNull();
		expect(parseGuardRule({ ...base, versions: [] })?.versions).toBeUndefined();
		expect(parseGuardRule({ ...base, check: "input", pattern: "(?=x)" })).toBeNull();
		expect(parseGuardRule({ ...base, check: "input", pattern: "(a)\\1" })).toBeNull();
		expect(parseGuardRule({ ...base, check: "input", pattern: "(" })).toBeNull();
		expect(parseGuardRule({ ...base, check: "proto", format: "yaml" })).toBeNull();
		expect(parseGuardRule({ ...base, check: "deser" })).toBeNull();
	});

	it("never throws on junk", () => {
		for (const junk of [null, undefined, 1, "x", [], { id: 1 }]) expect(parseGuardRule(junk)).toBeNull();
	});
});
