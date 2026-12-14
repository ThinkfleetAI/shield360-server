import { registrableDomain } from "./domains";
import { EMAIL_SAFETY_LIMITS as L, type EmailSafetySettingsView } from "./types";

// SHIELD: email safety — a settings save, checked. Client-safe and pure: the
// settings screen and the route read the same rules. Every field is optional
// (what is left out keeps its value); an unknown field, a wrong type, or a
// domain or OAuth client id that is not one is refused by name.

export const EMAIL_SAFETY_TOGGLES = ["aiAssist", "linkExpansion", "domainAgeLookups", "storeDetails", "quarantineAllowed", "storeBodies"] as const;
export type EmailSafetyToggle = (typeof EMAIL_SAFETY_TOGGLES)[number];

const KNOWN = new Set<string>([...EMAIL_SAFETY_TOGGLES, "protectedDomains", "approvedOauthAppIds", "blockedSenderDomains"]);
/** SHIELD: email connectors — most sender domains an organization blocks. */
export const MAX_BLOCKED_DOMAINS = 500;
const DOMAIN = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const OAUTH_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type SettingsParse = { ok: true; settings: EmailSafetySettingsView } | { ok: false; field: string };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A protected domain as stored: lower-case, its registrable part; null when it is not a domain. */
export function cleanDomain(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const value = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^\*\./, "");
	if (!DOMAIN.test(value)) return null;
	return registrableDomain(value) || null;
}

export function parseEmailSafetySettings(body: unknown, before: EmailSafetySettingsView): SettingsParse {
	if (!isObject(body)) return { ok: false, field: "body" };
	for (const key of Object.keys(body)) if (!KNOWN.has(key)) return { ok: false, field: key.slice(0, 40) };
	const next: EmailSafetySettingsView = { ...before, protectedDomains: [...before.protectedDomains], approvedOauthAppIds: [...before.approvedOauthAppIds], blockedSenderDomains: [...(before.blockedSenderDomains ?? [])] };
	for (const key of EMAIL_SAFETY_TOGGLES) {
		if (body[key] === undefined) continue;
		if (typeof body[key] !== "boolean") return { ok: false, field: key };
		next[key] = body[key] as boolean;
	}
	if (body.protectedDomains !== undefined) {
		const list = body.protectedDomains;
		if (!Array.isArray(list) || list.length > L.protectedDomains) return { ok: false, field: "protectedDomains" };
		const clean: string[] = [];
		for (const raw of list) {
			const domain = cleanDomain(raw);
			if (!domain) return { ok: false, field: "protectedDomains" };
			if (!clean.includes(domain)) clean.push(domain);
		}
		next.protectedDomains = clean;
	}
	if (body.blockedSenderDomains !== undefined) {
		const list = body.blockedSenderDomains;
		if (!Array.isArray(list) || list.length > MAX_BLOCKED_DOMAINS) return { ok: false, field: "blockedSenderDomains" };
		const clean: string[] = [];
		for (const raw of list) {
			const domain = cleanDomain(raw);
			if (!domain) return { ok: false, field: "blockedSenderDomains" };
			if (!clean.includes(domain)) clean.push(domain);
		}
		next.blockedSenderDomains = clean;
	}
	if (body.approvedOauthAppIds !== undefined) {
		const list = body.approvedOauthAppIds;
		if (!Array.isArray(list) || list.length > L.oauthAppIds || !list.every((v) => typeof v === "string" && OAUTH_ID.test(v.trim()))) return { ok: false, field: "approvedOauthAppIds" };
		next.approvedOauthAppIds = Array.from(new Set((list as string[]).map((v) => v.trim())));
	}
	return { ok: true, settings: next };
}

/** Which opt-ins a save turned on: what starts leaving the organization's mail. */
export const turnedOn = (before: EmailSafetySettingsView, after: EmailSafetySettingsView): EmailSafetyToggle[] => EMAIL_SAFETY_TOGGLES.filter((k) => !before[k] && after[k]);
