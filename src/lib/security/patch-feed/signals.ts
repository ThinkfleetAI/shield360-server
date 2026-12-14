// SHIELD: virtual patching — exploitation signals for the CVE ids Known CVEs
// holds: CISA's Known Exploited Vulnerabilities catalog (one public JSON
// document) and FIRST's EPSS scores (a public API, asked in batches for our
// ids only). Only CVE ids leave Shield360. Both are bounded: a size cap and
// a timeout per request, at most MAX_EPSS_CVES ids a run, EPSS_BATCH ids a
// request, and the run stops after MAX_CONSECUTIVE_FAILURES failures in a
// row, waiting longer after each.

export const KEV_URL = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";
export const EPSS_URL = "https://api.first.org/data/v1/epss";
export const SIGNAL_TIMEOUT_MS = 30_000;
export const MAX_KEV_BYTES = 20 * 1024 * 1024;
export const EPSS_BATCH = 100;
export const MAX_EPSS_CVES = 5000;
export const MAX_CONSECUTIVE_FAILURES = 3;
export const BACKOFF_BASE_MS = 2000;

export const CVE_ID = /^CVE-\d{4}-\d{4,7}$/;

export type SignalFetch = (url: string, init?: RequestInit) => Promise<Response>;
export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const day = (value: unknown): string | null => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);

/** CVE id → date added, from CISA's KEV document; null when it is not one. */
export function parseKev(raw: unknown): Map<string, string | null> | null {
	const list = (raw as { vulnerabilities?: unknown })?.vulnerabilities;
	if (!Array.isArray(list)) return null;
	const out = new Map<string, string | null>();
	for (const v of list) {
		const id = typeof (v as { cveID?: unknown })?.cveID === "string" ? (v as { cveID: string }).cveID.trim().toUpperCase() : "";
		if (CVE_ID.test(id)) out.set(id, day((v as { dateAdded?: unknown }).dateAdded));
	}
	return out;
}

export type EpssScore = { epss: number; percentile: number | null; date: string | null };

const unit = (value: unknown): number | null => {
	const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
	return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
};

/** CVE id → score, from one EPSS API answer; null when it is not one. */
export function parseEpss(raw: unknown): Map<string, EpssScore> | null {
	const data = (raw as { data?: unknown })?.data;
	if (!Array.isArray(data)) return null;
	const out = new Map<string, EpssScore>();
	for (const row of data) {
		const r = row as { cve?: unknown; epss?: unknown; percentile?: unknown; date?: unknown };
		const id = typeof r?.cve === "string" ? r.cve.trim().toUpperCase() : "";
		const epss = unit(r?.epss);
		if (CVE_ID.test(id) && epss !== null) out.set(id, { epss, percentile: unit(r.percentile), date: day(r.date) });
	}
	return out;
}

/** One bounded JSON GET (also used for the Metasploit module metadata, metasploit.ts). */
export async function getJson(fetchImpl: SignalFetch, url: string, maxBytes: number, timeoutMs = SIGNAL_TIMEOUT_MS): Promise<unknown> {
	const response = await fetchImpl(url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json", "User-Agent": "shield360-known-cves" } });
	if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`);
	const length = Number(response.headers.get("content-length") || 0);
	if (length > maxBytes) throw new Error("too large");
	const text = await response.text();
	if (text.length > maxBytes) throw new Error("too large");
	return JSON.parse(text);
}

/** The KEV catalog; null when it could not be read (the stored flags then stay as they are). */
export async function fetchKev(fetchImpl: SignalFetch, url = KEV_URL): Promise<Map<string, string | null> | null> {
	try {
		return parseKev(await getJson(fetchImpl, url, MAX_KEV_BYTES));
	} catch {
		return null;
	}
}

/** EPSS scores for these CVE ids, in batches; `complete` false when a batch failed or the run stopped. */
export async function fetchEpss(fetchImpl: SignalFetch, cves: string[], sleep: Sleep = realSleep, url = EPSS_URL): Promise<{ scores: Map<string, EpssScore>; complete: boolean }> {
	const all = Array.from(new Set(cves.map((c) => c.toUpperCase()).filter((c) => CVE_ID.test(c))));
	const ids = all.slice(0, MAX_EPSS_CVES);
	const scores = new Map<string, EpssScore>();
	let failures = 0;
	let complete = all.length <= MAX_EPSS_CVES;
	for (let i = 0; i < ids.length; i += EPSS_BATCH) {
		const batch = ids.slice(i, i + EPSS_BATCH);
		try {
			const parsed = parseEpss(await getJson(fetchImpl, `${url}?${new URLSearchParams({ cve: batch.join(","), limit: String(EPSS_BATCH) }).toString()}`, 2 * 1024 * 1024));
			if (!parsed) throw new Error("not an EPSS answer");
			parsed.forEach((v, k) => scores.set(k, v));
			failures = 0;
		} catch {
			complete = false;
			failures += 1;
			if (failures >= MAX_CONSECUTIVE_FAILURES) break;
			await sleep(BACKOFF_BASE_MS * 2 ** (failures - 1));
		}
	}
	return { scores, complete };
}
