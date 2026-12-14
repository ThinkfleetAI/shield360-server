/**
 * @jest-environment node
 *
 * SHIELD: virtual patching, OS layer — Edge packs for OS package CVEs whose
 * exploit arrives in HTTP traffic. A feed advisory in an OS ecosystem
 * (debian:N, ubuntu:N, alpine:vN) may name an Edge pack and is validated in
 * its own version order; it never names an SDK rule. OSV's DEBIAN-CVE-…,
 * UBUNTU-CVE-… and ALPINE-CVE-… records name their CVE only in `upstream`, so
 * the CVE id is derived from the record id: a pack for the CVE links, KEV and
 * EPSS find it, and an OS advisory in the feed joins the imported record. The
 * workload's Edge state, Protect, automatic protection (monitor), promotion
 * and verification then work as for an app; a host target never gets Edge.
 */
import type { EdgeRulePack } from "@/lib/platform/edge/waf-settings";
import { BUNDLED_CATALOG } from "@/lib/security/patch-feed/effective";
import { matchExposures, withLayerState, type ComponentSighting, type Exposure, type ExposureAsset, type LayerContext, type LayerMode } from "@/lib/security/patch-feed/exposure";
import { upstreamCveOf, type ImportedAdvisory } from "@/lib/security/patch-feed/imported";
import { planAutoProtect } from "@/lib/security/patch-feed/auto-protect";
import { promoteBlocker, type PromoteRecord, type PromoteSignals } from "@/lib/security/patch-feed/promote";
import { validateFeedBody } from "@/lib/security/patch-feed/validate";
import type { SdkPatchRule } from "@/lib/security/patch-feed/types";
import { verifiableLayers } from "@/components/(playground)/security/known-cves/verify";

const NOW = new Date("2026-12-02T12:00:00Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

const PACK = {
	id: "glibc-iconv-cn-ext",
	cve: "CVE-2024-2961",
	title: "glibc iconv ISO-2022-CN-EXT",
	rules: ["SecRule ARGS \"@rx (?i)iso-?2022-?cn-?ext\" \"id:88500001,phase:2,pass,log,t:none,t:urlDecodeUni,msg:'CVE-2024-2961',tag:'shield360-pack/glibc-iconv-cn-ext'\""],
	hits: [{ path: "/?charset=ISO-2022-CN-EXT" }],
	misses: [{ path: "/?charset=utf-8" }],
};
const OS_ADVISORY = {
	id: "CVE-2024-2961",
	aliases: [],
	ecosystem: "debian:12",
	packages: ["glibc"],
	severity: "high",
	title: "glibc iconv out-of-bounds write in ISO-2022-CN-EXT",
	ranges: [["0", "2.36-9+deb12u7"]],
	references: ["https://security-tracker.debian.org/tracker/CVE-2024-2961"],
	edgePack: "glibc-iconv-cn-ext",
};
const body = (advisory: Record<string, unknown>, packs: unknown[] = [PACK]) => ({ version: "2026-12-02.1", publishedAt: "2026-12-02T10:00:00.000Z", advisories: [advisory], edgePacks: packs, sdkRules: [] });

describe("validateFeedBody: OS package advisories", () => {
	it("accepts an advisory in an OS ecosystem that names an Edge pack", () => {
		const out = validateFeedBody(body(OS_ADVISORY), BUNDLED_CATALOG);
		expect(out).toMatchObject({ ok: true });
		if (out.ok) expect(out.body.advisories[0]).toMatchObject({ ecosystem: "debian:12", edgePack: "glibc-iconv-cn-ext" });
		for (const ecosystem of ["ubuntu:24.04", "alpine:v3.20"]) {
			const ranges = ecosystem.startsWith("alpine") ? [["0", "2.39-r0"]] : [["0", "2.39-0ubuntu8.2"]];
			expect(validateFeedBody(body({ ...OS_ADVISORY, ecosystem, ranges }), BUNDLED_CATALOG)).toMatchObject({ ok: true });
		}
	});

	it("orders versions the distribution's way (dpkg: deb12u10 is after deb12u7, ~ before the release)", () => {
		expect(validateFeedBody(body({ ...OS_ADVISORY, ranges: [["2.36-9+deb12u7", "2.36-9+deb12u10"]] }), BUNDLED_CATALOG)).toMatchObject({ ok: true });
		expect(validateFeedBody(body({ ...OS_ADVISORY, ranges: [["2.36-9+deb12u10", "2.36-9+deb12u7"]] }), BUNDLED_CATALOG)).toMatchObject({ ok: false, reason: "empty_range" });
		expect(validateFeedBody(body({ ...OS_ADVISORY, ranges: [["1:2.0-1", "1:2.0~rc1-1"]] }), BUNDLED_CATALOG)).toMatchObject({ ok: false, reason: "empty_range" });
		expect(validateFeedBody(body({ ...OS_ADVISORY, ranges: [["0", "not a version"]] }), BUNDLED_CATALOG)).toMatchObject({ ok: false, field: "body.advisories[0].ranges[0][1]", reason: "not_a_version" });
	});

	it("never lets an OS advisory name an SDK rule, and refuses an OS ecosystem without a valid release", () => {
		expect(validateFeedBody(body({ ...OS_ADVISORY, virtualPatch: "vp.next-middleware-bypass" }), BUNDLED_CATALOG)).toMatchObject({ ok: false, field: "body.advisories[0].virtualPatch", reason: "not_for_os_package" });
		for (const ecosystem of ["debian", "debian:bookworm", "ubuntu:24", "alpine:3.20", "centos:9"]) {
			expect(validateFeedBody(body({ ...OS_ADVISORY, ecosystem }), BUNDLED_CATALOG)).toMatchObject({ ok: false, field: "body.advisories[0].ecosystem", reason: "unknown_value" });
		}
	});

	it("keeps the pack checks: the named pack must be in force, rule ids in range", () => {
		expect(validateFeedBody(body(OS_ADVISORY, []), BUNDLED_CATALOG)).toMatchObject({ ok: false, reason: "unknown_edge_pack" });
		const outOfRange = { ...PACK, rules: [PACK.rules[0].replace("88500001", "77000001")] };
		expect(validateFeedBody(body(OS_ADVISORY, [outOfRange]), BUNDLED_CATALOG)).toMatchObject({ ok: false, reason: "rule_id_out_of_range" });
	});
});

describe("upstreamCveOf", () => {
	it("reads the CVE of Debian, Ubuntu and Alpine records only", () => {
		expect(upstreamCveOf("DEBIAN-CVE-2024-2961")).toBe("CVE-2024-2961");
		expect(upstreamCveOf("UBUNTU-CVE-2024-2961")).toBe("CVE-2024-2961");
		expect(upstreamCveOf("ALPINE-CVE-2025-26519")).toBe("CVE-2025-26519");
		for (const id of ["DSA-5655-1", "USN-6737-1", "GHSA-2464-fhr4-w9xw", "CVE-2024-2961", "DEBIAN-CVE-2024-2961-x", "RHSA-CVE-2024-2961"]) expect(upstreamCveOf(id)).toBeNull();
	});
});

const imported = (over: Partial<ImportedAdvisory> = {}): ImportedAdvisory => ({
	id: "DEBIAN-CVE-2024-2961",
	aliases: [],
	ecosystem: "debian:12",
	package: "glibc",
	ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "0" }, { fixed: "2.36-9+deb12u7" }] }],
	versions: [],
	fixed: ["2.36-9+deb12u7"],
	severity: "high",
	cvss: 7.3,
	summary: "glibc iconv out-of-bounds write",
	references: [],
	source: "osv",
	modified: "2026-11-01T00:00:00.000Z",
	...over,
});
const sighting = (app: string, version = "2.36-9+deb12u4", ecosystem = "debian:12"): ComponentSighting => ({ app, ecosystem, name: "glibc", version, firstSeen: ago(48), lastSeen: ago(1) });
const RULE_FOR_SAME_CVE: SdkPatchRule = { id: "vp.some-npm-rule", title: "npm rule naming the same CVE", cves: ["CVE-2024-2961"], severity: "high", match: [{ target: "path", op: "present" }] };
const packOf = (p: typeof PACK): EdgeRulePack => ({ id: p.id, cve: p.cve, rules: p.rules });

describe("matchExposures: OS package exposures and Edge packs", () => {
	it("links a pack for the CVE to the DEBIAN-CVE record, keeps the record's id, and never an SDK rule", () => {
		const [e] = matchExposures([sighting("api")], { advisories: [], packs: [packOf(PACK)], sdkRules: [RULE_FOR_SAME_CVE], imported: [imported()] }, NOW);
		expect(e.advisory).toBe("DEBIAN-CVE-2024-2961");
		expect(e.aliases).toContain("CVE-2024-2961");
		expect(e.protections.edge.map((p) => p.id)).toEqual(["glibc-iconv-cn-ext"]);
		expect(e.protections.sdk).toEqual([]);
		expect(e.coverage).toBe("patched");
	});

	it("finds KEV and EPSS by the CVE id", () => {
		const signals = { "CVE-2024-2961": { kev: true, kevDateAdded: "2026-01-02", epss: 0.9, epssPercentile: 0.99 } };
		const [e] = matchExposures([sighting("api")], { advisories: [], packs: [], sdkRules: [], imported: [imported()], signals } as never, NOW);
		expect(e.kev).toEqual({ dateAdded: "2026-01-02" });
		expect(e.epss?.score).toBe(0.9);
	});

	it("joins a feed OS advisory to the imported record of its release only, with its edgePack", () => {
		const advisory = { ...OS_ADVISORY, edgePack: "glibc-iconv-cn-ext", ranges: [["0", "2.36-9+deb12u7"]] as [string, string | null][], ecosystem: "debian:12" as never };
		const pack = { ...packOf(PACK), cve: "" };
		const out = matchExposures([sighting("api"), sighting("worker", "2.35-0ubuntu3.6", "ubuntu:22.04")], { advisories: [advisory], packs: [pack], sdkRules: [], imported: [imported(), imported({ id: "UBUNTU-CVE-2024-2961", ecosystem: "ubuntu:22.04" })] }, NOW);
		const debian = out.find((e) => e.ecosystem === "debian:12")!;
		expect(debian.advisory).toBe("CVE-2024-2961");
		expect(debian.origins).toEqual(["bundled", "osv"]);
		expect(debian.protections.edge.map((p) => p.id)).toEqual(["glibc-iconv-cn-ext"]);
		// Another release is another advisory: the pack reaches it by its CVE only (here the pack names none).
		const ubuntu = out.find((e) => e.ecosystem === "ubuntu:22.04")!;
		expect(ubuntu.advisory).toBe("UBUNTU-CVE-2024-2961");
		expect(ubuntu.protections.edge).toEqual([]);
	});

	it("leaves an unrelated record alone", () => {
		const [e] = matchExposures([sighting("api")], { advisories: [], packs: [packOf(PACK)], sdkRules: [], imported: [imported({ id: "DEBIAN-CVE-2023-4911" })] }, NOW);
		expect(e.protections.edge).toEqual([]);
		expect(e.coverage).not.toBe("patched");
	});
});

describe("withLayerState: the workload's Edge rule", () => {
	const ctx = (over: Partial<NonNullable<LayerContext["edge"]>> = {}): LayerContext => ({
		edge: { rulePacks: [], overrides: {}, appRoutes: { api: ["web"] }, routeMode: () => "block", ...over },
		sdkMode: () => "monitor",
		flows: new Map(),
	});
	const exposures = () => matchExposures([sighting("api"), sighting("worker")], { advisories: [], packs: [packOf(PACK)], sdkRules: [], imported: [imported()] }, NOW);

	it("is off until the pack is on, then follows the routes and the pack's mode, as for an app", () => {
		const [api, worker] = withLayerState(exposures(), ctx())[0].assets;
		expect(api.edge).toEqual({ available: true, mode: "off", viaFlow: false });
		expect(worker.edge).toMatchObject({ available: false, reason: "not_behind_edge" });
		const on = withLayerState(exposures(), ctx({ overrides: { [PACK.id]: true }, packModes: { [PACK.id]: "monitor" } }))[0].assets[0];
		expect(on.edge.mode).toBe("monitor");
		expect(api.sdk.available).toBe(false);
	});
});

const OFF = { available: false, mode: "off" as LayerMode, viaFlow: false };
const workload = (name: string, kind: ExposureAsset["kind"] = "workload", edge = { available: true, mode: "off" as LayerMode, viaFlow: false }): ExposureAsset => ({
	kind,
	name,
	ecosystem: "debian:12",
	package: "glibc",
	version: "2.36-9+deb12u4",
	fixed: "2.36-9+deb12u7",
	reportedFixed: null,
	firstSeen: ago(48),
	lastSeen: ago(1),
	status: "affected",
	edge,
	sdk: { ...OFF, reason: "no_patch" },
	generic: { sdk: { ...OFF, sdkClasses: [], edgeClasses: [] }, edge: { ...OFF, sdkClasses: [], edgeClasses: [] } },
});
const exposure = (assets: ExposureAsset[]): Exposure => ({
	advisory: "DEBIAN-CVE-2024-2961",
	aliases: ["CVE-2024-2961"],
	title: "glibc",
	severity: "high",
	ecosystem: "debian:12",
	packages: ["glibc"],
	ranges: [],
	references: [],
	protections: { edge: [{ id: PACK.id, ruleIds: [88500001], messages: [] }], sdk: [] },
	assets,
	resolved: false,
	firstSeen: "",
	lastSeen: "",
	origins: ["osv"],
	osv: [],
	cvss: 7.3,
	kev: { dateAdded: "2026-01-02" },
	epss: null,
	coverage: "patched",
});

describe("automatic protection, promotion and verification for a workload", () => {
	it("switches the workload's pack on in monitor, says when it is not behind Edge, and never touches a host", () => {
		const plan = planAutoProtect(
			[exposure([workload("api"), workload("worker", "workload", { ...OFF, reason: "not_behind_edge" } as never), workload("host:node-1", "host", { ...OFF, reason: "not_behind_edge" } as never)])],
			{ api: ["web"] }
		);
		expect(plan.items).toEqual([{ advisory: "DEBIAN-CVE-2024-2961", asset: "api", layer: "edge" }]);
		expect(plan.missing.notBehindEdge).toEqual(["worker"]);
		expect(plan.missing.noSdk).toEqual([]);
	});

	const record = (asset = "api"): PromoteRecord => ({ id: "r1", advisory: "DEBIAN-CVE-2024-2961", asset, layer: "edge", mode: "monitor", createdAt: new Date(NOW.getTime() - 20 * 86_400_000), modeSince: new Date(NOW.getTime() - 15 * 86_400_000), demotedAt: null });
	const signals: PromoteSignals = { appRoutes: { api: ["web"] }, stats: new Map([["r1", { days: 14, monitored: 3 }]]), decisions: [], excludedRuleIds: new Set(), verified: new Set(["DEBIAN-CVE-2024-2961|api|edge"]) };

	it("promotes a workload's Edge pack under the same rules (KEV, 14 days, traffic, verified)", () => {
		const monitoring = workload("api", "workload", { available: true, mode: "monitor", viaFlow: true });
		expect(promoteBlocker(record(), exposure([monitoring]), signals, NOW)).toBeNull();
		expect(promoteBlocker(record(), { ...exposure([monitoring]), kev: null }, signals, NOW)).toBe("not_kev");
		expect(promoteBlocker(record(), exposure([monitoring]), { ...signals, verified: new Set() }, NOW)).toBe("not_verified");
		expect(promoteBlocker(record("host:node-1"), exposure([{ ...monitoring, kind: "host", name: "host:node-1" }]), signals, NOW)).toBe("no_exposure");
	});

	it("verifies a workload's Edge pack only, and nothing on a host", () => {
		const on = { available: true, mode: "monitor" as LayerMode, viaFlow: true };
		expect(verifiableLayers({ kind: "workload", edge: on, sdk: on })).toEqual(["edge"]);
		expect(verifiableLayers({ kind: "host", edge: on, sdk: on })).toEqual([]);
		expect(verifiableLayers({ kind: "app", edge: on, sdk: on })).toEqual(["edge", "sdk"]);
	});
});
