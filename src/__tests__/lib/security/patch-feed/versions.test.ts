/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — version order per ecosystem (SemVer for npm and
 * crates.io, Go with pseudo-versions, PEP 440, Maven, NuGet, Composer) and
 * OSV's affected-range evaluation (introduced / fixed / last_affected /
 * limit, "0", listed versions), the fixed release above a version, and the
 * ranges shown to people.
 */
import { compareComposer, compareIn, compareMaven, compareNuget, comparePep440, compareSemver, inRangeIn, osvAffects, osvDisplayRanges, osvFixedFor, type OsvRange } from "@/lib/security/patch-feed/versions";

/** Every adjacent pair in ascending order compares as less, and each equals itself. */
function expectAscending(compare: (a: string, b: string) => number | null, versions: string[]) {
	for (let i = 0; i < versions.length - 1; i += 1) {
		expect([versions[i], versions[i + 1], compare(versions[i], versions[i + 1])]).toEqual([versions[i], versions[i + 1], -1]);
		expect([versions[i + 1], versions[i], compare(versions[i + 1], versions[i])]).toEqual([versions[i + 1], versions[i], 1]);
	}
	for (const v of versions) expect(compare(v, v)).toBe(0);
}

describe("SemVer (npm, crates.io)", () => {
	it("orders pre-releases field by field, before the release", () => {
		expectAscending(compareSemver, ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0", "1.0.1", "1.2.0", "1.10.0", "2.0.0"]);
	});

	it("ignores build metadata and a leading v, and pads short versions", () => {
		expect(compareSemver("1.0.0+build.5", "1.0.0")).toBe(0);
		expect(compareSemver("v2.0", "2.0.0")).toBe(0);
		expect(compareSemver("latest", "1.0.0")).toBeNull();
	});
});

describe("Go", () => {
	it("orders pseudo-versions by their timestamp, before the release they precede", () => {
		expectAscending((a, b) => compareIn("go", a, b), [
			"v0.0.0-20200101000000-aaaaaaaaaaaa",
			"v0.0.0-20210101000000-bbbbbbbbbbbb",
			"v0.1.0",
			"v1.2.3",
			"v1.2.4-0.20220101000000-cccccccccccc",
			"v1.2.4",
		]);
	});

	it("compares OSV's v-less versions with the SDK's v-prefixed ones, ignoring +incompatible", () => {
		expect(compareIn("go", "v1.9.1", "1.9.1")).toBe(0);
		expect(compareIn("go", "v2.0.0+incompatible", "2.0.0")).toBe(0);
	});
});

describe("PEP 440 (PyPI)", () => {
	it("orders dev, pre, final, post and local releases as packaging does", () => {
		expectAscending(comparePep440, ["1.0.dev0", "1.0a1", "1.0a2.dev1", "1.0a2", "1.0b1", "1.0rc1", "1.0", "1.0+local.1", "1.0.post1.dev1", "1.0.post1", "1.0.1", "1.1", "1!0.5"]);
	});

	it("normalizes the spellings PEP 440 allows", () => {
		expect(comparePep440("1.0alpha1", "1.0a1")).toBe(0);
		expect(comparePep440("1.0-beta.2", "1.0b2")).toBe(0);
		expect(comparePep440("1.0c1", "1.0rc1")).toBe(0);
		expect(comparePep440("1.0-1", "1.0.post1")).toBe(0);
		expect(comparePep440("1.0.0", "1")).toBe(0);
		expect(comparePep440("V1.0", "1.0")).toBe(0);
		expect(comparePep440("not a version", "1.0")).toBeNull();
	});
});

describe("Maven", () => {
	it("orders qualifiers alpha < beta < milestone < rc < snapshot < release < sp", () => {
		expectAscending(compareMaven, ["1.0-alpha-1", "1.0-beta-1", "1.0-M1", "1.0-RC1", "1.0-SNAPSHOT", "1.0", "1.0-sp1", "1.0.1", "1.1"]);
	});

	it("treats trailing zeros and release qualifiers as nothing", () => {
		expect(compareMaven("1.0", "1")).toBe(0);
		expect(compareMaven("1.0.0", "1")).toBe(0);
		expect(compareMaven("5.3.0.Final", "5.3.0")).toBe(0);
		expect(compareMaven("2.0-GA", "2.0")).toBe(0);
		expect(compareMaven("2.15.0", "2.9.10")).toBe(1);
		expect(compareMaven("1.0.0-cr1", "1.0.0-rc1")).toBe(0);
	});
});

describe("NuGet", () => {
	it("has four numeric parts and case-insensitive pre-release labels", () => {
		expectAscending(compareNuget, ["1.0.0-alpha", "1.0.0-Beta", "1.0.0-rc.1", "1.0.0", "1.0.0.1", "1.0.1", "4.7.2"]);
		expect(compareNuget("1.0", "1.0.0.0")).toBe(0);
		expect(compareNuget("1.0.0-BETA", "1.0.0-beta")).toBe(0);
		expect(compareNuget("1.0.0+meta", "1.0.0")).toBe(0);
	});
});

describe("Composer (Packagist)", () => {
	it("orders dev < alpha < beta < RC < stable < patch", () => {
		expectAscending(compareComposer, ["1.0.0-dev", "1.0.0-alpha1", "1.0.0-beta2", "1.0.0-RC1", "1.0.0", "1.0.0-p1", "1.0.1", "v2.0.0"]);
	});
});

describe("compareIn", () => {
	it("falls back to the generic order for a version the ecosystem's rules cannot read", () => {
		expect(compareIn("maven", "1.2.3", "1.2.4")).toBe(-1);
		expect(compareIn("unknown", "1.2.3", "1.2.4")).toBe(-1);
		expect(compareIn("npm", "garbage!", "1.0.0")).toBeNull();
	});

	it("checks a half-open range in the ecosystem's order", () => {
		expect(inRangeIn("pypi", "2.0rc1", ["1.0", "2.0"])).toBe(true);
		expect(inRangeIn("pypi", "2.0", ["1.0", "2.0"])).toBe(false);
		expect(inRangeIn("maven", "2.15.0-rc1", ["2.0", "2.15.0"])).toBe(true);
	});
});

describe("OSV ranges", () => {
	const r = (events: OsvRange["events"], type: OsvRange["type"] = "ECOSYSTEM"): OsvRange => ({ type, events });

	it("introduced 0 + fixed: everything below the fix", () => {
		const range = r([{ introduced: "0" }, { fixed: "4.17.21" }], "SEMVER");
		expect(osvAffects("npm", "0.0.1", [range])).toBe(true);
		expect(osvAffects("npm", "4.17.20", [range])).toBe(true);
		expect(osvAffects("npm", "4.17.21", [range])).toBe(false);
	});

	it("several introduced/fixed pairs in one range, in any order", () => {
		const range = r([{ fixed: "2.3.1" }, { introduced: "2.0.0" }, { introduced: "1.0.0" }, { fixed: "1.5.2" }]);
		expect(osvAffects("pypi", "1.5.1", [range])).toBe(true);
		expect(osvAffects("pypi", "1.6", [range])).toBe(false);
		expect(osvAffects("pypi", "2.3.0", [range])).toBe(true);
		expect(osvAffects("pypi", "2.3.1", [range])).toBe(false);
		expect(osvAffects("pypi", "0.9", [range])).toBe(false);
	});

	it("last_affected includes its version; limit excludes it; no closing event stays open", () => {
		expect(osvAffects("maven", "2.17.0", [r([{ introduced: "2.0" }, { last_affected: "2.17.0" }])])).toBe(true);
		expect(osvAffects("maven", "2.17.1", [r([{ introduced: "2.0" }, { last_affected: "2.17.0" }])])).toBe(false);
		expect(osvAffects("nuget", "3.0.0", [r([{ introduced: "1.0.0" }, { limit: "3.0.0" }])])).toBe(false);
		expect(osvAffects("go", "v9.9.9", [r([{ introduced: "1.0.0" }], "SEMVER")])).toBe(true);
	});

	it("matches versions OSV lists one by one, and never a version it cannot read", () => {
		expect(osvAffects("pypi", "1.0.0", [], ["1.0", "1.1"])).toBe(true);
		expect(osvAffects("pypi", "1.2", [], ["1.0", "1.1"])).toBe(false);
		expect(osvAffects("npm", "not!a!version", [r([{ introduced: "0" }])])).toBe(false);
	});

	it("names the lowest fixed release above the version", () => {
		const ranges = [r([{ introduced: "0" }, { fixed: "1.5.2" }, { introduced: "2.0.0" }, { fixed: "2.3.1" }])];
		expect(osvFixedFor("pypi", "2.1", ranges)).toBe("2.3.1");
		expect(osvFixedFor("pypi", "1.0", ranges)).toBe("1.5.2");
		expect(osvFixedFor("pypi", "1.0", [r([{ introduced: "0" }, { last_affected: "1.2" }])])).toBeNull();
	});

	it("shows ranges as [introduced, fixed) pairs", () => {
		expect(osvDisplayRanges("npm", [r([{ introduced: "0" }, { fixed: "1.2.3" }, { introduced: "2.0.0" }], "SEMVER"), r([{ introduced: "3.0.0" }, { last_affected: "3.1.0" }])])).toEqual([
			["0", "1.2.3"],
			["2.0.0", null],
			["3.0.0", null],
		]);
	});
});
