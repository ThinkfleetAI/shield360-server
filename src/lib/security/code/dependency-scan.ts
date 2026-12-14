import { isAiComponent } from "./ai-components";
import { type Advisory, type MatchResult, type PackageRef, toOsvPackage } from "./osv";
import { codeFindingFingerprint, type CodeScanComponentInput, type CodeScanFindingInput, type CodeScanInput } from "./scan-input";

// SHIELD: code security — a package list matched against OSV, as a scan.
//
// Runtime SCA (runtime-sca.ts: the packages an app's SDK reported) and
// repository scanning (the lock files of a connected repository) both end
// here: the packages become the scan's components, every advisory that
// affects one becomes a vulnerability finding, and the result is stored like
// a `shield360 scan` upload (scans.ts), under its own target type, so each
// target keeps the findings of its latest match only.

export const OSV_SCANNER = "osv";
/** Bumped when what this file writes changes shape. */
export const OSV_SCANNER_VERSION = "1";

export type DependencyTarget = { app: string; targetType: "runtime" | "repository"; targetName: string; commit?: string | null; branch?: string | null };
export type DependencyPackage = PackageRef & { direct?: boolean; file?: string | null };

const PURL_TYPE: Record<string, string> = { npm: "npm", pypi: "pypi", go: "golang", maven: "maven", nuget: "nuget", cargo: "cargo", rubygems: "gem", packagist: "composer" };

/** A package URL (purl spec) for a package OSV can look up, or null. */
export function packageUrl(ref: PackageRef): string | null {
	const osv = toOsvPackage(ref);
	if (!osv || osv.name === "stdlib") return null;
	const type = PURL_TYPE[osv.ecosystem];
	const name = osv.ecosystem === "maven" ? osv.name.replace(":", "/") : osv.name;
	const path = name
		.split("/")
		.map((part) => encodeURIComponent(part))
		.join("/");
	const purl = `pkg:${type}/${path}@${encodeURIComponent(ref.version)}`;
	return purl.length <= 400 ? purl : null;
}

const clip = (value: string, max: number) => (value.length > max ? value.slice(0, max) : value);

function finding(target: DependencyTarget, pkg: DependencyPackage, advisory: Advisory, fixedVersion: string | null): CodeScanFindingInput {
	const file = clip(pkg.file || "", 300);
	return {
		kind: "vulnerability",
		fingerprint: codeFindingFingerprint("vulnerability", target.app, advisory.id, pkg.name, file),
		ruleId: advisory.id,
		aliases: advisory.aliases.slice(0, 10),
		packageName: clip(pkg.name, 200),
		packageVersion: clip(pkg.version, 200),
		fixedVersion,
		ecosystem: pkg.ecosystem,
		purl: packageUrl(pkg),
		severity: advisory.severity,
		cvss: advisory.cvss,
		title: clip(advisory.summary || advisory.id, 300),
		cwe: advisory.cwe.slice(0, 10),
		publishedAt: advisory.published,
		file,
		line: null,
		resolution: null,
		aiComponent: isAiComponent(pkg.ecosystem, pkg.name),
	};
}

/** The scan a package list and its matches make. Components are deduplicated by ecosystem, name, version and file. */
export function dependencyScan(target: DependencyTarget, packages: DependencyPackage[], result: MatchResult, limits: { components: number; vulnerabilities: number }): CodeScanInput {
	const components: CodeScanComponentInput[] = [];
	const seen = new Set<string>();
	let truncated = false;
	for (const pkg of packages) {
		if (pkg.ecosystem === "runtime") continue;
		const key = `${pkg.ecosystem}\u0000${pkg.name}\u0000${pkg.version}\u0000${pkg.file || ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		if (components.length >= limits.components) {
			truncated = true;
			break;
		}
		components.push({
			name: clip(pkg.name, 200),
			version: clip(pkg.version, 200),
			ecosystem: pkg.ecosystem,
			purl: packageUrl(pkg),
			direct: pkg.direct === true,
			file: pkg.file ? clip(pkg.file, 300) : null,
			aiComponent: isAiComponent(pkg.ecosystem, pkg.name),
		});
	}
	const findings: CodeScanFindingInput[] = [];
	const fingerprints = new Set<string>();
	for (const match of result.matches) {
		const f = finding(target, match.pkg as DependencyPackage, match.advisory, match.fixedVersion);
		if (fingerprints.has(f.fingerprint)) continue;
		fingerprints.add(f.fingerprint);
		if (findings.length >= limits.vulnerabilities) {
			truncated = true;
			break;
		}
		findings.push(f);
	}
	return {
		app: target.app,
		targetType: target.targetType,
		targetName: target.targetName,
		commit: target.commit ?? null,
		branch: target.branch ?? null,
		scanner: OSV_SCANNER,
		scannerVersion: OSV_SCANNER_VERSION,
		truncated,
		components,
		findings,
	};
}
