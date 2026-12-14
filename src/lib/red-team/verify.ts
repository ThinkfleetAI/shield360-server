import { isIP } from "net";
import { isPrivateAddress } from "@/lib/platform/connectors/datasource/http/safe-fetch";

// SHIELD: red team — proving a target is the organization's own before any
// run. Three ways, each checked by the server, never taken from the request:
//
//   dns       a TXT record at _shield360-red-team.<host> holding
//             shield360-red-team=<token>
//   file      https://<host>/.well-known/shield360-red-team.txt holding the
//             token, fetched through safeFetch (https only, every address
//             and redirect refused when private, loopback, link-local or
//             cloud metadata, a small body, a short timeout)
//   enrolled  the host already reports to this environment through Edge or
//             an SDK (its server spans name it as server.address within
//             the last ENROLLED_LOOKBACK_DAYS)
//
// A private or loopback host (an IP literal, or a name that resolves to one)
// can only be verified as enrolled: Shield360 never asks a customer's runner
// to attack an internal address it has not seen the org's own Edge or SDK
// serve.

export const VERIFY_METHODS = ["dns", "file", "enrolled"] as const;
export type VerifyMethod = (typeof VERIFY_METHODS)[number];

export const DNS_LABEL = "_shield360-red-team";
export const WELL_KNOWN_PATH = "/.well-known/shield360-red-team.txt";
export const TXT_PREFIX = "shield360-red-team=";
export const ENROLLED_LOOKBACK_DAYS = 14;

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const TOKEN = /^[a-f0-9]{32}$/;

/** A host as stored: lower case, no scheme, port, path or trailing dot. IP literals are allowed (enrolled only). */
export function normalizeHost(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	let h = raw.trim().toLowerCase();
	if (!h || h.length > 300) return null;
	h = h.replace(/^[a-z]+:\/\//, "");
	h = h.split("/")[0].split("?")[0].split("#")[0];
	if (h.includes("@")) return null;
	if (h.startsWith("[")) {
		const end = h.indexOf("]");
		if (end < 0) return null;
		const v6 = h.slice(1, end);
		return isIP(v6) === 6 ? v6 : null;
	}
	if (isIP(h)) return h;
	h = h.replace(/:\d+$/, "").replace(/\.$/, "");
	if (isIP(h)) return h;
	return HOST.test(h) && h.includes(".") ? h : h === "localhost" ? h : null;
}

/** Hosts that can only ever be verified as enrolled: loopback, private, link-local, `localhost`, `.local`, `.internal`. */
export function isInternalHost(host: string): boolean {
	if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
	return isIP(host) ? isPrivateAddress(host) : false;
}

export type TxtResolver = (name: string) => Promise<string[][]>;
export type AddressLookup = (host: string) => Promise<string[]>;
export type FileFetcher = (url: string) => Promise<string>;
export type EnrolledCheck = (databaseConfigId: string, host: string, since: Date) => Promise<boolean>;

export type VerifyDeps = { resolveTxt: TxtResolver; lookup: AddressLookup; fetchFile: FileFetcher; enrolled: EnrolledCheck; now: () => Date };

export type VerifyOutcome = { ok: true; method: VerifyMethod } | { ok: false; reason: "internal_not_enrolled" | "not_found" | "unreachable" | "blocked_address" };

/** Whether a name resolves to any internal address (so only enrollment can verify it). */
async function resolvesInternal(host: string, lookup: AddressLookup): Promise<boolean> {
	if (isIP(host)) return isPrivateAddress(host);
	try {
		const addresses = await lookup(host);
		return addresses.some((a) => isPrivateAddress(a));
	} catch {
		return false;
	}
}

export async function verifyTarget(input: { databaseConfigId: string; host: string; token: string; method: VerifyMethod }, deps: VerifyDeps): Promise<VerifyOutcome> {
	const { host, token, method, databaseConfigId } = input;
	if (!TOKEN.test(token)) return { ok: false, reason: "not_found" };
	const since = new Date(deps.now().getTime() - ENROLLED_LOOKBACK_DAYS * 86_400_000);
	if (method === "enrolled") {
		return (await deps.enrolled(databaseConfigId, host, since).catch(() => false)) ? { ok: true, method } : { ok: false, reason: "not_found" };
	}
	if (isInternalHost(host) || (await resolvesInternal(host, deps.lookup))) return { ok: false, reason: "internal_not_enrolled" };
	if (method === "dns") {
		try {
			const records = await deps.resolveTxt(`${DNS_LABEL}.${host}`);
			const values = records.map((chunks) => chunks.join("").trim());
			return values.includes(`${TXT_PREFIX}${token}`) ? { ok: true, method } : { ok: false, reason: "not_found" };
		} catch {
			return { ok: false, reason: "not_found" };
		}
	}
	try {
		const body = await deps.fetchFile(`https://${host}${WELL_KNOWN_PATH}`);
		const lines = body.split(/\r?\n/).map((l) => l.trim());
		return lines.includes(token) || lines.includes(`${TXT_PREFIX}${token}`) ? { ok: true, method } : { ok: false, reason: "not_found" };
	} catch (err) {
		return { ok: false, reason: err instanceof Error && err.name === "SsrfError" ? "blocked_address" : "unreachable" };
	}
}

/**
 * Whether a host may be run against now: verified, and, when it is internal
 * (or resolves to an internal address), verified as enrolled. Re-checked when
 * a run is created, so a DNS change after verification cannot point a run
 * at an internal address.
 */
export async function hostRunnable(host: string, method: VerifyMethod | null, lookup: AddressLookup): Promise<boolean> {
	if (!method) return false;
	if (method === "enrolled") return true;
	return !(isInternalHost(host) || (await resolvesInternal(host, lookup)));
}

/** The real dependencies: node's resolver, safeFetch, and the environment's spans. */
export async function defaultVerifyDeps(): Promise<VerifyDeps> {
	const dns = await import("dns");
	const { safeFetch } = await import("@/lib/platform/connectors/datasource/http/safe-fetch");
	return {
		resolveTxt: (name) => dns.promises.resolveTxt(name),
		lookup: async (host) => (await dns.promises.lookup(host, { all: true })).map((a) => a.address),
		fetchFile: async (url) => {
			const body = await safeFetch<unknown>(url, { timeoutMs: 5000, maxResponseBytes: 4096, headers: { Accept: "text/plain", "User-Agent": "Shield360-RedTeam-Verify/1.0" } });
			return typeof body === "string" ? body : JSON.stringify(body);
		},
		enrolled: hostEnrolled,
		now: () => new Date(),
	};
}

/** The host appears as server.address on this environment's own spans (Edge or an SDK) since `since`. */
export async function hostEnrolled(databaseConfigId: string, host: string, since: Date): Promise<boolean> {
	const { queryScopedTracesSql, traceReadScope } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(databaseConfigId);
	const sql = `SELECT count() AS n FROM ${scope.table} WHERE Timestamp >= toDateTime64({since:UInt64}, 9) AND SpanKind IN ('Server', 'SPAN_KIND_SERVER') AND (SpanAttributes['server.address'] = {host:String} OR SpanAttributes['net.host.name'] = {host:String} OR SpanAttributes['http.host'] = {host:String}) LIMIT 1`;
	const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: { since: Math.floor(since.getTime() / 1000), host }, clickhouse_settings: { max_execution_time: 10 } });
	if (err) return false;
	const row = (Array.isArray(data) ? data[0] : null) as Record<string, unknown> | null;
	return Number(row?.n ?? 0) > 0;
}
