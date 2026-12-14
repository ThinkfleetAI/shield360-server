import { readFileSync } from "node:fs";
import { REVOKED_LICENSE_IDS } from "@/lib/licensing/keys";
import {
	MAX_REVOCATION_LIST_LENGTH,
	mergeRevoked,
	newestList,
	verifyRevocationList,
	type RevocationPayload,
} from "@/lib/licensing/revocations";
import type { LicenseRevocationStatus, RevocationListSource, RevocationProblemReason } from "@/lib/licensing/types";

// SHIELD: licensing — where a self-hosted install finds signed revocation
// lists, and which one is in force.
//
//   image   SHIELD360_LICENSE_REVOCATION_FILE, the list baked into the image
//           when it was built (src/Dockerfile; empty when the build could not
//           reach the SaaS)
//   upload  an administrator's upload in Settings → Licence (Postgres)
//   online  fetched from SHIELD360_LICENSE_REVOCATION_URL, only when that is
//           set: off by default, at most once a day, a plain GET with nothing
//           identifying this install; stored in the same row as an upload
//
// The newest valid list (highest sequence) wins and is merged with
// REVOKED_LICENSE_IDS. A list that does not verify is ignored and reported.
// Licensing is inert outside self-hosted, so none of this runs in the SaaS.

type Env = Record<string, string | undefined>;
type Candidate = { source: RevocationListSource; list: RevocationPayload; updatedAt?: Date | null };
type Problem = { source: RevocationListSource; reason: RevocationProblemReason };

export const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const REFRESH_TIMEOUT_MS = 10 * 1000;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type LoadedRevocations = { revoked: ReadonlySet<string>; status: LicenseRevocationStatus };

/** The list baked into the image, verified. Missing or empty is no list, not a problem. */
export function readImageList(env: Env = process.env): { candidate: Candidate | null; problem: Problem | null } {
	const path = env.SHIELD360_LICENSE_REVOCATION_FILE?.trim();
	if (!path) return { candidate: null, problem: null };
	let text = "";
	try {
		text = readFileSync(path, "utf8").trim();
	} catch (error) {
		// No file is the same as an empty one; anything else is worth reporting.
		const code = (error as NodeJS.ErrnoException | undefined)?.code;
		return { candidate: null, problem: code === "ENOENT" ? null : { source: "image", reason: "unreadable" } };
	}
	if (!text) return { candidate: null, problem: null };
	const verified = verifyRevocationList(text);
	return verified.ok
		? { candidate: { source: "image", list: verified.list }, problem: null }
		: { candidate: null, problem: { source: "image", reason: verified.reason } };
}

/** SHIELD360_LICENSE_REVOCATION_URL when it is a usable http(s) URL; "invalid" when set but not one. */
export function revocationUrl(env: Env = process.env): URL | "invalid" | null {
	const raw = env.SHIELD360_LICENSE_REVOCATION_URL?.trim();
	if (!raw) return null;
	try {
		const url = new URL(raw);
		if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return "invalid";
		return url;
	} catch {
		return "invalid";
	}
}

let refreshing: Promise<void> | null = null;

/**
 * Fetches the list from SHIELD360_LICENSE_REVOCATION_URL and stores it when
 * it verifies and is newer than `newerThan`. Does nothing when the variable
 * is unset. Records the check either way; never throws.
 */
export async function refreshRevocations(
	env: Env = process.env,
	options: { now?: Date; fetchImpl?: FetchLike; newerThan?: number } = {}
): Promise<{ checked: boolean; saved: boolean; error: RevocationProblemReason | null }> {
	const url = revocationUrl(env);
	if (!url) return { checked: false, saved: false, error: null };
	const now = options.now ?? new Date();
	const store = await import("@/lib/licensing/store");
	const record = async (error: RevocationProblemReason | null, saved = false) => {
		await store.recordRevocationRefresh(now, error).catch(() => undefined);
		return { checked: true, saved, error };
	};
	if (url === "invalid") return record("invalid_url");

	let text: string;
	try {
		const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
		// A bare GET: no cookies, no credentials, no headers that say who is asking.
		const response = await fetchImpl(url.toString(), {
			method: "GET",
			headers: { accept: "text/plain" },
			cache: "no-store",
			credentials: "omit",
			redirect: "follow",
			signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
		});
		if (!response.ok) return record("fetch_failed");
		text = (await response.text()).trim();
	} catch {
		return record("fetch_failed");
	}
	if (text.length > MAX_REVOCATION_LIST_LENGTH) return record("malformed");
	const verified = verifyRevocationList(text);
	if (!verified.ok) return record(verified.reason);
	if (options.newerThan !== undefined && verified.list.sequence <= options.newerThan) return record(null);
	const saved = await store
		.saveStoredRevocations({ token: text, sequence: verified.list.sequence, source: "online", now })
		.catch(() => false);
	return record(null, saved);
}

function isDue(refreshedAt: Date | null | undefined, now: Date) {
	if (!refreshedAt) return true;
	const age = now.getTime() - refreshedAt.getTime();
	return age >= REFRESH_INTERVAL_MS || age < 0;
}

/**
 * The revocations in force: the built-in ids merged with the newest valid
 * list, and what Settings → Licence shows about them. Refreshes online first
 * when that is turned on and a day has passed. Never throws.
 */
export async function loadRevocations(
	env: Env = process.env,
	options: { now?: number; fetchImpl?: FetchLike; builtIn?: ReadonlySet<string> } = {}
): Promise<LoadedRevocations> {
	const now = new Date(options.now ?? Date.now());
	const builtIn = options.builtIn ?? REVOKED_LICENSE_IDS;
	const problems: Problem[] = [];
	const image = readImageList(env);
	if (image.problem) problems.push(image.problem);

	const store = await import("@/lib/licensing/store");
	// undefined: Postgres could not be read (reported); null: nothing stored yet.
	const readStored = async () => {
		try {
			return await store.readStoredRevocations();
		} catch {
			return undefined;
		}
	};
	let stored = await readStored();
	const url = revocationUrl(env);
	if (url && stored !== undefined && isDue(stored?.refreshedAt, now)) {
		if (!refreshing) {
			const newerThan = Math.max(image.candidate?.list.sequence ?? 0, stored?.sequence ?? 0);
			refreshing = refreshRevocations(env, { now, fetchImpl: options.fetchImpl, newerThan })
				.then(() => undefined)
				.finally(() => {
					refreshing = null;
				});
		}
		await refreshing;
		stored = await readStored();
	}
	if (stored === undefined) problems.push({ source: "upload", reason: "unreadable" });

	let storedCandidate: Candidate | null = null;
	if (stored?.token) {
		const source: RevocationListSource = stored.source === "online" ? "online" : "upload";
		const verified = verifyRevocationList(stored.token);
		if (verified.ok) storedCandidate = { source, list: verified.list, updatedAt: stored.updatedAt };
		else problems.push({ source, reason: verified.reason });
	}
	if (url && stored?.refreshError) {
		const reason = stored.refreshError as RevocationProblemReason;
		if (!problems.some((p) => p.source === "online" && p.reason === reason)) problems.push({ source: "online", reason });
	}

	const newest = newestList([image.candidate, storedCandidate]);
	return {
		revoked: mergeRevoked(newest?.list ?? null, builtIn),
		status: {
			builtIn: builtIn.size,
			list: newest
				? {
						source: newest.source,
						sequence: newest.list.sequence,
						issuedAt: newest.list.issuedAt,
						kid: newest.list.kid,
						count: newest.list.revoked.length,
						...(newest.updatedAt ? { updatedAt: newest.updatedAt.toISOString() } : {}),
					}
				: null,
			problems,
			online: { enabled: Boolean(url), lastCheckedAt: stored?.refreshedAt ? stored.refreshedAt.toISOString() : null },
		},
	};
}
