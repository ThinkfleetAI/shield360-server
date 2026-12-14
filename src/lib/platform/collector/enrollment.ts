import { createHash, randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import { issuedKeyLabel } from "@/lib/platform/issued-key-label";

// Collector enrollment.
//
// An organisation's IT team deploys one install key to every machine. A
// machine exchanges it once for its own collector token, which it uses from
// then on. The install key can only enroll; the token can only report and read
// collection policy. Revoking a token stops one machine; rotating the install
// key stops new enrollments without touching machines already enrolled.
//
// Only SHA-256 hashes are stored. Both secrets are 256 bits of randomness, so
// a plain hash is enough to make a stolen database row useless.

export const INSTALL_KEY_PREFIX = "s360i_";
export const COLLECTOR_TOKEN_PREFIX = "s360c_";
export const COLLECTOR_TOKEN_HEADER = "x-shield360-collector-token";

const MAX_FIELD_LENGTH = 256;

function newSecret(prefix: string) {
	return `${prefix}${randomBytes(32).toString("base64url")}`;
}

/** SHIELD: a new collector token, for enrolment paths other than the install key (connect-code.ts). */
export function newCollectorToken() {
	return newSecret(COLLECTOR_TOKEN_PREFIX);
}

export function hashSecret(secret: string) {
	return createHash("sha256").update(secret).digest("hex");
}


export type InstallKeySummary = {
	id: string;
	name: string;
	keyPrefix: string;
	createdAt: Date;
	expiresAt: Date | null;
	revokedAt: Date | null;
	lastUsedAt: Date | null;
	enrollCount: number;
};

const INSTALL_KEY_SELECT = {
	id: true,
	name: true,
	keyPrefix: true,
	createdAt: true,
	expiresAt: true,
	revokedAt: true,
	lastUsedAt: true,
	enrollCount: true,
} as const;

/** Creates an install key. The plaintext key is returned once and never stored. */
export async function createInstallKey(input: {
	databaseConfigId: string;
	userId: string;
	name: string;
	expiresAt?: Date | null;
}): Promise<{ installKey: string; key: InstallKeySummary }> {
	const installKey = newSecret(INSTALL_KEY_PREFIX);
	const key = await prisma.collectorInstallKey.create({
		data: {
			name: input.name.slice(0, MAX_FIELD_LENGTH),
			keyHash: hashSecret(installKey),
			// SHIELD: the public type marker only; no character of the key is stored.
			keyPrefix: INSTALL_KEY_PREFIX,
			databaseConfigId: input.databaseConfigId,
			createdByUserId: input.userId,
			expiresAt: input.expiresAt ?? null,
		},
		select: INSTALL_KEY_SELECT,
	});
	return { installKey, key: labelled(key) };
}

/** SHIELD: a key is shown by its type marker and record id, never its own characters (keys made before kept some). */
const labelled = (row: InstallKeySummary): InstallKeySummary => ({ ...row, keyPrefix: issuedKeyLabel(INSTALL_KEY_PREFIX, row.id) });

export async function listInstallKeys(databaseConfigId: string): Promise<InstallKeySummary[]> {
	const rows = await prisma.collectorInstallKey.findMany({
		where: { databaseConfigId },
		select: INSTALL_KEY_SELECT,
		orderBy: { createdAt: "desc" },
	});
	return rows.map(labelled);
}

/** Revokes an install key. Machines already enrolled with it keep reporting. */
export async function revokeInstallKey(databaseConfigId: string, id: string) {
	const result = await prisma.collectorInstallKey.updateMany({
		where: { id, databaseConfigId, revokedAt: null },
		data: { revokedAt: new Date() },
	});
	return result.count > 0;
}

/**
 * SHIELD: what enrolled. A machine runs the collector; a browser is the
 * Shield360 browser extension in a managed Chrome or Edge profile; a proxy is
 * `shield360 proxy serve`, the AI proxy apps send their model calls through;
 * an ide is the Shield360 VS Code extension (ide/vscode), which reads the
 * policy and reports what it enforces in the editor. SHIELD: an edge is a
 * Shield360 Edge instance (cli/internal/edge), enrolled with an Edge
 * enrollment token (lib/platform/edge/store.ts), never an install key.
 */
// SHIELD: host agent — a host is `shield360 collector host-agent` (cli/internal/hostagent), enrolled with an install key.
export const DEVICE_KINDS = ["machine", "browser", "proxy", "ide", "edge", "host"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

export const isDeviceKind = (value: unknown): value is DeviceKind =>
	typeof value === "string" && (DEVICE_KINDS as readonly string[]).includes(value);

/** A stored kind this does not recognise is read as a machine, the kind every older row is. */
export const deviceKindOf = (value: unknown): DeviceKind => (isDeviceKind(value) ? value : "machine");

export type EnrollInput = {
	installKey: string;
	/** SHIELD: machine unless the enrolling client says browser, proxy or ide. */
	kind?: DeviceKind;
	hostname: string;
	username?: string;
	osType?: string;
	arch?: string;
	collectorVersion?: string;
};

export type EnrollResult =
	| { ok: true; collectorId: string; token: string }
	| { ok: false; reason: "invalid" | "revoked" | "expired" | "malformed" }
	// SHIELD: plans — the hosted plan's device limit is reached.
	| { ok: false; reason: "limit"; allowed: number };

function clean(value: unknown): string {
	return typeof value === "string" ? value.trim().slice(0, MAX_FIELD_LENGTH) : "";
}

export function parseEnrollInput(body: unknown): EnrollInput | null {
	if (!body || typeof body !== "object" || Array.isArray(body)) return null;
	const b = body as Record<string, unknown>;
	const installKey = clean(b.installKey);
	const hostname = clean(b.hostname);
	if (!installKey.startsWith(INSTALL_KEY_PREFIX) || !hostname) return null;
	// SHIELD: optional, so the collector keeps enrolling as a machine; anything
	// other than a known kind is refused rather than guessed.
	if (b.kind !== undefined && !isDeviceKind(b.kind)) return null;
	return {
		installKey,
		kind: isDeviceKind(b.kind) ? b.kind : "machine",
		hostname,
		username: clean(b.username),
		osType: clean(b.osType),
		arch: clean(b.arch),
		collectorVersion: clean(b.collectorVersion),
	};
}

/** Exchanges an install key for a new collector token for one machine. */
export async function enrollCollector(input: EnrollInput): Promise<EnrollResult> {
	const key = await prisma.collectorInstallKey.findUnique({
		where: { keyHash: hashSecret(input.installKey) },
	});
	if (!key) return { ok: false, reason: "invalid" };
	if (key.revokedAt) return { ok: false, reason: "revoked" };
	if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) {
		return { ok: false, reason: "expired" };
	}
	// SHIELD: a closing organisation enrols no new machines.
	const { isDatabaseConfigReadOnly } = await import("@/lib/offboarding/lifecycle");
	if (await isDatabaseConfigReadOnly(key.databaseConfigId)) return { ok: false, reason: "revoked" };
	// SHIELD: plans — the hosted plan's device limit (no-op elsewhere).
	const { checkDeviceLimitForConfig } = await import("@/lib/billing/limits");
	const overLimit = await checkDeviceLimitForConfig(key.databaseConfigId, input.kind ?? "machine");
	if (overLimit) return { ok: false, reason: "limit", allowed: overLimit.allowed };

	const token = newSecret(COLLECTOR_TOKEN_PREFIX);
	const now = new Date();
	const [device] = await prisma.$transaction([
		prisma.collectorDevice.create({
			data: {
				databaseConfigId: key.databaseConfigId,
				installKeyId: key.id,
				tokenHash: hashSecret(token),
				hostname: input.hostname,
				username: input.username ?? "",
				osType: input.osType ?? "",
				arch: input.arch ?? "",
				collectorVersion: input.collectorVersion ?? "",
				kind: input.kind ?? "machine",
				lastSeenAt: now,
			},
			select: { id: true },
		}),
		prisma.collectorInstallKey.update({
			where: { id: key.id },
			data: { lastUsedAt: now, enrollCount: { increment: 1 } },
		}),
	]);
	return { ok: true, collectorId: device.id, token };
}

export type AuthenticatedCollector = {
	id: string;
	databaseConfigId: string;
	hostname: string;
	/** SHIELD: machine, browser, proxy, ide or edge. */
	kind: DeviceKind;
	/** SHIELD: policy targeting — the account it enrolled as (a browser's profile e-mail). */
	username: string;
};

// Refreshing last-seen on every request would write on every ingest call.
const LAST_SEEN_RESOLUTION_MS = 60_000;

/** Resolves a collector token to its machine, or null when unknown or revoked. */
export async function authenticateCollector(
	token: string | null | undefined
): Promise<AuthenticatedCollector | null> {
	if (!token || !token.startsWith(COLLECTOR_TOKEN_PREFIX)) return null;
	const device = await prisma.collectorDevice.findUnique({
		where: { tokenHash: hashSecret(token) },
		select: {
			id: true,
			databaseConfigId: true,
			hostname: true,
			kind: true,
			// SHIELD: policy targeting.
			username: true,
			revokedAt: true,
			lastSeenAt: true,
		},
	});
	if (!device || device.revokedAt) return null;
	// SHIELD: a closing organisation takes no new data.
	const { isDatabaseConfigReadOnly } = await import("@/lib/offboarding/lifecycle");
	if (await isDatabaseConfigReadOnly(device.databaseConfigId)) return null;
	if (!device.lastSeenAt || Date.now() - device.lastSeenAt.getTime() > LAST_SEEN_RESOLUTION_MS) {
		await prisma.collectorDevice
			.update({ where: { id: device.id }, data: { lastSeenAt: new Date() } })
			.catch(() => undefined);
	}
	return {
		id: device.id,
		databaseConfigId: device.databaseConfigId,
		hostname: device.hostname,
		kind: deviceKindOf(device.kind),
		username: device.username ?? "",
	};
}

export type CollectorDeviceSummary = {
	id: string;
	hostname: string;
	username: string;
	osType: string;
	arch: string;
	collectorVersion: string;
	/** SHIELD: machine, browser, proxy, ide or edge. */
	kind: DeviceKind;
	enrolledAt: Date;
	lastSeenAt: Date | null;
	revokedAt: Date | null;
	installKeyName: string | null;
};

/**
 * SHIELD: computers enrolled in this environment that still hold a token —
 * the desktop collector only, not browser extensions or AI proxies. The
 * denominator for "N of M computers reported", so a quiet laptop shows as the
 * gap between the two rather than as a silently smaller number.
 */
export async function countEnrolledMachines(databaseConfigId: string): Promise<number> {
	const rows = await prisma.collectorDevice.findMany({
		where: { databaseConfigId, revokedAt: null },
		select: { kind: true },
	});
	return rows.filter((row) => deviceKindOf(row.kind) === "machine").length;
}

export async function listCollectorDevices(
	databaseConfigId: string
): Promise<CollectorDeviceSummary[]> {
	const rows = await prisma.collectorDevice.findMany({
		where: { databaseConfigId },
		orderBy: [{ revokedAt: "asc" }, { lastSeenAt: "desc" }],
		select: {
			id: true,
			hostname: true,
			username: true,
			osType: true,
			arch: true,
			collectorVersion: true,
			kind: true,
			enrolledAt: true,
			lastSeenAt: true,
			revokedAt: true,
			installKey: { select: { name: true } },
		},
	});
	return rows.map(({ installKey, ...row }) => ({
		...row,
		kind: deviceKindOf(row.kind),
		installKeyName: installKey?.name ?? null,
	}));
}

/** Revokes one machine's token. The machine must enroll again to report. */
export async function revokeCollectorDevice(databaseConfigId: string, id: string) {
	const result = await prisma.collectorDevice.updateMany({
		where: { id, databaseConfigId, revokedAt: null },
		data: { revokedAt: new Date() },
	});
	return result.count > 0;
}
