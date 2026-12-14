import { UPLOAD_KINDS, UPLOAD_LIMITS, UPLOAD_TYPES, type UploadSettings } from "./shared";

// SHIELD: uploads — the Uploads page's one-click changes, as pure edits of a
// scope's settings: "Allow this type on this route" adds the type to that
// route's allowed list (a route's explicit allow also lets that type past the
// type checks, sdk/rasp/README.md "Upload policy and deep scan"), and "Mark
// this file safe" adds its SHA-256 to the trusted hashes.

export type UploadAction = { action: "allow_type"; route: string; type: string } | { action: "mark_safe"; sha256: string };

const ROUTE = /^\/[\x21\x23-\x26\x28-\x3b\x3d\x3f-\x5b\x5d-\x7e]*$/;
const ALLOWED = new Set<string>([...UPLOAD_KINDS, ...UPLOAD_TYPES]);

export function parseUploadAction(raw: unknown): UploadAction | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const b = raw as Record<string, unknown>;
	if (b.action === "allow_type" && typeof b.route === "string" && ROUTE.test(b.route) && b.route.length <= UPLOAD_LIMITS.route && typeof b.type === "string" && ALLOWED.has(b.type)) {
		return { action: "allow_type", route: b.route, type: b.type };
	}
	if (b.action === "mark_safe" && typeof b.sha256 === "string" && /^[0-9a-f]{64}$/.test(b.sha256.toLowerCase())) return { action: "mark_safe", sha256: b.sha256.toLowerCase() };
	return null;
}

/** The settings after the action; null when it changes nothing or would exceed a limit. `inherited`: the environment's, for an app scope. */
export function applyUploadAction(settings: UploadSettings, a: UploadAction, inherited: UploadSettings = {}): UploadSettings | null {
	if (a.action === "mark_safe") {
		const trusted = settings.trusted ?? [];
		if (trusted.includes(a.sha256) || trusted.length >= UPLOAD_LIMITS.trusted) return null;
		return { ...settings, trusted: [...trusted, a.sha256] };
	}
	const routes = [...(settings.routes ?? [])];
	const i = routes.findIndex((r) => r.route === a.route);
	const base = i >= 0 ? routes[i] : (inherited.routes ?? []).find((r) => r.route === a.route) ?? { route: a.route };
	const allow = base.allow ?? settings.allow ?? inherited.allow ?? [];
	if (allow.includes(a.type)) {
		if (base.allow) return null;
	}
	const next = { ...base, allow: Array.from(new Set([...allow, a.type])).slice(0, UPLOAD_LIMITS.allow) };
	if (i >= 0) routes[i] = next;
	else {
		if (routes.length >= UPLOAD_LIMITS.routes) return null;
		routes.unshift(next);
	}
	return { ...settings, routes };
}
