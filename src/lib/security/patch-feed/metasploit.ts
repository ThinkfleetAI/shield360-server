import { CVE_ID, getJson, type SignalFetch } from "./signals";

// SHIELD: virtual patching — "exploit module available", from the Metasploit
// Framework's module metadata (rapid7/metasploit-framework,
// db/modules_metadata_base.json, BSD-3-clause). One public JSON document,
// keyed by module; read once a run by the advisory import (import-run.ts)
// alongside KEV and EPSS. Nothing leaves Shield360: it is a plain GET of a
// public file. Bounded: a size cap and a timeout, at most MAX_MSF_NAMES
// module names kept per CVE. A failed read writes nothing, so the stored
// copy from the last good read stays.

export const MSF_URL = "https://raw.githubusercontent.com/rapid7/metasploit-framework/master/db/modules_metadata_base.json";
export const MAX_MSF_BYTES = 40 * 1024 * 1024;
export const MSF_TIMEOUT_MS = 60_000;
/** At most this many module names are kept per CVE (best rank first). */
export const MAX_MSF_NAMES = 5;
/** Metasploit's module ranks: excellent 600, great 500, good 400, normal 300, average 200, low 100, manual 0. */
export const MSF_RANK_GREAT = 500;
export const MSF_SOURCE = "Metasploit Framework (BSD-3-clause)";

const KEPT_TYPES = new Set(["exploit", "auxiliary"]);
const FULLNAME = /^[A-Za-z0-9_./-]{1,200}$/;

/** What the Metasploit Framework has for one CVE. */
export type MsfSignal = {
	/** Exploit and auxiliary modules referencing it. */
	modules: number;
	/** The best module rank (0..600), null when none had a valid rank. */
	bestRank: number | null;
	/** Some module needs no login (its post_auth is false). */
	noLogin: boolean;
	/** The latest disclosure date among the modules (YYYY-MM-DD). */
	latest: string | null;
	/** Module full names, best rank first, at most MAX_MSF_NAMES. */
	names: string[];
};

const rankOf = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 600 ? value : null);
const dayOf = (value: unknown): string | null => {
	if (typeof value !== "string") return null;
	const m = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
	return m ? m[1] : null;
};

/** CVE id → what Metasploit has for it, from modules_metadata_base.json; null when it is not that document. */
export function parseMetasploit(raw: unknown): Map<string, MsfSignal> | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const byCve = new Map<string, { modules: { name: string; rank: number | null }[]; noLogin: boolean; latest: string | null }>();
	for (const value of Object.values(raw as Record<string, unknown>)) {
		if (!value || typeof value !== "object") continue;
		const mod = value as { fullname?: unknown; type?: unknown; rank?: unknown; post_auth?: unknown; disclosure_date?: unknown; references?: unknown };
		if (typeof mod.type !== "string" || !KEPT_TYPES.has(mod.type)) continue;
		if (typeof mod.fullname !== "string" || !FULLNAME.test(mod.fullname)) continue;
		if (!Array.isArray(mod.references)) continue;
		const cves = new Set<string>();
		for (const ref of mod.references) {
			const id = typeof ref === "string" ? ref.trim().toUpperCase() : "";
			if (CVE_ID.test(id)) cves.add(id);
		}
		if (!cves.size) continue;
		const rank = rankOf(mod.rank);
		const date = dayOf(mod.disclosure_date);
		for (const cve of cves) {
			const entry = byCve.get(cve) ?? { modules: [], noLogin: false, latest: null };
			if (!entry.modules.some((m) => m.name === mod.fullname)) entry.modules.push({ name: mod.fullname, rank });
			if (mod.post_auth === false) entry.noLogin = true;
			if (date && (!entry.latest || date > entry.latest)) entry.latest = date;
			byCve.set(cve, entry);
		}
	}
	const out = new Map<string, MsfSignal>();
	byCve.forEach((entry, cve) => {
		const sorted = [...entry.modules].sort((a, b) => (b.rank ?? -1) - (a.rank ?? -1) || a.name.localeCompare(b.name));
		const ranks = sorted.map((m) => m.rank).filter((r): r is number => r !== null);
		out.set(cve, { modules: sorted.length, bestRank: ranks.length ? Math.max(...ranks) : null, noLogin: entry.noLogin, latest: entry.latest, names: sorted.slice(0, MAX_MSF_NAMES).map((m) => m.name) });
	});
	return out;
}

/** An excellent or great module that needs no login: the strongest "someone can just run this" signal after KEV. */
export function isReadyExploit(msf: Pick<MsfSignal, "bestRank" | "noLogin"> | null | undefined): boolean {
	return !!msf && msf.noLogin && (msf.bestRank ?? -1) >= MSF_RANK_GREAT;
}

/** The module metadata; null when it could not be read (the stored module data then stays as it is). */
export async function fetchMetasploit(fetchImpl: SignalFetch, url = MSF_URL): Promise<Map<string, MsfSignal> | null> {
	try {
		return parseMetasploit(await getJson(fetchImpl, url, MAX_MSF_BYTES, MSF_TIMEOUT_MS));
	} catch {
		return null;
	}
}
