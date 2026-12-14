// SHIELD: OS package inventory — the operating-system package ecosystems
// Known CVEs matches (packages the controller found installed on a host or in
// a container, shield360-controller/internal/osinventory), their names as
// OSV.dev writes them, and each family's version order. Pure and
// browser-safe.
//
// An OS ecosystem always carries its release, because an advisory for Debian
// 12 says nothing about Debian 13: "debian:12", "ubuntu:24.04",
// "alpine:v3.24". Package names are the names advisories use: the source
// package for Debian and Ubuntu (libssl3 is reported as openssl), the origin
// package for Alpine (the controller reports them that way).
//
// Version order:
//   - Debian and Ubuntu: dpkg's (deb-version(7)): epoch, then upstream and
//     revision compared by dpkg's verrevcmp, where "~" sorts before
//     everything, even the end of the string.
//   - Alpine: apk-tools' (numbers, an optional letter, suffixes _alpha <
//     _beta < _pre < _rc < none < _cvs < _svn < _git < _hg < _p, then -rN).

export const OS_FAMILIES = ["debian", "ubuntu", "alpine"] as const;
export type OsFamily = (typeof OS_FAMILIES)[number];

const RELEASE: Record<OsFamily, RegExp> = {
	debian: /^\d{1,2}$/,
	ubuntu: /^\d{2}\.\d{2}$/,
	alpine: /^v\d{1,2}\.\d{1,2}$/,
};

/** The family of an OS ecosystem ("debian:12" → "debian"); null when it is not one. */
export function osFamily(ecosystem: string): OsFamily | null {
	const [family, release, ...rest] = String(ecosystem || "").split(":");
	if (rest.length || !release) return null;
	if (!(OS_FAMILIES as readonly string[]).includes(family)) return null;
	return RELEASE[family as OsFamily].test(release) ? (family as OsFamily) : null;
}

export const isOsEcosystem = (ecosystem: string): boolean => osFamily(ecosystem) !== null;

/**
 * The ecosystem for a system's os-release ID and VERSION_ID; null when OSV
 * has no advisories for it. Debian is keyed by its major release, Alpine by
 * branch ("3.24.1" → "v3.24"); Alpine edge and Debian testing/sid (no
 * VERSION_ID) have no release advisories.
 */
export function osEcosystemOf(id: string, versionId: string): string | null {
	const family = String(id || "")
		.trim()
		.toLowerCase();
	const version = String(versionId || "")
		.trim()
		.replace(/^"|"$/g, "");
	if (family === "debian") {
		const m = /^(\d{1,2})(?:\.\d+)*$/.exec(version);
		return m ? `debian:${m[1]}` : null;
	}
	if (family === "ubuntu") return /^\d{2}\.\d{2}$/.test(version) ? `ubuntu:${version}` : null;
	if (family === "alpine") {
		const m = /^(\d{1,2})\.(\d{1,2})(?:\.\d+)*$/.exec(version);
		return m ? `alpine:v${m[1]}.${m[2]}` : null;
	}
	return null;
}

/** OSV's name for an OS ecosystem: "Debian:12", "Ubuntu:24.04:LTS" (even-year April releases), "Alpine:v3.24". */
export function osvEcosystemName(ecosystem: string): string | null {
	const family = osFamily(ecosystem);
	if (!family) return null;
	const release = ecosystem.slice(family.length + 1);
	if (family === "debian") return `Debian:${release}`;
	if (family === "alpine") return `Alpine:${release}`;
	const [year, month] = release.split(".").map(Number);
	return month === 4 && year % 2 === 0 ? `Ubuntu:${release}:LTS` : `Ubuntu:${release}`;
}

/** An OSV ecosystem name as a Shield360 OS ecosystem; null for anything else (Ubuntu Pro and FIPS streams included). */
export function fromOsvEcosystem(name: string): string | null {
	const parts = String(name || "").split(":");
	let out: string | null = null;
	if (parts[0] === "Debian" && parts.length === 2) out = `debian:${parts[1]}`;
	else if (parts[0] === "Alpine" && parts.length === 2) out = `alpine:${parts[1]}`;
	else if (parts[0] === "Ubuntu" && (parts.length === 2 || (parts.length === 3 && parts[2] === "LTS"))) out = `ubuntu:${parts[1]}`;
	return out && isOsEcosystem(out) ? out : null;
}

/** A label for people: "Debian 12", "Ubuntu 24.04", "Alpine 3.24". */
export function osEcosystemLabel(ecosystem: string): string | null {
	const family = osFamily(ecosystem);
	if (!family) return null;
	const release = ecosystem.slice(family.length + 1).replace(/^v/, "");
	return `${family[0].toUpperCase()}${family.slice(1)} ${release}`;
}

// ---------------------------------------------------------------- dpkg

const DPKG_VERSION = /^(?:(\d{1,9}):)?([0-9][A-Za-z0-9.+~:-]*?)(?:-([A-Za-z0-9.+~]+))?$/;

type Deb = { epoch: number; upstream: string; revision: string };

function parseDeb(version: string): Deb | null {
	const m = DPKG_VERSION.exec(String(version || "").trim());
	if (!m) return null;
	// A colon is allowed in the upstream part only when there is an epoch.
	if (!m[1] && m[2].includes(":")) return null;
	return { epoch: m[1] ? Number(m[1]) : 0, upstream: m[2], revision: m[3] ?? "" };
}

const isDigit = (c: string) => c >= "0" && c <= "9";
const isAlpha = (c: string) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");

/** dpkg's character order: "~" first (even before the end), then the end, letters, then everything else. */
function order(c: string | undefined): number {
	if (c === undefined || isDigit(c)) return 0;
	if (isAlpha(c)) return c.charCodeAt(0);
	if (c === "~") return -1;
	return c.charCodeAt(0) + 256;
}

/** dpkg's verrevcmp. */
function verrevcmp(a: string, b: string): number {
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		while ((i < a.length && !isDigit(a[i])) || (j < b.length && !isDigit(b[j]))) {
			const ac = order(a[i]);
			const bc = order(b[j]);
			if (ac !== bc) return ac - bc;
			i += 1;
			j += 1;
		}
		while (a[i] === "0") i += 1;
		while (b[j] === "0") j += 1;
		let firstDiff = 0;
		while (i < a.length && j < b.length && isDigit(a[i]) && isDigit(b[j])) {
			if (!firstDiff) firstDiff = a.charCodeAt(i) - b.charCodeAt(j);
			i += 1;
			j += 1;
		}
		if (i < a.length && isDigit(a[i])) return 1;
		if (j < b.length && isDigit(b[j])) return -1;
		if (firstDiff) return firstDiff;
	}
	return 0;
}

const sign = (n: number) => (n < 0 ? -1 : n > 0 ? 1 : 0);

/** Two Debian/Ubuntu package versions in dpkg's order; null when either is not a dpkg version. */
export function compareDpkg(a: string, b: string): number | null {
	const x = parseDeb(a);
	const y = parseDeb(b);
	if (!x || !y) return null;
	if (x.epoch !== y.epoch) return sign(x.epoch - y.epoch);
	return sign(verrevcmp(x.upstream, y.upstream)) || sign(verrevcmp(x.revision, y.revision));
}

// ---------------------------------------------------------------- apk

const APK_SUFFIX = ["alpha", "beta", "pre", "rc", "", "cvs", "svn", "git", "hg", "p"];
const APK_NONE = APK_SUFFIX.indexOf("");
const APK_VERSION = /^(\d+(?:\.\d+)*)([a-z])?((?:_(?:alpha|beta|pre|rc|cvs|svn|git|hg|p)\d*)*)(?:-r(\d+))?$/;

type Apk = { numbers: string[]; letter: string; suffixes: [number, number][]; revision: number };

function parseApk(version: string): Apk | null {
	const m = APK_VERSION.exec(String(version || "").trim());
	if (!m) return null;
	const suffixes: [number, number][] = [];
	for (const s of m[3] ? m[3].split("_").slice(1) : []) {
		const sm = /^([a-z]+)(\d*)$/.exec(s);
		if (!sm) return null;
		suffixes.push([APK_SUFFIX.indexOf(sm[1]), sm[2] ? Number(sm[2]) : 0]);
	}
	return { numbers: m[1].split("."), letter: m[2] ?? "", suffixes, revision: m[4] ? Number(m[4]) : 0 };
}

/** apk-tools compares a later number with a leading zero as a decimal fraction ("1.02" < "1.1"). */
function compareApkNumber(a: string, b: string, first: boolean): number {
	if (!first && (a.startsWith("0") || b.startsWith("0"))) {
		const x = a.replace(/0+$/, "");
		const y = b.replace(/0+$/, "");
		return x < y ? -1 : x > y ? 1 : 0;
	}
	return sign(Number(a) - Number(b));
}

/** Two Alpine package versions in apk-tools' order; null when either is not an apk version. */
export function compareApk(a: string, b: string): number | null {
	const x = parseApk(a);
	const y = parseApk(b);
	if (!x || !y) return null;
	for (let i = 0; i < Math.max(x.numbers.length, y.numbers.length); i += 1) {
		if (i >= x.numbers.length) return -1;
		if (i >= y.numbers.length) return 1;
		const d = compareApkNumber(x.numbers[i], y.numbers[i], i === 0);
		if (d) return d;
	}
	if (x.letter !== y.letter) return x.letter < y.letter ? -1 : 1;
	for (let i = 0; i < Math.max(x.suffixes.length, y.suffixes.length); i += 1) {
		const [xs, xn] = x.suffixes[i] ?? [APK_NONE, 0];
		const [ys, yn] = y.suffixes[i] ?? [APK_NONE, 0];
		if (xs !== ys) return sign(xs - ys);
		if (xn !== yn) return sign(xn - yn);
	}
	return sign(x.revision - y.revision);
}

/** Two versions in an OS ecosystem's order; null when the ecosystem is not an OS one or a version cannot be read. */
export function compareOsVersions(ecosystem: string, a: string, b: string): number | null {
	const family = osFamily(ecosystem);
	if (family === "debian" || family === "ubuntu") return compareDpkg(a, b);
	if (family === "alpine") return compareApk(a, b);
	return null;
}
