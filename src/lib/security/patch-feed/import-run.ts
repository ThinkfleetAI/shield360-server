import { OsvClient, OsvUnavailableError, osvEnabled, toOsvPackage, type OsvPackage, type PackageRef, type VulnCacheStore } from "@/lib/security/code/osv";
import { isOsEcosystem } from "@/lib/security/os-packages/ecosystems";
import { normalizeOsvRecord, OSV_TO_RASP, type NormalizedRecord } from "./osv-normalize";
import { fetchMetasploit, type MsfSignal } from "./metasploit";
import { BACKOFF_BASE_MS, CVE_ID, fetchEpss, fetchKev, MAX_CONSECUTIVE_FAILURES, realSleep, type EpssScore, type SignalFetch, type Sleep } from "./signals";

// SHIELD: virtual patching — the advisory import behind Known CVEs.
//
// Once a day (import-cron.ts), when SHIELD360_KNOWN_CVE_IMPORT is on:
//   1. read which package versions each environment's SDKs reported lately
//      (one bounded, tenant-filtered ClickHouse read per environment) and
//      its code scans found (one bounded Postgres read of the code-scan SBOM,
//      code-components.ts), and dedupe them across tenants: only public
//      package names and versions leave Shield360, never which tenant runs them;
//   2. ask OSV.dev which advisories affect each (POST /v1/querybatch, through
//      the code-security OSV client, sharing its tenant-independent cache of
//      answers, so a package version code security checked lately is not
//      asked again);
//   3. read each advisory not held yet, or that OSV says changed
//      (GET /v1/vulns/{id}), and store it per affected package with its
//      ranges (known_cve_advisories);
//   4. refresh CISA KEV, FIRST EPSS and Metasploit Framework modules
//      (metasploit.ts) for the CVE ids held (known_cve_signals).
// Everything is bounded: at most `maxPackages` package versions asked a run
// (the rest wait for the next run, least recently checked first), IMPORT_BATCH
// a request, MAX_DETAILS_PER_RUN advisory reads, DETAIL_CONCURRENCY at a
// time, a timeout on every request, and after MAX_CONSECUTIVE_FAILURES
// failures in a row the step stops, waiting longer after each failure.
// Never run against production from a developer machine.

export const IMPORT_LOOKBACK_DAYS = 3;
export const IMPORT_BATCH = 500;
export const DEFAULT_MAX_PACKAGES = 5000;
export const MAX_PACKAGES_CEILING = 50_000;
export const MAX_DETAILS_PER_RUN = 2000;
export const DETAIL_CONCURRENCY = 4;
export const MAX_ENVIRONMENTS = 2000;
/** A package version OSV answered for within this long is not asked again. */
export const PACKAGE_REFRESH_MS = 20 * 3600 * 1000;

const SUPPORTED = new Set<string>(Object.values(OSV_TO_RASP));

/** Whether the import may run: SHIELD360_KNOWN_CVE_IMPORT on, and OSV lookups not turned off (SHIELD360_OSV). Off by default. */
export function knownCveImportEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	return /^(on|true|1|yes)$/i.test(String(env.SHIELD360_KNOWN_CVE_IMPORT || "").trim()) && osvEnabled(env);
}

export function maxPackagesPerRun(env: NodeJS.ProcessEnv = process.env): number {
	const n = Number(env.KNOWN_CVE_IMPORT_MAX_PACKAGES);
	return Number.isInteger(n) && n > 0 ? Math.min(n, MAX_PACKAGES_CEILING) : DEFAULT_MAX_PACKAGES;
}

export type SignalRow = { cve: string; kev?: { listed: boolean; dateAdded: string | null }; epss?: EpssScore; /** SHIELD: Metasploit modules; null when the read worked and none reference the CVE. Absent when the read failed (the stored copy stays). */ msf?: MsfSignal | null };

export type ImportRunSummary = { status: "ok" | "partial" | "failed"; packages: number; queried: number; advisories: number; signals: number; error?: string };

/** Where the import reads and writes (import-store.ts in production; maps in tests). */
export type ImportStore = {
	/** The environments (tenant ids) to read reported packages for. */
	environments(): Promise<string[]>;
	/** The package versions one environment reported lately (bounded, tenant-filtered). */
	readComponents(tenantId: string, now: Date): Promise<PackageRef[]>;
	/** The package versions one environment's latest code scans found, in advisory ecosystems (bounded, scoped to the environment). */
	readCodeComponents?(tenantId: string): Promise<PackageRef[]>;
	/** The OSV answer cache shared with code security. */
	queries: Pick<VulnCacheStore, "readQueries" | "writeQueries">;
	/** The `modified` time of each held advisory. */
	storedModified(ids: string[]): Promise<Map<string, Date>>;
	/** Replaces each record's rows (none when withdrawn or nothing applies). */
	writeRecords(records: NormalizedRecord[], at: Date): Promise<void>;
	/** The CVE ids the held advisories are known by. */
	heldCves(): Promise<string[]>;
	writeSignals(rows: SignalRow[], at: Date): Promise<void>;
	startRun(at: Date): Promise<string>;
	finishRun(id: string, summary: ImportRunSummary, at: Date): Promise<void>;
};

export type ImportDeps = {
	store: ImportStore;
	client?: OsvClient;
	fetchImpl?: SignalFetch;
	sleep?: Sleep;
	now?: Date;
	env?: NodeJS.ProcessEnv;
	/** CVE ids of the bundled catalog, so they get KEV and EPSS too. */
	bundledCves?: string[];
	/** SHIELD: CVE impact reports — each environment's read package versions, so detection reuses them instead of reading again. */
	onComponents?: (tenantId: string, refs: PackageRef[]) => void;
};

export type ImportResult = ImportRunSummary & {
	environments: number;
	failedEnvironments: number;
	/** Package versions answered from the shared cache. */
	fresh: number;
	/** Package versions left for a later run (over the per-run cap). */
	deferred: number;
	withdrawn: number;
	kev: boolean;
	epss: boolean;
	/** SHIELD: the Metasploit module metadata was read. */
	metasploit: boolean;
};

/** One environment's package versions: what its SDKs reported and what its code scans found, deduped. `failed` when either could not be read (what could be read is still returned). */
export async function environmentRefs(store: Pick<ImportStore, "readComponents" | "readCodeComponents">, tenantId: string, now: Date): Promise<{ refs: PackageRef[]; failed: boolean }> {
	const [runtime, code] = await Promise.all([
		store.readComponents(tenantId, now).then(
			(refs) => ({ refs, failed: false }),
			() => ({ refs: [] as PackageRef[], failed: true })
		),
		store.readCodeComponents
			? store.readCodeComponents(tenantId).then(
					(refs) => ({ refs, failed: false }),
					() => ({ refs: [] as PackageRef[], failed: true })
				)
			: Promise.resolve({ refs: [] as PackageRef[], failed: false }),
	]);
	const byKey = new Map<string, PackageRef>();
	for (const r of [...runtime.refs, ...code.refs]) {
		const key = `${r.ecosystem}\u0000${r.name}\u0000${r.version}`;
		if (!byKey.has(key)) byKey.set(key, r);
	}
	return { refs: Array.from(byKey.values()), failed: runtime.failed || code.failed };
}

const shortError = (err: unknown) => (err instanceof OsvUnavailableError ? err.message : err instanceof Error ? err.name : "error").slice(0, 200);

/** One import run. Never throws for an outage: what could not be read is left as it was and the run is "partial". */
export async function runKnownCveImport(deps: ImportDeps): Promise<ImportResult> {
	const now = deps.now ?? new Date();
	const env = deps.env ?? process.env;
	const sleep = deps.sleep ?? realSleep;
	const client = deps.client ?? new OsvClient();
	const { store } = deps;
	const runId = await store.startRun(now);
	const result: ImportResult = { status: "ok", environments: 0, failedEnvironments: 0, packages: 0, queried: 0, fresh: 0, deferred: 0, advisories: 0, withdrawn: 0, signals: 0, kev: false, epss: false, metasploit: false };
	let error: string | undefined;
	try {
		// 1. What tenants report, deduped across tenants.
		const byKey = new Map<string, OsvPackage>();
		for (const tenantId of (await store.environments()).slice(0, MAX_ENVIRONMENTS)) {
			result.environments += 1;
			const { refs, failed } = await environmentRefs(store, tenantId, now);
			if (failed) result.failedEnvironments += 1;
			// Detection only sees a complete read: a missing source would look like fixed packages.
			else deps.onComponents?.(tenantId, refs);
			for (const ref of refs) {
				if (!SUPPORTED.has(ref.ecosystem) && !isOsEcosystem(ref.ecosystem)) continue;
				const pkg = toOsvPackage(ref);
				if (pkg && !byKey.has(pkg.key)) byKey.set(pkg.key, pkg);
			}
		}
		const packages = Array.from(byKey.values()).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
		result.packages = packages.length;

		// 2. Which advisories affect each: the cache first, then OSV, bounded.
		const ids = await store.queries.readQueries(packages, new Date(now.getTime() - PACKAGE_REFRESH_MS));
		result.fresh = ids.size;
		const stale = packages.filter((p) => !ids.has(p.key));
		const toQuery = stale.slice(0, maxPackagesPerRun(env));
		result.deferred = stale.length - toQuery.length;
		const hints = new Map<string, Date>();
		let failures = 0;
		for (let i = 0; i < toQuery.length; i += IMPORT_BATCH) {
			const chunk = toQuery.slice(i, i + IMPORT_BATCH);
			try {
				const answers = await client.queryBatch(chunk);
				const rows = chunk.map((pkg, j) => {
					const found = Array.from(new Set(answers[j].map((a) => a.id))).slice(0, 200);
					for (const a of answers[j]) if (a.modified) hints.set(a.id, a.modified);
					ids.set(pkg.key, found);
					return { pkg, advisoryIds: found };
				});
				await store.queries.writeQueries(rows, now);
				result.queried += chunk.length;
				failures = 0;
			} catch (err) {
				if (!(err instanceof OsvUnavailableError)) throw err;
				error = shortError(err);
				failures += 1;
				if (failures >= MAX_CONSECUTIVE_FAILURES) break;
				await sleep(BACKOFF_BASE_MS * 2 ** (failures - 1));
			}
		}

		// 3. The advisories themselves: new ones, and ones OSV says changed.
		const wanted = Array.from(new Set(Array.from(ids.values()).flat()));
		const held = await store.storedModified(wanted);
		const toFetch = wanted.filter((id) => {
			const at = held.get(id);
			const hint = hints.get(id);
			return !at || (hint !== undefined && hint.getTime() > at.getTime());
		});
		if (toFetch.length > MAX_DETAILS_PER_RUN) result.deferred += toFetch.length - MAX_DETAILS_PER_RUN;
		const records: NormalizedRecord[] = [];
		failures = 0;
		const queue = toFetch.slice(0, MAX_DETAILS_PER_RUN);
		for (let i = 0; i < queue.length && failures < MAX_CONSECUTIVE_FAILURES; i += DETAIL_CONCURRENCY) {
			const outcomes = await Promise.all(
				queue.slice(i, i + DETAIL_CONCURRENCY).map(async (id) => {
					try {
						const record = normalizeOsvRecord(await client.record(id));
						if (record) records.push(record);
						return true;
					} catch (err) {
						if (!(err instanceof OsvUnavailableError)) throw err;
						error = shortError(err);
						return false;
					}
				})
			);
			if (outcomes.every(Boolean)) failures = 0;
			else {
				failures += 1;
				if (failures < MAX_CONSECUTIVE_FAILURES) await sleep(BACKOFF_BASE_MS * 2 ** (failures - 1));
				else result.deferred += Math.max(0, queue.length - i - DETAIL_CONCURRENCY);
			}
		}
		if (records.length) await store.writeRecords(records, now);
		result.advisories = records.filter((r) => !r.withdrawn).length;
		result.withdrawn = records.filter((r) => r.withdrawn).length;

		// 4. KEV and EPSS for every CVE id held.
		const cves = Array.from(new Set([...(await store.heldCves()), ...(deps.bundledCves ?? [])].map((c) => c.toUpperCase()).filter((c) => CVE_ID.test(c))));
		if (cves.length) {
			const fetchImpl = deps.fetchImpl ?? ((url, init) => fetch(url, init));
			const kev = await fetchKev(fetchImpl);
			const epss = await fetchEpss(fetchImpl, cves, sleep);
			const msf = await fetchMetasploit(fetchImpl);
			result.kev = kev !== null;
			result.metasploit = msf !== null;
			result.epss = epss.complete;
			if (!kev) error = error ?? "KEV could not be read";
			if (!epss.complete) error = error ?? "EPSS could not be read in full";
			if (!msf) error = error ?? "Metasploit module data could not be read";
			const rows: SignalRow[] = [];
			for (const cve of cves) {
				const row: SignalRow = { cve };
				if (kev) row.kev = { listed: kev.has(cve), dateAdded: kev.get(cve) ?? null };
				const score = epss.scores.get(cve);
				if (score) row.epss = score;
				if (msf) row.msf = msf.get(cve) ?? null;
				if (row.kev || row.epss || row.msf !== undefined) rows.push(row);
			}
			if (rows.length) await store.writeSignals(rows, now);
			result.signals = rows.length;
		}

		const incomplete = !!error || result.failedEnvironments > 0 || result.deferred > 0;
		result.status = result.queried === 0 && toQuery.length > 0 ? "failed" : incomplete ? "partial" : "ok";
	} catch (err) {
		result.status = "failed";
		error = shortError(err);
	}
	if (error) result.error = error;
	await store.finishRun(runId, { status: result.status, packages: result.packages, queried: result.queried, advisories: result.advisories, signals: result.signals, ...(error ? { error } : {}) }, deps.now ?? new Date());
	return result;
}
