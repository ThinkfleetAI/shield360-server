import { randomInt } from "crypto";
import prisma from "@/lib/prisma";
import { hashSecret, newCollectorToken } from "@/lib/platform/collector/enrollment";

/**
 * What a code may connect: the browser extension, or the VS Code extension
 * (ide/vscode), which is installed by hand the same way. A code is not tied
 * to either; the client says which it is, and the device is recorded so.
 */
export const CONNECT_KINDS = ["browser", "ide"] as const;
export type ConnectKind = (typeof CONNECT_KINDS)[number];

// SHIELD: connection codes for a browser extension installed by hand.
//
// A managed browser gets the environment's install key from device
// management. A browser where someone installed the extension themselves (from
// the Chrome Web Store) has nothing to read it from, and the install key is an
// environment-wide credential that should not be handed to every person. So an
// administrator creates a code for one browser: short enough to type, valid
// for CODE_TTL_MS, redeemable once. Redeeming it creates the browser's own
// collector token, exactly as enrolling with the install key does.
//
// A code is 10 characters from a 32-letter alphabet, 50 bits. It lives ten
// minutes and dies on first use, so guessing one online is not a practical
// attack. Only its SHA-256 hash is stored.

export const CODE_TTL_MS = 10 * 60 * 1000;

// Crockford's base32: no I, L, O or U, so nothing reads as another letter or a digit.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 10;
const GROUP = 5;

const MAX_FIELD_LENGTH = 256;

/** A new code, grouped for reading aloud: `K7QM4-XP2RB`. */
export function newConnectCode(): string {
	let code = "";
	for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
	return `${code.slice(0, GROUP)}-${code.slice(GROUP)}`;
}

/**
 * The canonical form of what someone typed: upper case, without spaces or
 * dashes, with the letters Crockford's alphabet leaves out read as the digits
 * they look like. Null when it cannot be a code.
 */
export function normalizeConnectCode(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const raw = value
		.toUpperCase()
		.replace(/[\s-]/g, "")
		.replace(/[IL]/g, "1")
		.replace(/O/g, "0");
	if (raw.length !== CODE_LENGTH) return null;
	for (const ch of raw) if (!ALPHABET.includes(ch)) return null;
	return `${raw.slice(0, GROUP)}-${raw.slice(GROUP)}`;
}

/** Creates a code for the given environment. The code is returned once and never stored. */
export async function createConnectCode(input: {
	databaseConfigId: string;
	userId: string;
}): Promise<{ code: string; expiresAt: Date }> {
	const code = newConnectCode();
	const expiresAt = new Date(Date.now() + CODE_TTL_MS);
	await prisma.collectorConnectCode.create({
		data: {
			codeHash: hashSecret(code),
			databaseConfigId: input.databaseConfigId,
			createdByUserId: input.userId,
			expiresAt,
		},
	});
	return { code, expiresAt };
}

export type ConnectInput = {
	code: string;
	/** Browser unless the client says ide. */
	kind?: ConnectKind;
	hostname: string;
	username: string;
	osType: string;
	collectorVersion: string;
};

function clean(value: unknown): string {
	return typeof value === "string" ? value.trim().slice(0, MAX_FIELD_LENGTH) : "";
}

export function parseConnectInput(body: unknown): ConnectInput | null {
	if (!body || typeof body !== "object" || Array.isArray(body)) return null;
	const b = body as Record<string, unknown>;
	const code = normalizeConnectCode(b.code);
	const hostname = clean(b.hostname);
	if (!code || !hostname) return null;
	// Optional, so the browser extension keeps connecting as it did; anything
	// else is refused rather than guessed.
	if (b.kind !== undefined && !(CONNECT_KINDS as readonly unknown[]).includes(b.kind)) return null;
	return {
		code,
		kind: b.kind === "ide" ? "ide" : "browser",
		hostname,
		username: clean(b.username),
		osType: clean(b.osType),
		collectorVersion: clean(b.collectorVersion),
	};
}

export type ConnectResult =
	| { ok: true; collectorId: string; token: string }
	| { ok: false; reason: "invalid" | "expired" | "used" | "closed" }
	// SHIELD: plans — the hosted plan's device limit is reached.
	| { ok: false; reason: "limit"; allowed: number };

/**
 * Redeems a code for a new browser's collector token. The code is claimed
 * with a conditional update before anything is created, so two browsers racing
 * with one code cannot both get a token.
 */
export async function redeemConnectCode(input: ConnectInput): Promise<ConnectResult> {
	const codeHash = hashSecret(input.code);
	const row = await prisma.collectorConnectCode.findUnique({ where: { codeHash } });
	if (!row) return { ok: false, reason: "invalid" };
	if (row.usedAt) return { ok: false, reason: "used" };
	if (row.expiresAt.getTime() <= Date.now()) return { ok: false, reason: "expired" };
	// A closing organisation connects no new browsers.
	const { isDatabaseConfigReadOnly } = await import("@/lib/offboarding/lifecycle");
	if (await isDatabaseConfigReadOnly(row.databaseConfigId)) return { ok: false, reason: "closed" };
	// SHIELD: plans — the hosted plan's device limit (no-op elsewhere).
	const { checkDeviceLimitForConfig } = await import("@/lib/billing/limits");
	const overLimit = await checkDeviceLimitForConfig(row.databaseConfigId);
	if (overLimit) return { ok: false, reason: "limit", allowed: overLimit.allowed };

	const token = newCollectorToken();
	const now = new Date();
	const result = await prisma.$transaction(async (tx) => {
		const claimed = await tx.collectorConnectCode.updateMany({
			where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
			data: { usedAt: now },
		});
		if (claimed.count !== 1) return null;
		const device = await tx.collectorDevice.create({
			data: {
				databaseConfigId: row.databaseConfigId,
				tokenHash: hashSecret(token),
				hostname: input.hostname,
				username: input.username,
				osType: input.osType,
				arch: "",
				collectorVersion: input.collectorVersion,
				kind: input.kind ?? "browser",
				lastSeenAt: now,
			},
			select: { id: true },
		});
		await tx.collectorConnectCode.update({ where: { id: row.id }, data: { deviceId: device.id } });
		return device;
	});
	if (!result) return { ok: false, reason: "used" };
	return { ok: true, collectorId: result.id, token };
}
