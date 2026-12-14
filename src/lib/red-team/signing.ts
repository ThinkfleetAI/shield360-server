import { createHmac, randomBytes, timingSafeEqual } from "crypto";

// SHIELD: red team — how simulated attack traffic identifies itself.
//
// Every request the runner sends carries
//
//   X-Shield360-Red-Team: v1.<runId>.<unixSeconds>.<hex HMAC-SHA256>
//
// where the HMAC is over "v1.<runId>.<unixSeconds>.<METHOD>.<path>" with the
// run's own key: 32 random bytes made when the run is created, stored
// encrypted, handed once to the runner that claims the run and to the
// environment's Edge instances while the run is active (policy route,
// `edgeRedTeam`). Once the run ends the key is useless: Edge drops it and the
// platform refuses it.
//
// The header lets Shield360's blue team recognize the org's own authorized
// red team: the request is still evaluated normally (so results are real),
// but a verified request never flags or blocks the source address.

export const RED_TEAM_HEADER = "X-Shield360-Red-Team";
/** How far a signature's time may be from now. */
export const RED_TEAM_SKEW_SECONDS = 300;

const RUN_ID = /^[a-z0-9]{8,40}$/;

export function newRunKey(): string {
	return randomBytes(32).toString("hex");
}

/** A step's canary: what the payload carries so a reflection or an event can be tied to the run. */
export function newCanary(): string {
	return `s360rt${randomBytes(5).toString("hex")}`;
}

/** A W3C trace id for a step: the runner sends it as traceparent, so Edge, RASP and SDK events carry it. */
export function newTraceId(): string {
	let id = randomBytes(16).toString("hex");
	while (/^0+$/.test(id)) id = randomBytes(16).toString("hex");
	return id;
}

const mac = (key: string, runId: string, ts: number, method: string, path: string) =>
	createHmac("sha256", Buffer.from(key, "hex")).update(`v1.${runId}.${ts}.${method.toUpperCase()}.${path}`).digest("hex");

/** The header value for one request. `path` excludes the query. */
export function signRequest(key: string, runId: string, method: string, path: string, now: Date = new Date()): string {
	const ts = Math.floor(now.getTime() / 1000);
	return `v1.${runId}.${ts}.${mac(key, runId, ts, method, path)}`;
}

export type VerifiedHeader = { runId: string; at: number };

/**
 * Checks a header value against the keys of the active runs (runId -> key).
 * Constant-time on the signature; null for anything malformed, unknown,
 * stale or wrong.
 */
export function verifyRequest(value: string | null | undefined, keys: ReadonlyMap<string, string>, method: string, path: string, now: Date = new Date()): VerifiedHeader | null {
	if (!value || value.length > 200) return null;
	const parts = value.split(".");
	if (parts.length !== 4 || parts[0] !== "v1") return null;
	const [, runId, tsText, sig] = parts;
	if (!RUN_ID.test(runId) || !/^\d{1,12}$/.test(tsText) || !/^[0-9a-f]{64}$/.test(sig)) return null;
	const ts = Number(tsText);
	if (Math.abs(Math.floor(now.getTime() / 1000) - ts) > RED_TEAM_SKEW_SECONDS) return null;
	const key = keys.get(runId);
	if (!key) return null;
	const want = Buffer.from(mac(key, runId, ts, method, path), "hex");
	const got = Buffer.from(sig, "hex");
	if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
	return { runId, at: ts };
}
