// SHIELD: "Secured by Shield360" badge — what a badge is, pure and client-safe.
//
// A site owner shows a badge for one app (its service.name) in one
// environment. The badge names the checks it stands for; it verifies only
// while every one of them passed at an evaluation that is still fresh, the
// organisation still holds the Security module, and the badge is enabled.
// Anything else shows a neutral "verification unavailable", never a badge
// that claims more than was checked.
//
// The public id in its URLs is random (144 bits) and never an internal id,
// so a badge cannot be found from the app, the organisation or another badge.

import { isValidAppName } from "@/lib/security/app-identity";

export const BADGE_CHECKS = ["reporting", "guard", "injection", "plan"] as const;
export type BadgeCheck = (typeof BADGE_CHECKS)[number];
export const isBadgeCheck = (value: unknown): value is BadgeCheck => typeof value === "string" && (BADGE_CHECKS as readonly string[]).includes(value);

export const BADGE_STATUSES = ["pending", "verified", "failing", "unavailable"] as const;
export type BadgeStatus = (typeof BADGE_STATUSES)[number];

/** How far back each check looks for its evidence. */
export const REPORTING_WINDOW_MS = 24 * 60 * 60 * 1000;
export const ACTIVITY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** An evaluation older than this no longer verifies a badge (the job runs every 15 minutes). */
export const STALE_AFTER_MS = 60 * 60 * 1000;
/** A signed statement is good for at most this long. */
export const STATEMENT_TTL_MS = 60 * 60 * 1000;
/** How long browsers and caches may keep a badge image or statement. */
export const PUBLIC_MAX_AGE_SECONDS = 300;

export const MAX_ALLOWED_DOMAINS = 10;
export const MAX_DISPLAY_NAME_LENGTH = 80;

/** The JWS `typ` of a badge statement. */
export const BADGE_STATEMENT_TYPE = "shield360-badge+jwt";

const PUBLIC_ID = /^[A-Za-z0-9_-]{24}$/;
export const isPublicBadgeId = (value: unknown): value is string => typeof value === "string" && PUBLIC_ID.test(value);

export type CheckResult = {
	id: BadgeCheck;
	passed: boolean;
	/** When the evidence was last seen, where there is a time to give. */
	lastSeen?: string | null;
	/** The check could not be read (an outage); it does not pass. */
	error?: boolean;
};

/** The status an evaluation gives: every selected check passed, the module held. */
export function statusOf(checks: readonly BadgeCheck[], results: readonly CheckResult[], moduleHeld: boolean): BadgeStatus {
	if (!moduleHeld) return "unavailable";
	if (!checks.length) return "failing";
	const passed = new Set(results.filter((r) => r.passed).map((r) => r.id));
	return checks.every((c) => passed.has(c)) ? "verified" : "failing";
}

export type BadgeRecordState = {
	enabled: boolean;
	status: string;
	evaluatedAt: Date | null;
};

/**
 * Whether a badge verifies right now, as the public sees it: enabled, verified
 * at its last evaluation, that evaluation fresh, and the module still held.
 */
export function verifiesNow(badge: BadgeRecordState, moduleHeld: boolean, now: Date = new Date()): boolean {
	if (!badge.enabled || badge.status !== "verified" || !badge.evaluatedAt || !moduleHeld) return false;
	const age = now.getTime() - badge.evaluatedAt.getTime();
	return age >= -60_000 && age <= STALE_AFTER_MS;
}

// ---------------------------------------------------------------- domains

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})+$`);

/** A host name as the owner typed it (a bare host or a URL), lower-cased, or "" when it is not one. */
export function domainOf(value: unknown): string {
	if (typeof value !== "string") return "";
	let text = value.trim().toLowerCase();
	if (!text) return "";
	if (/^[a-z][a-z0-9+.-]*:\/\//.test(text)) {
		try {
			text = new URL(text).hostname;
		} catch {
			return "";
		}
	}
	text = text.replace(/\.$/, "");
	return HOST.test(text) ? text : "";
}

/** Whether `host` is one of `domains` or beneath one of them. */
export function hostAllowed(host: string, domains: readonly string[]): boolean {
	const h = host.toLowerCase().replace(/\.$/, "");
	return domains.some((d) => h === d || h.endsWith(`.${d}`));
}

/** The host of a Referer or Origin header value, or "" when there is none to read. */
export function hostOfHeader(value: string | null | undefined): string {
	if (!value || value === "null") return "";
	try {
		const url = new URL(value);
		return url.protocol === "http:" || url.protocol === "https:" ? url.hostname.toLowerCase() : "";
	} catch {
		return "";
	}
}

export type PlacementVerdict = "allowed" | "denied" | "unknown";

/**
 * Where the badge is being shown, judged from the Origin or Referer header —
 * best effort: a page or browser that sends neither (Referrer-Policy:
 * no-referrer) is "unknown" and treated as allowed, and a header can be
 * forged by anything that is not a browser. With no domains listed, anywhere.
 * Shield360's own pages (the settings preview, the verification page) count
 * as allowed.
 */
export function placementOf(headers: Headers, domains: readonly string[], ownHosts: readonly string[] = []): PlacementVerdict {
	if (!domains.length) return "allowed";
	const host = hostOfHeader(headers.get("origin")) || hostOfHeader(headers.get("referer"));
	if (!host) return "unknown";
	if (ownHosts.some((own) => own && own === host)) return "allowed";
	return hostAllowed(host, domains) ? "allowed" : "denied";
}

// ---------------------------------------------------------------- settings input

export type BadgeSettings = {
	enabled: boolean;
	checks: BadgeCheck[];
	allowedDomains: string[];
	showOrganisation: boolean;
	displayName: string | null;
};

export const DEFAULT_BADGE_SETTINGS: BadgeSettings = Object.freeze({
	enabled: false,
	checks: [...BADGE_CHECKS],
	allowedDomains: [],
	showOrganisation: false,
	displayName: null,
}) as BadgeSettings;

/** A display name: printable, no markup characters, at most 80 characters; "" clears it. */
const DISPLAY_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .,'&()_:/@+-]*$/u;

export type SettingsError = "checks" | "domains" | "display_name" | "shape";

/**
 * The settings a change asks for, on top of `current`; only the fields given
 * change. Refuses (rather than drops) anything malformed: an empty or unknown
 * check, a domain that is not a host name, too many domains, a display name
 * with markup.
 */
export function parseBadgeSettings(body: unknown, current: BadgeSettings = DEFAULT_BADGE_SETTINGS): [SettingsError, null] | [null, BadgeSettings] {
	if (!body || typeof body !== "object" || Array.isArray(body)) return ["shape", null];
	const b = body as Record<string, unknown>;
	const next: BadgeSettings = { ...current, checks: [...current.checks], allowedDomains: [...current.allowedDomains] };
	if (b.enabled !== undefined) {
		if (typeof b.enabled !== "boolean") return ["shape", null];
		next.enabled = b.enabled;
	}
	if (b.showOrganisation !== undefined) {
		if (typeof b.showOrganisation !== "boolean") return ["shape", null];
		next.showOrganisation = b.showOrganisation;
	}
	if (b.checks !== undefined) {
		if (!Array.isArray(b.checks) || !b.checks.length || b.checks.length > BADGE_CHECKS.length || !b.checks.every(isBadgeCheck)) return ["checks", null];
		next.checks = BADGE_CHECKS.filter((c) => (b.checks as string[]).includes(c));
	}
	if (b.allowedDomains !== undefined) {
		if (!Array.isArray(b.allowedDomains) || b.allowedDomains.length > MAX_ALLOWED_DOMAINS) return ["domains", null];
		const domains = b.allowedDomains.map(domainOf);
		if (domains.some((d) => !d)) return ["domains", null];
		next.allowedDomains = Array.from(new Set(domains)).sort();
	}
	if (b.displayName !== undefined) {
		if (b.displayName === null || b.displayName === "") next.displayName = null;
		else if (typeof b.displayName !== "string") return ["display_name", null];
		else {
			const name = b.displayName.trim().replace(/\s+/g, " ");
			if (!name) next.displayName = null;
			else if (name.length > MAX_DISPLAY_NAME_LENGTH || !DISPLAY_NAME.test(name)) return ["display_name", null];
			else next.displayName = name;
		}
	}
	return [null, next];
}

/** The app named in a request, validated like a service name. */
export const badgeAppOf = (value: unknown): string => (typeof value === "string" && isValidAppName(value.trim()) ? value.trim() : "");

// ---------------------------------------------------------------- embed

/** The badge's public addresses on this deployment. */
export function badgeUrls(baseUrl: string, publicId: string) {
	const base = baseUrl.replace(/\/+$/, "");
	return {
		image: `${base}/badge/${publicId}.svg`,
		page: `${base}/verify/badge/${publicId}`,
		statement: `${base}/api/badges/${publicId}`,
		keys: `${base}/api/badges/keys`,
	};
}

const escapeAttr = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * What a site owner pastes: the image badge (a link around a script-free SVG
 * image) and a text-only link for pages that load no third-party images.
 * Neither runs script on the owner's page.
 */
export function embedSnippets(baseUrl: string, publicId: string, alt: string, linkText: string) {
	const urls = badgeUrls(baseUrl, publicId);
	return {
		image: `<a href="${escapeAttr(urls.page)}" target="_blank" rel="noopener"><img src="${escapeAttr(urls.image)}" alt="${escapeAttr(alt)}" height="28"></a>`,
		text: `<a href="${escapeAttr(urls.page)}" target="_blank" rel="noopener">${escapeAttr(linkText)}</a>`,
	};
}
