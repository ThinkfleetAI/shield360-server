import { randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import { decryptValue, encryptValue } from "@/utils/crypto";

// SHIELD: AI account identity — the organisation's settings, stored.
//
// What the organisation counts as its own (approved Anthropic organisations,
// ChatGPT workspaces, Cursor teams and email domains) and what of an AI
// account's email is kept. No row reads as the defaults: emails captured,
// company-domain ones in full, personal ones masked.

export type AiAccountSettings = {
	captureEmails: boolean;
	storePersonalEmails: boolean;
	anthropicOrgIds: string[];
	chatgptWorkspaceIds: string[];
	cursorTeamIds: string[];
	emailDomains: string[];
};

export const DEFAULT_AI_ACCOUNT_SETTINGS: Readonly<AiAccountSettings> = Object.freeze({
	captureEmails: true,
	storePersonalEmails: false,
	anthropicOrgIds: [],
	chatgptWorkspaceIds: [],
	cursorTeamIds: [],
	emailDomains: [],
});

export const LIST_KEYS = ["anthropicOrgIds", "chatgptWorkspaceIds", "cursorTeamIds", "emailDomains"] as const;
export type ListKey = (typeof LIST_KEYS)[number];

/** Most identifiers an organisation lists per kind. */
export const MAX_LIST = 200;

const PATTERNS: Record<ListKey, RegExp> = {
	// Anthropic organisation UUIDs.
	anthropicOrgIds: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
	// ChatGPT account (workspace) ids: a UUID, or an older opaque id.
	chatgptWorkspaceIds: /^[A-Za-z0-9_-]{6,64}$/,
	// Cursor team ids are numbers.
	cursorTeamIds: /^[0-9]{1,20}$/,
	emailDomains: /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
};

function normaliseItem(key: ListKey, value: string): string {
	const text = value.trim();
	if (key === "emailDomains") return text.toLowerCase().replace(/^@/, "");
	if (key === "anthropicOrgIds") return text.toLowerCase();
	return text;
}

export type SettingsParse = { ok: true; settings: AiAccountSettings } | { ok: false; field: string };

/** Validate a settings body. Unknown fields are ignored; a bad one names the field. */
export function parseAiAccountSettings(body: unknown, current: AiAccountSettings = DEFAULT_AI_ACCOUNT_SETTINGS): SettingsParse {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "settings" };
	const input = body as Record<string, unknown>;
	const out: AiAccountSettings = { ...current, ...Object.fromEntries(LIST_KEYS.map((k) => [k, [...current[k]]])) } as AiAccountSettings;
	for (const flag of ["captureEmails", "storePersonalEmails"] as const) {
		if (input[flag] === undefined) continue;
		if (typeof input[flag] !== "boolean") return { ok: false, field: flag };
		out[flag] = input[flag] as boolean;
	}
	for (const key of LIST_KEYS) {
		const raw = input[key];
		if (raw === undefined) continue;
		if (!Array.isArray(raw) || raw.length > MAX_LIST) return { ok: false, field: key };
		const seen = new Set<string>();
		for (const item of raw) {
			if (typeof item !== "string") return { ok: false, field: key };
			const value = normaliseItem(key, item);
			if (!value) continue;
			if (!PATTERNS[key].test(value)) return { ok: false, field: key };
			seen.add(value);
		}
		out[key] = Array.from(seen);
	}
	return { ok: true, settings: out };
}

type Row = {
	captureEmails: boolean;
	storePersonalEmails: boolean;
	anthropicOrgIds: string[];
	chatgptWorkspaceIds: string[];
	cursorTeamIds: string[];
	emailDomains: string[];
	updatedAt?: Date | null;
	updatedByUserId?: string | null;
};

export function settingsFromRow(row: Row | null | undefined): AiAccountSettings {
	if (!row) return { ...DEFAULT_AI_ACCOUNT_SETTINGS, anthropicOrgIds: [], chatgptWorkspaceIds: [], cursorTeamIds: [], emailDomains: [] };
	return {
		captureEmails: row.captureEmails,
		storePersonalEmails: row.storePersonalEmails,
		anthropicOrgIds: row.anthropicOrgIds ?? [],
		chatgptWorkspaceIds: row.chatgptWorkspaceIds ?? [],
		cursorTeamIds: row.cursorTeamIds ?? [],
		emailDomains: row.emailDomains ?? [],
	};
}

const SELECT = {
	captureEmails: true,
	storePersonalEmails: true,
	anthropicOrgIds: true,
	chatgptWorkspaceIds: true,
	cursorTeamIds: true,
	emailDomains: true,
	updatedAt: true,
	updatedByUserId: true,
} as const;

export async function getAiAccountSettings(organisationId: string) {
	const row = await prisma.aiAccountSettings.findUnique({ where: { organisationId }, select: SELECT });
	return { settings: settingsFromRow(row), updatedAt: row?.updatedAt ?? null, updatedByUserId: row?.updatedByUserId ?? null };
}

export async function saveAiAccountSettings(organisationId: string, settings: AiAccountSettings, userId: string | null) {
	const data = { ...settings, updatedByUserId: userId };
	await prisma.aiAccountSettings.upsert({ where: { organisationId }, create: { organisationId, ...data }, update: data });
}

/**
 * The organisation's key for hashing account identifiers — made on first use,
 * kept encrypted, never sent anywhere. Two callers racing to make it both end
 * up with whichever was saved first.
 */
export async function getAccountHashKey(organisationId: string): Promise<string> {
	const read = async () =>
		(await prisma.aiAccountSettings.findUnique({ where: { organisationId }, select: { emailHashKey: true } }))?.emailHashKey;
	let stored = await read();
	if (!stored) {
		const fresh = encryptValue(randomBytes(32).toString("hex"));
		await prisma.aiAccountSettings.upsert({ where: { organisationId }, create: { organisationId, emailHashKey: fresh }, update: {} });
		await prisma.aiAccountSettings.updateMany({ where: { organisationId, emailHashKey: null }, data: { emailHashKey: fresh } });
		stored = await read();
	}
	if (!stored) throw new Error("No account hash key could be made.");
	return decryptValue(stored);
}

/** The names of the settings that changed, for the audit record (never their values). */
export function changedSettings(before: AiAccountSettings, after: AiAccountSettings): string[] {
	return (Object.keys(after) as (keyof AiAccountSettings)[]).filter(
		(key) => JSON.stringify(before[key]) !== JSON.stringify(after[key])
	);
}
