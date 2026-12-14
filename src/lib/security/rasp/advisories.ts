// SHIELD: virtual patching — the list is bundled plus the CVE protection feed (patch-feed/effective.ts).
import { getAdvisories } from "@/lib/security/patch-feed/effective";
import type { RaspEcosystem } from "./types";

// SHIELD: runtime protection (RASP) — the packages an app reported, matched
// against the advisory list (advisories.json, plus the CVE protection feed): a small, hand-checked
// list for packages the RASP SDKs instrument, each with its advisory id and
// references. Not a vulnerability database: a package absent from the list
// is unknown, not safe.

export type Advisory = {
	id: string;
	aliases: string[];
	ecosystem: RaspEcosystem;
	packages: string[];
	severity: string;
	title: string;
	/** Half-open [introduced, fixed); fixed null: no fixed release. */
	ranges: [string, string | null][];
	references: string[];
	virtualPatch?: string;
	/** SHIELD: virtual patching — the Edge rule pack that patches it, when its CVE id is not the pack's (otherwise matched by id and aliases). */
	edgePack?: string;
	/** SHIELD: generic protection — its CWE ids ("CWE-89"), which map it to an attack class the SDK or Edge already blocks (patch-feed/generic.ts). */
	cwe?: string[];
	/** SHIELD: CVE function guards — the vulnerable functions OSV names, per package (patch-feed/guards.ts). */
	functions?: { package: string; module: string; target: string }[];
};

/** A package name as its ecosystem compares names: PyPI per PEP 503, NuGet and Packagist case-insensitive, crates with `-` and `_` alike. */
export function normalisePackage(ecosystem: string, name: string): string {
	if (ecosystem === "pypi") return name.toLowerCase().replace(/[-_.]+/g, "-");
	if (ecosystem === "nuget" || ecosystem === "npm" || ecosystem === "packagist") return name.toLowerCase();
	if (ecosystem === "cargo") return name.toLowerCase().replace(/_/g, "-");
	return name;
}

type Parsed = { parts: number[]; pre: boolean };

function parse(version: string): Parsed | null {
	const v = version.trim().replace(/^v/i, "");
	const match = /^(\d+(?:\.\d+)*)([-+._a-zA-Z].*)?$/.exec(v);
	if (!match) return null;
	const rest = match[2] || "";
	// A suffix that is not build metadata (+…) is a pre-release: 1.2.0-rc.1, 5.4b1.
	return { parts: match[1].split(".").map((n) => Number(n)), pre: rest !== "" && !rest.startsWith("+") };
}

/** Compares two versions numerically, a pre-release before its release; null when either is not a version. */
export function compareVersions(a: string, b: string): number | null {
	const x = parse(a);
	const y = parse(b);
	if (!x || !y) return null;
	const length = Math.max(x.parts.length, y.parts.length);
	for (let i = 0; i < length; i += 1) {
		const d = (x.parts[i] || 0) - (y.parts[i] || 0);
		if (d !== 0) return d < 0 ? -1 : 1;
	}
	if (x.pre !== y.pre) return x.pre ? -1 : 1;
	return 0;
}

/** Whether a version falls in [introduced, fixed). */
export function inRange(version: string, [introduced, fixed]: [string, string | null]): boolean {
	const low = compareVersions(version, introduced);
	if (low === null || low < 0) return false;
	if (fixed === null) return true;
	const high = compareVersions(version, fixed);
	return high !== null && high < 0;
}

export type ComponentRef = { app: string; ecosystem: string; name: string; version: string };
export type VulnerableComponent = ComponentRef & { advisory: string; aliases: string[]; severity: string; title: string; fixed: string | null; references: string[]; virtualPatch: string | null };

/** The components that an advisory in the list covers, one row per component and advisory. */
export function matchAdvisories(components: ComponentRef[], advisories: Advisory[] = getAdvisories()): VulnerableComponent[] {
	const out: VulnerableComponent[] = [];
	for (const component of components) {
		const name = normalisePackage(component.ecosystem, component.name);
		for (const advisory of advisories) {
			if (advisory.ecosystem !== component.ecosystem) continue;
			if (!advisory.packages.some((p) => normalisePackage(advisory.ecosystem, p) === name)) continue;
			const range = advisory.ranges.find((r) => inRange(component.version, r));
			if (!range) continue;
			out.push({
				...component,
				advisory: advisory.id,
				aliases: advisory.aliases,
				severity: advisory.severity,
				title: advisory.title,
				fixed: range[1],
				references: advisory.references,
				virtualPatch: advisory.virtualPatch || null,
			});
		}
	}
	return out;
}
