/**
 * @jest-environment node
 *
 * SHIELD: Known CVEs by fix — grouping open CVEs by the upgrade that clears
 * them: the target per app (most cleared, then the smallest upgrade), version
 * order per ecosystem (versions.ts), a later branch that brings the bug back,
 * the "no fix" group, the risk order and each CVE's protection and
 * verification state.
 */
import type { Exposure, ExposureAsset, LayerState } from "@/lib/security/patch-feed/exposure";
import { bestTarget, clears, compareFixGroups, groupByFix, protectionsOf, verificationLookup, type FixGroup } from "@/lib/security/patch-feed/fix-groups";

const OFF: LayerState = { available: false, reason: "no_patch", mode: "off", viaFlow: false };

const asset = (over: Partial<ExposureAsset> = {}): ExposureAsset => ({
	kind: "app",
	name: "shop",
	ecosystem: "npm",
	package: "lodash",
	version: "4.17.15",
	fixed: "4.17.21",
	reportedFixed: null,
	firstSeen: "2026-11-01T00:00:00.000Z",
	lastSeen: "2026-11-20T00:00:00.000Z",
	status: "affected",
	edge: OFF,
	sdk: OFF,
	...over,
});

const exposure = (id: string, over: Partial<Exposure> = {}, assets: ExposureAsset[] = [asset()]): Exposure => ({
	advisory: id,
	aliases: [],
	title: `Title ${id}`,
	severity: "high",
	ecosystem: "npm",
	packages: ["lodash"],
	ranges: [["0.0.0", assets[0]?.fixed ?? null]],
	references: [],
	protections: { edge: [], sdk: [] },
	assets,
	resolved: false,
	firstSeen: "2026-11-01T00:00:00.000Z",
	lastSeen: "2026-11-20T00:00:00.000Z",
	origins: ["bundled"],
	osv: [],
	cvss: null,
	kev: null,
	epss: null,
	coverage: "upgrade",
	...over,
});

describe("clears", () => {
	it("needs the target at or above the fixed release, in the ecosystem's order", () => {
		expect(clears("npm", "4.17.21", "4.17.21", [["0.0.0", "4.17.21"]])).toBe(true);
		expect(clears("npm", "4.17.20", "4.17.21", [["0.0.0", "4.17.21"]])).toBe(false);
		// SemVer: 4.17.21-rc.1 is before 4.17.21.
		expect(clears("npm", "4.17.21-rc.1", "4.17.21", [["0.0.0", "4.17.21"]])).toBe(false);
		// PEP 440: 2.0.0rc1 < 2.0.0 < 2.0.0.post1.
		expect(clears("pypi", "2.0.0rc1", "2.0.0", [["0", "2.0.0"]])).toBe(false);
		expect(clears("pypi", "2.0.0.post1", "2.0.0", [["0", "2.0.0"]])).toBe(true);
		// Maven: 2.10 is after 2.9 (not a string compare).
		expect(clears("maven", "2.10", "2.9", [["0", "2.9"]])).toBe(true);
	});

	it("does not clear when a later affected range holds the target, or no fix exists", () => {
		const ranges: [string, string | null][] = [
			["14.0.0", "14.2.25"],
			["15.0.0", "15.2.3"],
		];
		expect(clears("npm", "15.1.0", "14.2.25", ranges)).toBe(false);
		expect(clears("npm", "15.2.3", "14.2.25", ranges)).toBe(true);
		expect(clears("npm", "9.9.9", null, ranges)).toBe(false);
	});
});

describe("bestTarget", () => {
	it("takes the target clearing the most, and the lowest on a tie", () => {
		const counts: Record<string, number> = { "1.2.0": 2, "1.3.0": 3, "1.4.0": 3 };
		expect(bestTarget("npm", ["1.2.0", "1.4.0", "1.3.0"], (t) => counts[t])).toBe("1.3.0");
		expect(bestTarget("npm", ["1.2.0"], () => 0)).toBeNull();
	});
});

describe("groupByFix", () => {
	it("groups an app's CVEs under the upgrade that clears them all and counts KEV and apps", () => {
		const groups = groupByFix([
			exposure("CVE-A", { kev: { dateAdded: "2024-01-01" } }, [asset({ fixed: "4.17.12" }), asset({ name: "api", version: "4.17.11", fixed: "4.17.12" })]),
			exposure("CVE-B", {}, [asset({ fixed: "4.17.21" })]),
			exposure("CVE-C", {}, [asset({ fixed: "4.17.19" })]),
		]);
		const shop = groups.find((g) => g.apps.some((a) => a.app === "shop"))!;
		expect(shop.target).toBe("4.17.21");
		expect(shop.cves.map((c) => c.advisory).sort()).toEqual(["CVE-A", "CVE-B", "CVE-C"]);
		// api only needs 4.17.12: its own group.
		const api = groups.find((g) => g.apps.some((a) => a.app === "api"))!;
		expect(api.target).toBe("4.17.12");
		expect(api).not.toBe(shop);
		expect(shop.kevCount).toBe(1);
		expect(shop.cveCount).toBe(3);
	});

	it("merges apps that share package and target, normalizing the package name per ecosystem", () => {
		const groups = groupByFix([
			exposure("CVE-1", { ecosystem: "pypi", packages: ["PyYAML"] }, [
				asset({ ecosystem: "pypi", package: "PyYAML", version: "5.3", fixed: "5.4" }),
				asset({ name: "api", ecosystem: "pypi", package: "pyyaml", version: "5.1", fixed: "5.4" }),
			]),
		]);
		expect(groups).toHaveLength(1);
		expect(groups[0].apps.map((a) => a.app)).toEqual(["api", "shop"]);
		expect(groups[0].package).toBe("PyYAML");
	});

	it("puts a CVE with no fixed release in a 'no fix' group, sorted last", () => {
		const groups = groupByFix([exposure("CVE-NOFIX", { kev: { dateAdded: null } }, [asset({ fixed: null })]), exposure("CVE-FIX", {}, [asset({ fixed: "4.17.21" })])]);
		expect(groups.map((g) => g.target)).toEqual(["4.17.21", null]);
	});

	it("takes a later release when it clears more", () => {
		const ranges: [string, string | null][] = [
			["14.0.0", "14.2.25"],
			["15.0.0", "15.2.3"],
		];
		const groups = groupByFix([
			exposure("CVE-14", { ranges }, [asset({ package: "next", version: "14.1.0", fixed: "14.2.25" })]),
			exposure("CVE-OTHER", { ranges: [["14.0.0", "14.2.30"]] }, [asset({ package: "next", version: "14.1.0", fixed: "14.2.30" })]),
		]);
		expect(groups.map((g) => [g.target, g.cves.map((c) => c.advisory).sort()])).toEqual([["14.2.30", ["CVE-14", "CVE-OTHER"]]]);
	});

	it("gives what the best target leaves (a CVE a later branch brings back) its own target", () => {
		const groups = groupByFix([
			exposure(
				"CVE-X",
				{
					ranges: [
						["14.0.0", "14.2.25"],
						["15.0.0", "15.2.3"],
					],
				},
				[asset({ package: "next", version: "14.1.0", fixed: "14.2.25" })]
			),
			exposure("CVE-Y", { ranges: [["14.0.0", "15.1.0"]] }, [asset({ package: "next", version: "14.1.0", fixed: "15.1.0" })]),
		]);
		expect(groups.map((g) => [g.target, g.cves.map((c) => c.advisory)])).toEqual([
			["14.2.25", ["CVE-X"]],
			["15.1.0", ["CVE-Y"]],
		]);
	});

	it("leaves resolved exposures and assets that are not affected out", () => {
		expect(groupByFix([exposure("CVE-R", { resolved: true }), exposure("CVE-F", {}, [asset({ status: "fixed" })])])).toEqual([]);
	});

	it("orders by known exploited, then reachability, then EPSS", () => {
		const groups = groupByFix([
			exposure("CVE-EPSS", { epss: { score: 0.9, percentile: 0.99 } }, [asset({ package: "a", fixed: "2.0.0" })]),
			exposure("CVE-REACH", {}, [asset({ package: "b", fixed: "2.0.0", reach: { state: "reached", calls: 3, inputCalls: 1, firstCallAt: null, lastReport: null } })]),
			exposure("CVE-KEV", { kev: { dateAdded: null } }, [asset({ package: "c", fixed: "2.0.0" })]),
		]);
		expect(groups.map((g) => g.package)).toEqual(["c", "b", "a"]);
		expect(groups[1].reachableCount).toBe(1);
	});

	it("carries each app's protections and the verdict of its patches", () => {
		const a = asset({
			edge: { available: true, mode: "block", viaFlow: true },
			guard: { available: true, mode: "monitor", viaFlow: true, guards: ["g1"] },
			generic: {
				sdk: { available: true, mode: "off", viaFlow: false, sdkClasses: [], edgeClasses: [] },
				edge: { available: true, mode: "monitor", viaFlow: false, sdkClasses: [], edgeClasses: [] },
				limits: { available: true, mode: "block", viaFlow: true, sdkClasses: [], edgeClasses: [], limitKeys: [] },
			},
		});
		const [g] = groupByFix([exposure("CVE-P", { coverage: "patched" }, [a])], verificationLookup([{ advisory: "CVE-P", asset: "shop", state: "failed" }]));
		const app = g.cves[0].apps[0];
		expect(app.protections).toEqual([
			{ kind: "edge_patch", mode: "block" },
			{ kind: "guard", mode: "monitor" },
			{ kind: "edge_limits", mode: "block" },
			{ kind: "generic_edge", mode: "monitor" },
		]);
		expect(app.verification).toBe("failed");
		// No patch layer on: no verdict.
		expect(groupByFix([exposure("CVE-Q")])[0].cves[0].apps[0].verification).toBeNull();
	});
});

describe("verificationLookup and protectionsOf", () => {
	it("prefers failed over verified over unverified", () => {
		const look = verificationLookup([
			{ advisory: "X", asset: "a", state: "verified" },
			{ advisory: "X", asset: "a", state: "failed" },
			{ advisory: "Y", asset: "a", state: "unverified" },
			{ advisory: "Y", asset: "a", state: "verified" },
		]);
		expect(look("X", "a")).toBe("failed");
		expect(look("Y", "a")).toBe("verified");
		expect(look("Z", "a")).toBeNull();
	});

	it("lists nothing for an app with every layer off", () => {
		expect(protectionsOf(asset())).toEqual([]);
	});
});

it("compareFixGroups puts no-fix groups last whatever their risk", () => {
	const base: FixGroup = { id: "", ecosystem: "npm", package: "p", target: "1.0.0", apps: [], cves: [], cveCount: 1, kevCount: 0, reachableCount: 0, epssSum: 0, worstSeverity: "low" };
	expect(compareFixGroups({ ...base, target: null, kevCount: 5 }, base)).toBeGreaterThan(0);
});
