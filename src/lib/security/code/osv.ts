import { isOsEcosystem, osvEcosystemName, type OsFamily } from "@/lib/security/os-packages/ecosystems";
import { cvss2BaseScore, cvss3BaseScore, severityOfLabel, severityOfScore, type SeverityBand } from "./cvss";

// SHIELD: code security — matching package versions against OSV.dev.
//
// Given (ecosystem, name, version) lists, this asks OSV which advisories
// affect each version (POST /v1/querybatch), then reads each advisory it has
// not seen, or that OSV says changed (GET /v1/vulns/{id}). Only package names
// and versions leave Shield360: no app, organization or file name.
//
// Both answers are the same for every organization, so both are cached
// tenant-independently (vuln-cache.ts): a package version's advisory ids for
// QUERY_TTL_MS, an advisory until OSV reports a newer `modified`. Requests are
// bounded (QUERY_BATCH queries a request, DETAIL_CONCURRENCY reads at a
// time, MAX_DETAILS per call) and time out after REQUEST_TIMEOUT_MS; a
// package whose lookup failed is reported as failed, never as clean.
//
// OSV aggregates other databases under their own licenses (most CC-BY-4.0);
// every advisory keeps the database it came from (`source`) so a page can
// attribute it. See NOTICE.

export const OSV_DEFAULT_URL = "https://api.osv.dev";
export const QUERY_BATCH = 1000;
export const QUERY_TTL_MS = 20 * 3600 * 1000;
export const REQUEST_TIMEOUT_MS = 20_000;
export const DETAIL_CONCURRENCY = 8;
export const MAX_DETAILS = 3000;
export const MAX_PACKAGES = 50_000;
const MAX_PAGES = 3;

/** The ecosystems Shield360 names packages by (as the SDKs' component reports do). */
export const CODE_ECOSYSTEMS = ["npm", "pypi", "go", "maven", "nuget", "cargo", "rubygems", "packagist"] as const;
export type CodeEcosystem = (typeof CODE_ECOSYSTEMS)[number];

const OSV_ECOSYSTEM: Record<CodeEcosystem, string> = {
	npm: "npm",
	pypi: "PyPI",
	go: "Go",
	maven: "Maven",
	nuget: "NuGet",
	cargo: "crates.io",
	rubygems: "RubyGems",
	packagist: "Packagist",
};

/** OSV's name for a package's ecosystem ("PyPI", "Debian:12"). */
const osvName = (ecosystem: OsvPackage["ecosystem"]): string => (OSV_ECOSYSTEM as Record<string, string>)[ecosystem] ?? osvEcosystemName(ecosystem) ?? ecosystem;

/** An ecosystem as Shield360, Trivy or a lock file names it, as a Shield360 ecosystem; null when OSV has no data for it. */
export function codeEcosystem(ecosystem: string): CodeEcosystem | null {
	switch (ecosystem.trim().toLowerCase()) {
		case "npm":
		case "yarn":
		case "pnpm":
		case "bun":
		case "node-pkg":
			return "npm";
		case "pypi":
		case "pip":
		case "pipenv":
		case "poetry":
		case "uv":
		case "python-pkg":
			return "pypi";
		case "go":
		case "gomod":
		case "gobinary":
			return "go";
		case "maven":
		case "jar":
		case "pom":
		case "gradle":
		case "sbt":
			return "maven";
		case "nuget":
		case "dotnet-core":
		case "packages-props":
			return "nuget";
		case "cargo":
		case "crates.io":
		case "rust-binary":
			return "cargo";
		case "rubygems":
		case "bundler":
		case "gemspec":
			return "rubygems";
		case "packagist":
		case "composer":
			return "packagist";
		default:
			return null;
	}
}

export type PackageRef = { ecosystem: string; name: string; version: string };

/** A package as it is keyed and sent to OSV: a language ecosystem, or an OS one with its release ("debian:12", os-packages/ecosystems.ts). */
export type OsvPackage = { ecosystem: CodeEcosystem | `${OsFamily}:${string}`; name: string; version: string; key: string };

const NAME = /^[A-Za-z0-9@_][A-Za-z0-9@/._+~:-]{0,213}$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_~:-]{0,99}$/;

/**
 * The OSV form of a package, or null when OSV cannot answer for it. Names are
 * normalized the way the ecosystem compares them (PyPI per PEP 503, npm and
 * NuGet lower-case); Go versions lose their `v`, as OSV's Go data writes them;
 * the runtime component `go` becomes Go's standard library.
 */
export function toOsvPackage(ref: PackageRef): OsvPackage | null {
	let ecosystem: CodeEcosystem | null;
	let name = String(ref.name || "").trim();
	let version = String(ref.version || "").trim();
	// SHIELD: OS package inventory — an installed OS package, keyed by its release ("debian:12").
	if (isOsEcosystem(String(ref.ecosystem || ""))) {
		const os = String(ref.ecosystem) as OsvPackage["ecosystem"];
		if (!NAME.test(name) || !VERSION.test(version)) return null;
		return { ecosystem: os, name, version, key: `${os}\u0000${name}\u0000${version}` };
	}
	if (ref.ecosystem === "runtime") {
		if (name !== "go") return null;
		ecosystem = "go";
		name = "stdlib";
		version = version.replace(/^go/, "");
	} else {
		ecosystem = codeEcosystem(String(ref.ecosystem || ""));
	}
	if (!ecosystem || !NAME.test(name)) return null;
	if (ecosystem === "go") version = version.replace(/^v/, "");
	if (!VERSION.test(version)) return null;
	if (ecosystem === "pypi") name = name.toLowerCase().replace(/[-_.]+/g, "-");
	else if (ecosystem === "npm" || ecosystem === "nuget" || ecosystem === "packagist") name = name.toLowerCase();
	return { ecosystem, name, version, key: `${ecosystem}\u0000${name}\u0000${version}` };
}

/** The databases OSV gathers, by advisory id prefix, with their licenses, for attribution. */
export const ADVISORY_SOURCES = {
	ghsa: { label: "GitHub Advisory Database", license: "CC-BY-4.0", url: "https://github.com/advisories" },
	pysec: { label: "PyPI Advisory Database", license: "CC-BY-4.0", url: "https://github.com/pypa/advisory-database" },
	go: { label: "Go Vulnerability Database", license: "CC-BY-4.0", url: "https://vuln.go.dev" },
	rustsec: { label: "RustSec Advisory Database", license: "CC0-1.0", url: "https://rustsec.org" },
	malicious: { label: "OpenSSF Malicious Packages", license: "Apache-2.0", url: "https://github.com/ossf/malicious-packages" },
	osv: { label: "OSV.dev", license: "CC-BY-4.0", url: "https://osv.dev" },
} as const;
export type AdvisorySource = keyof typeof ADVISORY_SOURCES;

export function advisorySource(id: string): AdvisorySource {
	if (id.startsWith("GHSA-")) return "ghsa";
	if (id.startsWith("PYSEC-")) return "pysec";
	if (id.startsWith("GO-")) return "go";
	if (id.startsWith("RUSTSEC-")) return "rustsec";
	if (id.startsWith("MAL-")) return "malicious";
	return "osv";
}

/** An advisory trimmed to what a finding needs. */
export type Advisory = {
	id: string;
	modified: Date;
	published: Date | null;
	withdrawn: Date | null;
	summary: string;
	aliases: string[];
	severity: SeverityBand;
	cvss: number | null;
	cwe: string[];
	source: AdvisorySource;
	/** Per affected package (OSV ecosystem name and package name): the versions that fix it. */
	affected: Array<{ ecosystem: string; name: string; fixed: string[] }>;
};

type RawSeverity = { type?: unknown; score?: unknown };
type RawAffected = {
	package?: { ecosystem?: unknown; name?: unknown };
	ranges?: Array<{ events?: Array<Record<string, unknown>> }>;
	ecosystem_specific?: { severity?: unknown };
	database_specific?: { severity?: unknown };
	severity?: RawSeverity[];
};
type RawVuln = {
	id?: unknown;
	modified?: unknown;
	published?: unknown;
	withdrawn?: unknown;
	summary?: unknown;
	details?: unknown;
	aliases?: unknown;
	severity?: RawSeverity[];
	affected?: RawAffected[];
	database_specific?: { severity?: unknown; cwe_ids?: unknown };
};

const CONTROL = /[\u0000-\u001f\u007f]/g;
const clip = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(CONTROL, " ").trim().slice(0, max) : "");
const when = (value: unknown): Date | null => {
	if (typeof value !== "string") return null;
	const d = new Date(value);
	return Number.isNaN(d.getTime()) ? null : d;
};

/** The best base score among CVSS vectors, preferring v3. */
function scoreOf(severities: RawSeverity[] | undefined): number | null {
	let v2: number | null = null;
	for (const s of Array.isArray(severities) ? severities : []) {
		const vector = typeof s?.score === "string" ? s.score : "";
		if (s?.type === "CVSS_V3") {
			const score = cvss3BaseScore(vector);
			if (score !== null) return score;
		} else if (s?.type === "CVSS_V2" && v2 === null) {
			v2 = cvss2BaseScore(vector);
		}
	}
	return v2;
}

/** An OSV record as an Advisory, or null when it is not one. */
export function parseOsvVuln(raw: unknown): Advisory | null {
	if (!raw || typeof raw !== "object") return null;
	const v = raw as RawVuln;
	const id = clip(v.id, 80);
	const modified = when(v.modified);
	if (!/^[\w.:-]+$/.test(id) || !modified) return null;
	const affectedRaw = Array.isArray(v.affected) ? v.affected.slice(0, 500) : [];
	let cvss = scoreOf(v.severity);
	if (cvss === null) for (const a of affectedRaw) if (cvss === null) cvss = scoreOf(a?.severity);
	let severity = severityOfScore(cvss);
	if (severity === "UNKNOWN") severity = severityOfLabel(v.database_specific?.severity);
	if (severity === "UNKNOWN") {
		for (const a of affectedRaw) {
			const label = severityOfLabel(a?.ecosystem_specific?.severity ?? a?.database_specific?.severity);
			if (label !== "UNKNOWN") {
				severity = label;
				break;
			}
		}
	}
	const affected: Advisory["affected"] = [];
	for (const a of affectedRaw) {
		const ecosystem = clip(a?.package?.ecosystem, 60);
		const name = clip(a?.package?.name, 214);
		if (!ecosystem || !name) continue;
		const fixed = new Set<string>();
		for (const range of Array.isArray(a.ranges) ? a.ranges : []) {
			for (const event of Array.isArray(range?.events) ? range.events : []) {
				const f = clip(event?.fixed, 100);
				if (f) fixed.add(f);
			}
		}
		affected.push({ ecosystem, name, fixed: Array.from(fixed).slice(0, 20) });
	}
	const aliases = (Array.isArray(v.aliases) ? v.aliases : []).map((a) => clip(a, 80)).filter((a) => /^[\w.:-]+$/.test(a)).slice(0, 10);
	const cwe = (Array.isArray(v.database_specific?.cwe_ids) ? (v.database_specific!.cwe_ids as unknown[]) : [])
		.map((c) => clip(c, 20))
		.filter((c) => /^CWE-\d+$/.test(c))
		.slice(0, 10);
	const summary = clip(v.summary, 300) || clip(v.details, 300).split(/\n/)[0] || id;
	return {
		id,
		modified,
		published: when(v.published),
		withdrawn: when(v.withdrawn),
		summary,
		aliases,
		severity,
		cvss,
		cwe,
		source: advisorySource(id),
		affected,
	};
}

/** The fixed versions an advisory names for one package, joined the way Trivy writes several ("1.2.3, 2.0.1"). */
export function fixedVersionFor(advisory: Advisory, pkg: OsvPackage): string | null {
	const ecosystem = osvName(pkg.ecosystem);
	const fixed = new Set<string>();
	for (const a of advisory.affected) {
		const name = toOsvPackage({ ecosystem: pkg.ecosystem, name: a.name, version: "0" })?.name ?? a.name;
		// OSV writes some ecosystems with a suffix ("Maven:…"); only the package's own counts. An OS
		// ecosystem is its release ("Debian:12"), which must match whole.
		if ((a.ecosystem !== ecosystem && (isOsEcosystem(pkg.ecosystem) || a.ecosystem.split(":")[0] !== ecosystem)) || name !== pkg.name) continue;
		for (const f of a.fixed) fixed.add(pkg.ecosystem === "go" && !f.startsWith("v") && pkg.name !== "stdlib" ? `v${f}` : f);
	}
	if (!fixed.size) return null;
	return Array.from(fixed).join(", ").slice(0, 200);
}

export type OsvFetch = (url: string, init?: RequestInit) => Promise<Response>;

export class OsvUnavailableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "OsvUnavailableError";
	}
}

/** Whether lookups may leave the deployment: SHIELD360_OSV=off turns them off (an air-gapped install). */
export function osvEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	return !/^(off|false|0|no)$/i.test(String(env.SHIELD360_OSV || "").trim());
}

/** OSV's base URL, or a mirror's (SHIELD360_OSV_URL, https only). */
export function osvBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
	const configured = String(env.SHIELD360_OSV_URL || "").trim().replace(/\/+$/, "");
	return /^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(configured) ? configured : OSV_DEFAULT_URL;
}

const isOk = (response: Response) => response.status >= 200 && response.status < 300;

export class OsvClient {
	constructor(
		private readonly fetchImpl: OsvFetch = (url, init) => fetch(url, init),
		private readonly baseUrl: string = osvBaseUrl(),
		private readonly timeoutMs: number = REQUEST_TIMEOUT_MS
	) {}

	private async send(path: string, init: RequestInit): Promise<Response> {
		let last = "";
		for (let attempt = 0; attempt < 2; attempt += 1) {
			try {
				const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
					...init,
					redirect: "error",
					signal: AbortSignal.timeout(this.timeoutMs),
					headers: { Accept: "application/json", "User-Agent": "shield360-code-security", ...(init.body ? { "Content-Type": "application/json" } : {}) },
				});
				if (response.status === 429 || response.status >= 500) {
					last = `OSV returned ${response.status}`;
					continue;
				}
				return response;
			} catch (error) {
				last = error instanceof Error && error.name === "TimeoutError" ? "OSV did not answer in time" : "OSV could not be reached";
			}
		}
		throw new OsvUnavailableError(last || "OSV could not be reached");
	}

	/** For each query, the ids (and modified times) of the advisories that affect it, following OSV's page tokens a few times. */
	async queryBatch(packages: OsvPackage[]): Promise<Array<Array<{ id: string; modified: Date | null }>>> {
		if (packages.length > QUERY_BATCH) throw new Error(`At most ${QUERY_BATCH} packages a request.`);
		const out: Array<Array<{ id: string; modified: Date | null }>> = packages.map(() => []);
		let pending = packages.map((pkg, index) => ({ index, pkg, pageToken: undefined as string | undefined }));
		for (let page = 0; page < MAX_PAGES && pending.length; page += 1) {
			const response = await this.send("/v1/querybatch", {
				method: "POST",
				body: JSON.stringify({
					queries: pending.map(({ pkg, pageToken }) => ({
						package: { ecosystem: osvName(pkg.ecosystem), name: pkg.name },
						version: pkg.version,
						...(pageToken ? { page_token: pageToken } : {}),
					})),
				}),
			});
			if (!isOk(response)) throw new OsvUnavailableError(`OSV refused the query (${response.status})`);
			const body = (await response.json().catch(() => null)) as { results?: Array<{ vulns?: Array<{ id?: unknown; modified?: unknown }>; next_page_token?: unknown }> } | null;
			const results = Array.isArray(body?.results) ? body!.results : null;
			if (!results || results.length !== pending.length) throw new OsvUnavailableError("OSV's answer did not match the query");
			const next: typeof pending = [];
			results.forEach((result, i) => {
				const slot = pending[i];
				for (const vuln of Array.isArray(result?.vulns) ? result.vulns : []) {
					const id = clip(vuln?.id, 80);
					if (/^[\w.:-]+$/.test(id)) out[slot.index].push({ id, modified: when(vuln?.modified) });
				}
				const token = typeof result?.next_page_token === "string" ? result.next_page_token : "";
				if (token) next.push({ ...slot, pageToken: token.slice(0, 2000) });
			});
			pending = next;
		}
		return out;
	}

	/** One advisory, or null when OSV has no record of it. */
	async vuln(id: string): Promise<Advisory | null> {
		return parseOsvVuln(await this.record(id));
	}

	/** One advisory's OSV record as OSV sent it (unchecked JSON), or null when OSV has no record of it. Known CVEs keeps its ranges (patch-feed/import-run.ts). */
	async record(id: string): Promise<unknown> {
		const response = await this.send(`/v1/vulns/${encodeURIComponent(id)}`, { method: "GET" });
		if (response.status === 404) return null;
		if (!isOk(response)) throw new OsvUnavailableError(`OSV refused the advisory read (${response.status})`);
		return response.json().catch(() => null);
	}
}

/** Where lookups are cached: tenant-independent (vuln-cache.ts in production, a map in tests). */
export type VulnCacheStore = {
	/** Cached advisory ids per package key, for keys checked after `since`. */
	readQueries(packages: OsvPackage[], since: Date): Promise<Map<string, string[]>>;
	writeQueries(rows: Array<{ pkg: OsvPackage; advisoryIds: string[] }>, at: Date): Promise<void>;
	readAdvisories(ids: string[]): Promise<Map<string, Advisory>>;
	writeAdvisories(advisories: Advisory[], at: Date): Promise<void>;
};

export type VulnMatch = { pkg: PackageRef; osv: OsvPackage; advisory: Advisory; fixedVersion: string | null };

export type MatchResult = {
	matches: VulnMatch[];
	/** Packages OSV was asked about (or answered from the cache). */
	checked: number;
	/** Packages OSV has no data for (an ecosystem it does not cover, or an unreadable name). */
	unsupported: number;
	/** Packages whose lookup failed; their advisories are unknown, not absent. */
	failed: number;
	/** Whether every supported package was looked up. */
	complete: boolean;
	error?: string;
};

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const out: R[] = new Array(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (next < items.length) {
				const i = next++;
				out[i] = await fn(items[i]);
			}
		})
	);
	return out;
}

/**
 * The advisories that affect each package. Answers from the cache where it
 * can, asks OSV for the rest, and stores what OSV said. Never throws for an
 * OSV outage: the packages it could not look up are counted in `failed` and
 * `complete` is false, so a caller keeps its previous results.
 */
export async function matchPackages(
	refs: PackageRef[],
	deps: { store: VulnCacheStore; client?: OsvClient; now?: Date; env?: NodeJS.ProcessEnv }
): Promise<MatchResult> {
	const now = deps.now ?? new Date();
	const byKey = new Map<string, { osv: OsvPackage; refs: PackageRef[] }>();
	let unsupported = 0;
	for (const ref of refs.slice(0, MAX_PACKAGES)) {
		const osv = toOsvPackage(ref);
		if (!osv) {
			unsupported += 1;
			continue;
		}
		const entry = byKey.get(osv.key);
		if (entry) entry.refs.push(ref);
		else byKey.set(osv.key, { osv, refs: [ref] });
	}
	const packages = Array.from(byKey.values()).map((e) => e.osv);
	if (!packages.length) return { matches: [], checked: 0, unsupported, failed: 0, complete: true };
	if (!osvEnabled(deps.env)) {
		return { matches: [], checked: 0, unsupported, failed: packages.length, complete: false, error: "OSV lookups are turned off (SHIELD360_OSV)." };
	}

	const client = deps.client ?? new OsvClient();
	const ids = await deps.store.readQueries(packages, new Date(now.getTime() - QUERY_TTL_MS));
	const modifiedById = new Map<string, Date>();
	const failedKeys = new Set<string>();
	let error: string | undefined;
	const missing = packages.filter((p) => !ids.has(p.key));
	for (let i = 0; i < missing.length; i += QUERY_BATCH) {
		const chunk = missing.slice(i, i + QUERY_BATCH);
		try {
			const answers = await client.queryBatch(chunk);
			const rows = chunk.map((pkg, j) => {
				const found = Array.from(new Set(answers[j].map((a) => a.id))).slice(0, 200);
				for (const a of answers[j]) if (a.modified) modifiedById.set(a.id, a.modified);
				ids.set(pkg.key, found);
				return { pkg, advisoryIds: found };
			});
			await deps.store.writeQueries(rows, now);
		} catch (err) {
			if (!(err instanceof OsvUnavailableError)) throw err;
			error = err.message;
			for (const pkg of chunk) failedKeys.add(pkg.key);
		}
	}

	const wanted = Array.from(new Set(Array.from(ids.values()).flat()));
	const advisories = await deps.store.readAdvisories(wanted);
	const stale = wanted.filter((id) => {
		const cached = advisories.get(id);
		const reported = modifiedById.get(id);
		return !cached || (reported && reported.getTime() > cached.modified.getTime());
	});
	const toFetch = stale.slice(0, MAX_DETAILS);
	const fetched: Advisory[] = [];
	// Past the cap, an advisory with an older cached copy is used as it is; one never read is unknown.
	const unread = new Set<string>(stale.slice(MAX_DETAILS).filter((id) => !advisories.has(id)));
	await mapLimit(toFetch, DETAIL_CONCURRENCY, async (id) => {
		try {
			const advisory = await client.vuln(id);
			if (advisory) {
				fetched.push(advisory);
				advisories.set(id, advisory);
			}
		} catch (err) {
			if (!(err instanceof OsvUnavailableError)) throw err;
			error = err.message;
			if (!advisories.has(id)) unread.add(id);
		}
	});
	if (fetched.length) await deps.store.writeAdvisories(fetched, now);

	const matches: VulnMatch[] = [];
	for (const { osv, refs: sameRefs } of byKey.values()) {
		if (failedKeys.has(osv.key)) continue;
		const found = ids.get(osv.key) || [];
		if (found.some((id) => unread.has(id))) {
			failedKeys.add(osv.key);
			continue;
		}
		for (const id of found) {
			const advisory = advisories.get(id);
			if (!advisory || advisory.withdrawn) continue;
			const fixedVersion = fixedVersionFor(advisory, osv);
			for (const pkg of sameRefs) matches.push({ pkg, osv, advisory, fixedVersion });
		}
	}
	return {
		matches,
		checked: packages.length - failedKeys.size,
		unsupported,
		failed: failedKeys.size,
		complete: failedKeys.size === 0,
		...(error ? { error } : {}),
	};
}
