import { canonicalIp, FINGERPRINT, isNetwork, SESSION, UUID } from "./identity";
import { WA_DEFAULT_RANGE, isSubjectKind, isWaRange, isWaSessionSort, type Subject, type WaRange, type WaSessionSort } from "./shared";

// SHIELD: web analytics — what a console read may ask for, validated. Null
// (or ok: false) for anything malformed: the routes answer 400.

export function parseRange(params: URLSearchParams): WaRange | null {
	const range = params.get("range") || WA_DEFAULT_RANGE;
	return isWaRange(range) ? range : null;
}

/** A page's sessions order; newest first when not asked. */
export function parseSessionSort(params: URLSearchParams): WaSessionSort | null {
	const sort = params.get("sort") || "recent";
	return isWaSessionSort(sort) ? sort : null;
}

export function parsePath(params: URLSearchParams): string | null {
	const path = params.get("path");
	// eslint-disable-next-line no-control-regex
	if (!path || path.length > 512 || !path.startsWith("/") || /[\u0000-\u001f\u007f]/.test(path)) return null;
	return path;
}

/** An address or a network as the tables keep it, or null. */
export function parseIp(value: string | null): string | null {
	if (!value || value.length > 64) return null;
	if (value.includes("/")) return isNetwork(value.toLowerCase()) ? value.toLowerCase() : null;
	return canonicalIp(value);
}

export type SubjectParse = { ok: true; subject: Subject } | { ok: false; field: "kind" | "value" | "ip" };

export function parseSubject(params: URLSearchParams): SubjectParse {
	const kind = params.get("kind");
	const raw = (params.get("value") || "").trim();
	if (!isSubjectKind(kind)) return { ok: false, field: "kind" };
	const value = raw.toLowerCase();
	if (kind === "visitor") return UUID.test(value) ? { ok: true, subject: { kind, value } } : { ok: false, field: "value" };
	if (kind === "session") return SESSION.test(value) ? { ok: true, subject: { kind, value } } : { ok: false, field: "value" };
	if (kind === "fingerprint") {
		if (!FINGERPRINT.test(value)) return { ok: false, field: "value" };
		const ip = parseIp(params.get("ip"));
		return ip ? { ok: true, subject: { kind, value, ip } } : { ok: false, field: "ip" };
	}
	const ip = parseIp(raw);
	return ip ? { ok: true, subject: { kind, value: ip } } : { ok: false, field: "value" };
}

/** Whether a subject names a full client address (not a network), which only some roles may look up. */
export function namesFullAddress(subject: Subject): boolean {
	const ip = subject.kind === "ip" ? subject.value : subject.kind === "fingerprint" ? subject.ip ?? "" : "";
	return !!ip && !isNetwork(ip);
}
