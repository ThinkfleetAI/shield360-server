/**
 * SHIELD: OS package inventory — OS ecosystem names, OSV's names for them and
 * each family's version order. A wrong order matches the wrong advisories, so
 * the dpkg and apk cases are the tools' own documented orders.
 */
import {
	compareApk,
	compareDpkg,
	compareOsVersions,
	fromOsvEcosystem,
	isOsEcosystem,
	osEcosystemLabel,
	osEcosystemOf,
	osvEcosystemName,
} from "@/lib/security/os-packages/ecosystems";
import { toOsvPackage } from "@/lib/security/code/osv";
import { matchExposures } from "@/lib/security/patch-feed/exposure";
import { normalizeOsvRecord } from "@/lib/security/patch-feed/osv-normalize";
import { compareIn, osvAffects, osvFixedFor } from "@/lib/security/patch-feed/versions";

describe("OS ecosystems", () => {
	it("names a release from os-release", () => {
		expect(osEcosystemOf("debian", "12")).toBe("debian:12");
		expect(osEcosystemOf("debian", "13.2")).toBe("debian:13");
		expect(osEcosystemOf("ubuntu", "24.04")).toBe("ubuntu:24.04");
		expect(osEcosystemOf("alpine", "3.24.1")).toBe("alpine:v3.24");
		expect(osEcosystemOf("ALPINE", '"3.21.0"')).toBe("alpine:v3.21");
	});

	it("has no ecosystem for releases without advisories or unknown systems", () => {
		expect(osEcosystemOf("debian", "")).toBeNull(); // testing / sid
		expect(osEcosystemOf("alpine", "3.25_alpha20261101")).toBeNull(); // edge
		expect(osEcosystemOf("amzn", "2023")).toBeNull();
		expect(osEcosystemOf("rhel", "9.4")).toBeNull();
	});

	it("checks the release shape", () => {
		expect(isOsEcosystem("debian:12")).toBe(true);
		expect(isOsEcosystem("alpine:v3.24")).toBe(true);
		expect(isOsEcosystem("ubuntu:24.04")).toBe(true);
		expect(isOsEcosystem("debian")).toBe(false);
		expect(isOsEcosystem("alpine:3.24")).toBe(false);
		expect(isOsEcosystem("debian:12:extra")).toBe(false);
		expect(isOsEcosystem("npm")).toBe(false);
	});

	it("maps to and from OSV's names", () => {
		expect(osvEcosystemName("debian:12")).toBe("Debian:12");
		expect(osvEcosystemName("alpine:v3.24")).toBe("Alpine:v3.24");
		expect(osvEcosystemName("ubuntu:24.04")).toBe("Ubuntu:24.04:LTS");
		expect(osvEcosystemName("ubuntu:24.10")).toBe("Ubuntu:24.10");
		expect(osvEcosystemName("ubuntu:25.04")).toBe("Ubuntu:25.04");
		expect(fromOsvEcosystem("Debian:12")).toBe("debian:12");
		expect(fromOsvEcosystem("Ubuntu:22.04:LTS")).toBe("ubuntu:22.04");
		expect(fromOsvEcosystem("Alpine:v3.20")).toBe("alpine:v3.20");
		expect(fromOsvEcosystem("Ubuntu:Pro:FIPS:22.04:LTS")).toBeNull();
		expect(fromOsvEcosystem("Debian")).toBeNull();
		expect(fromOsvEcosystem("npm")).toBeNull();
	});

	it("labels for people", () => {
		expect(osEcosystemLabel("alpine:v3.24")).toBe("Alpine 3.24");
		expect(osEcosystemLabel("debian:12")).toBe("Debian 12");
		expect(osEcosystemLabel("npm")).toBeNull();
	});
});

describe("dpkg version order", () => {
	const lt = (a: string, b: string) => {
		expect(compareDpkg(a, b)).toBe(-1);
		expect(compareDpkg(b, a)).toBe(1);
	};

	it("orders as dpkg does", () => {
		lt("1.0", "1.1");
		lt("1.0~rc1", "1.0");
		lt("1.0~~", "1.0~");
		lt("1.0", "1.0+deb12u1");
		lt("1.0-1", "1.0-2");
		lt("1.0-9", "1.0-10");
		lt("2.36-9+deb12u13", "2.36-9+deb12u14");
		lt("3.0.15-1~deb12u1", "3.0.16-1~deb12u1");
		lt("1:1.0", "2:0.1");
		lt("9.9", "1:0.1");
		lt("1.2.13.dfsg-1", "1:1.2.13.dfsg-1");
		lt("1.0a", "1.0b");
		lt("1.0", "1.0a");
		lt("1.0-1", "1.0-1ubuntu1");
		lt("2.38.1-5+deb12u3", "2.38.1-5+deb12u4");
	});

	it("treats equal versions and leading zeros as equal", () => {
		expect(compareDpkg("1.01", "1.1")).toBe(0);
		expect(compareDpkg("0:1.0-1", "1.0-1")).toBe(0);
		expect(compareDpkg("1.3.dfsg+really1.3.1-1", "1.3.dfsg+really1.3.1-1")).toBe(0);
	});

	it("refuses what is not a dpkg version", () => {
		expect(compareDpkg("", "1.0")).toBeNull();
		expect(compareDpkg("abc", "1.0")).toBeNull();
		expect(compareDpkg("1:2:3", "1.0")).not.toBeNull(); // an epoch allows colons upstream
		expect(compareDpkg("1.0:2", "1.0")).toBeNull(); // without one it does not
	});
});

describe("apk version order", () => {
	const lt = (a: string, b: string) => {
		expect(compareApk(a, b)).toBe(-1);
		expect(compareApk(b, a)).toBe(1);
	};

	it("orders as apk-tools does", () => {
		lt("1.3.1-r0", "1.3.2-r0");
		lt("1.3.2-r0", "1.3.2-r1");
		lt("3.5.9-r0", "3.5.10-r0");
		lt("1.0_alpha", "1.0_beta");
		lt("1.0_beta", "1.0_pre");
		lt("1.0_pre", "1.0_rc1");
		lt("1.0_rc1", "1.0");
		lt("1.0", "1.0_p1");
		lt("1.0_p1", "1.0_p2");
		lt("1.0_git20260101", "1.0_p1");
		lt("1.0", "1.0a");
		lt("1.0a", "1.0b");
		lt("1.2", "1.2.1");
		lt("1.02", "1.1"); // a later number with a leading zero is a fraction
	});

	it("treats a missing revision as -r0", () => {
		expect(compareApk("1.3.2", "1.3.2-r0")).toBe(0);
	});

	it("refuses what is not an apk version", () => {
		expect(compareApk("1.0-1", "1.0")).toBeNull();
		expect(compareApk("v1.0", "1.0")).toBeNull();
		expect(compareApk("1.0_bogus", "1.0")).toBeNull();
	});
});

describe("OS ecosystems in Known CVEs matching", () => {
	it("dispatches by ecosystem and never falls back to the generic order", () => {
		expect(compareOsVersions("debian:12", "1.0~rc1", "1.0")).toBe(-1);
		expect(compareOsVersions("alpine:v3.24", "1.0_rc1", "1.0")).toBe(-1);
		expect(compareIn("debian:12", "1.0~rc1", "1.0")).toBe(-1);
		// The generic order would read "1.0-1" for Alpine; apk cannot, so it is never matched.
		expect(compareIn("alpine:v3.24", "1.0-1", "1.0")).toBeNull();
	});

	it("evaluates an OSV Debian range", () => {
		const ranges = [{ type: "ECOSYSTEM" as const, events: [{ introduced: "0" }, { fixed: "1:1.2.13.dfsg-1+deb12u1" }] }];
		expect(osvAffects("debian:12", "1:1.2.13.dfsg-1", ranges)).toBe(true);
		expect(osvAffects("debian:12", "1:1.2.13.dfsg-1+deb12u1", ranges)).toBe(false);
		expect(osvFixedFor("debian:12", "1:1.2.13.dfsg-1", ranges)).toBe("1:1.2.13.dfsg-1+deb12u1");
	});

	it("evaluates an OSV Alpine range", () => {
		const ranges = [{ type: "ECOSYSTEM" as const, events: [{ introduced: "0" }, { fixed: "1.3.2-r2" }] }];
		expect(osvAffects("alpine:v3.24", "1.3.2-r1", ranges)).toBe(true);
		expect(osvAffects("alpine:v3.24", "1.3.2-r2", ranges)).toBe(false);
	});
});

describe("OS packages through Known CVEs", () => {
	it("asks OSV for an OS package by its release", () => {
		expect(toOsvPackage({ ecosystem: "debian:12", name: "zlib", version: "1:1.2.13.dfsg-1" })).toEqual({
			ecosystem: "debian:12",
			name: "zlib",
			version: "1:1.2.13.dfsg-1",
			key: "debian:12\u0000zlib\u00001:1.2.13.dfsg-1",
		});
		expect(toOsvPackage({ ecosystem: "debian", name: "zlib", version: "1.0" })).toBeNull();
	});

	it("matches an imported Debian advisory to a host's package, and only on its release", () => {
		const record = normalizeOsvRecord({
			id: "DEBIAN-CVE-2026-85091",
			aliases: ["CVE-2026-85091"],
			modified: "2026-11-20T00:00:00Z",
			summary: "zlib: out-of-bounds read in inflate",
			database_specific: { severity: "high" },
			affected: [{ package: { ecosystem: "Debian:12", name: "zlib" }, ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "0" }, { fixed: "1:1.2.13.dfsg-1+deb12u1" }] }] }],
		});
		const now = new Date("2026-11-24T12:00:00Z");
		const seen = { firstSeen: "2026-11-24 10:00:00", lastSeen: "2026-11-24 11:00:00" };
		const sightings = [
			{ app: "shield360", ecosystem: "debian:12", name: "zlib", version: "1:1.2.13.dfsg-1", ...seen },
			{ app: "fairlyfam-web", ecosystem: "debian:13", name: "zlib", version: "1:1.2.13.dfsg-1", ...seen },
		];
		const out = matchExposures(sightings, { advisories: [], packs: [], sdkRules: [], imported: record!.advisories }, now);
		expect(out).toHaveLength(1);
		expect(out[0].ecosystem).toBe("debian:12");
		expect(out[0].assets.map((a) => [a.name, a.fixed, a.status])).toEqual([["shield360", "1:1.2.13.dfsg-1+deb12u1", "affected"]]);
	});
});
