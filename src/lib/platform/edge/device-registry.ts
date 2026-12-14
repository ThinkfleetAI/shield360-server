import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { isPrivateJwk, normalizeDevicePublicKey } from "./device-keys";
import { isPseudonymousUserRef } from "./devices";

// SHIELD: trusted device keys — the registry an app's server writes with its
// Shield360 API key (POST/GET/DELETE /api/devices) and the console reads
// (Security → WAF → Edge instances → Trusted devices). Every read and write is
// scoped to one environment's database config; nothing here takes the
// environment from a request body.

export const DEVICE_LIMITS = {
	label: 80,
	app: 200,
	routes: 100,
	route: 100,
	paths: 100,
	path: 512,
	maxDays: 3650,
	defaultDays: 365,
	perUser: 50,
	perEnvironment: 100_000,
	consoleRows: 500,
	query: 128,
} as const;

/** Trust an app's server may claim. "attested" needs platform attestation, which Shield360 does not check yet. */
export const REGISTRABLE_TRUST = ["software", "hardware"] as const;
export type RegistrableTrust = (typeof REGISTRABLE_TRUST)[number];

export const DEVICE_KID = /^[A-Za-z0-9_-]{8,64}$/;
export const isDeviceKid = (v: unknown): v is string => typeof v === "string" && DEVICE_KID.test(v);

export type DeviceScope = { app: string; routes: string[]; paths: string[] };
export type DeviceRegistration = DeviceScope & { publicKey: string; userRef: string; label: string; trust: RegistrableTrust; expiresAt: Date };
export type RegistrationError = "public_key" | "private_key" | "user_ref" | "label" | "trust" | "scope" | "expiry" | "shape";

const CONTROL = /[\u0000-\u001f\u007f]/;
const PRINTABLE = /^[^\u0000-\u001f\u007f]*$/;

/** A label: up to 80 printable characters, trimmed; "" when absent. Null when it is not one. */
export function parseLabel(v: unknown): string | null {
	if (v === undefined || v === null) return "";
	if (typeof v !== "string") return null;
	const label = v.trim();
	if (label.length > DEVICE_LIMITS.label || CONTROL.test(label)) return null;
	return label;
}

/** Scope: the app, route names and path prefixes a key may sign for; all empty means any. */
export function parseScope(v: unknown): DeviceScope | null {
	if (v === undefined || v === null) return { app: "", routes: [], paths: [] };
	if (typeof v !== "object" || Array.isArray(v)) return null;
	const s = v as Record<string, unknown>;
	const app = s.app === undefined ? "" : s.app;
	if (typeof app !== "string" || app.length > DEVICE_LIMITS.app || !PRINTABLE.test(app)) return null;
	const list = (raw: unknown, max: number, each: number, ok: (x: string) => boolean): string[] | null => {
		if (raw === undefined) return [];
		if (!Array.isArray(raw) || raw.length > max) return null;
		const out: string[] = [];
		for (const x of raw) {
			if (typeof x !== "string" || !x || x.length > each || !ok(x)) return null;
			if (!out.includes(x)) out.push(x);
		}
		return out;
	};
	const routes = list(s.routes, DEVICE_LIMITS.routes, DEVICE_LIMITS.route, (x) => PRINTABLE.test(x));
	const paths = list(s.paths, DEVICE_LIMITS.paths, DEVICE_LIMITS.path, (x) => x.startsWith("/") && !/\s/.test(x));
	if (!routes || !paths) return null;
	return { app: app.trim(), routes, paths };
}

/** Days until expiry: a whole number from 1 to 3650; 365 when absent. */
export function parseExpiry(v: unknown, now: Date): Date | null {
	const days = v === undefined || v === null ? DEVICE_LIMITS.defaultDays : v;
	if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > DEVICE_LIMITS.maxDays) return null;
	return new Date(now.getTime() + days * 86_400_000);
}

/** The body of POST /api/devices, checked. */
export function parseDeviceRegistration(body: unknown, now = new Date()): DeviceRegistration | { error: RegistrationError } {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "shape" };
	const b = body as Record<string, unknown>;
	if (isPrivateJwk(b.publicKey)) return { error: "private_key" };
	const publicKey = normalizeDevicePublicKey(b.publicKey);
	if (!publicKey) return { error: "public_key" };
	if (!isPseudonymousUserRef(b.userRef)) return { error: "user_ref" };
	const label = parseLabel(b.label);
	if (label === null) return { error: "label" };
	const trust = b.trust === undefined || b.trust === null ? "software" : b.trust;
	if (!(REGISTRABLE_TRUST as readonly unknown[]).includes(trust)) return { error: "trust" };
	const scope = parseScope(b.scope);
	if (!scope) return { error: "scope" };
	const expiresAt = parseExpiry(b.expiresInDays, now);
	if (!expiresAt) return { error: "expiry" };
	return { publicKey, userRef: b.userRef as string, label, trust: trust as RegistrableTrust, expiresAt, ...scope };
}

const live = (now: Date) => ({ revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] });

export type RegisterResult = { ok: true; kid: string; created: boolean } | { ok: false; error: "revoked" | "too_many" };

/**
 * Registers a device's public key in one environment. The same key again
 * (the device signing in once more) keeps its kid and takes the new user,
 * label, scope and expiry; a revoked key stays revoked.
 */
export async function registerDevice(databaseConfigId: string, input: DeviceRegistration, now = new Date()): Promise<RegisterResult> {
	const data = { userRef: input.userRef, label: input.label, trust: input.trust, app: input.app, routes: input.routes, paths: input.paths, expiresAt: input.expiresAt };
	const existing = await prisma.edgeDevice.findUnique({ where: { databaseConfigId_publicKey: { databaseConfigId, publicKey: input.publicKey } }, select: { id: true, revokedAt: true } });
	if (existing) {
		if (existing.revokedAt) return { ok: false, error: "revoked" };
		await prisma.edgeDevice.update({ where: { id: existing.id }, data });
		return { ok: true, kid: existing.id, created: false };
	}
	const [forUser, inEnvironment] = await Promise.all([
		prisma.edgeDevice.count({ where: { databaseConfigId, userRef: input.userRef, ...live(now) } }),
		prisma.edgeDevice.count({ where: { databaseConfigId, ...live(now) } }),
	]);
	if (forUser >= DEVICE_LIMITS.perUser || inEnvironment >= DEVICE_LIMITS.perEnvironment) return { ok: false, error: "too_many" };
	try {
		const row = await prisma.edgeDevice.create({ data: { databaseConfigId, publicKey: input.publicKey, ...data }, select: { id: true } });
		return { ok: true, kid: row.id, created: true };
	} catch (err) {
		// Two sign-ins of one device at once: the other one created it.
		if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
			const again = await prisma.edgeDevice.findUnique({ where: { databaseConfigId_publicKey: { databaseConfigId, publicKey: input.publicKey } }, select: { id: true, revokedAt: true } });
			if (again && !again.revokedAt) return { ok: true, kid: again.id, created: false };
			if (again) return { ok: false, error: "revoked" };
		}
		throw err;
	}
}

/** Revokes one device of the environment. False when the environment has no such device. */
export async function revokeDevice(databaseConfigId: string, kid: string, now = new Date()): Promise<boolean> {
	const { count } = await prisma.edgeDevice.updateMany({ where: { id: kid, databaseConfigId, revokedAt: null }, data: { revokedAt: now } });
	if (count > 0) return true;
	// Already revoked counts as done; another environment's device is not found.
	return (await prisma.edgeDevice.count({ where: { id: kid, databaseConfigId } })) > 0;
}

/** Revokes every device of one user in the environment; the number revoked. */
export async function revokeUserDevices(databaseConfigId: string, userRef: string, now = new Date()): Promise<number> {
	const { count } = await prisma.edgeDevice.updateMany({ where: { databaseConfigId, userRef, revokedAt: null }, data: { revokedAt: now } });
	return count;
}

export type AppDeviceRow = { kid: string; label: string; trust: string; scope: DeviceScope; createdAt: string; lastSeenAt: string | null; expiresAt: string | null };

const APP_SELECT = { id: true, label: true, trust: true, app: true, routes: true, paths: true, createdAt: true, lastSeenAt: true, expiresAt: true } as const;

/** A user's live devices, for the app's own settings screen. No public keys. */
export async function listUserDevices(databaseConfigId: string, userRef: string, now = new Date()): Promise<AppDeviceRow[]> {
	const rows = await prisma.edgeDevice.findMany({ where: { databaseConfigId, userRef, ...live(now) }, select: APP_SELECT, orderBy: { createdAt: "desc" }, take: DEVICE_LIMITS.perUser });
	return rows.map((r) => ({
		kid: r.id,
		label: r.label,
		trust: r.trust,
		scope: { app: r.app, routes: r.routes, paths: r.paths },
		createdAt: r.createdAt.toISOString(),
		lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
		expiresAt: r.expiresAt?.toISOString() ?? null,
	}));
}

export type DeviceStatus = "active" | "revoked" | "expired";
export type ConsoleDeviceRow = AppDeviceRow & { userRef: string; status: DeviceStatus; revokedAt: string | null };

/**
 * The environment's devices for the console, newest first: live ones, and
 * revoked or expired ones when `all` is set. `q` matches the user id, label
 * or kid (case-insensitive substring).
 */
export async function listConsoleDevices(databaseConfigId: string, opts: { q?: string; userRef?: string; all?: boolean } = {}, now = new Date()): Promise<{ devices: ConsoleDeviceRow[]; truncated: boolean }> {
	const where: Prisma.EdgeDeviceWhereInput = { databaseConfigId, ...(opts.all ? {} : live(now)) };
	if (opts.userRef) where.userRef = opts.userRef;
	const q = opts.q?.trim();
	if (q) {
		const or: Prisma.EdgeDeviceWhereInput[] = [{ userRef: { contains: q, mode: "insensitive" } }, { label: { contains: q, mode: "insensitive" } }, { id: q }];
		where.AND = [{ OR: or }];
	}
	const rows = await prisma.edgeDevice.findMany({
		where,
		select: { ...APP_SELECT, userRef: true, revokedAt: true },
		orderBy: { createdAt: "desc" },
		take: DEVICE_LIMITS.consoleRows + 1,
	});
	const truncated = rows.length > DEVICE_LIMITS.consoleRows;
	return {
		truncated,
		devices: rows.slice(0, DEVICE_LIMITS.consoleRows).map((r) => ({
			kid: r.id,
			userRef: r.userRef,
			label: r.label,
			trust: r.trust,
			scope: { app: r.app, routes: r.routes, paths: r.paths },
			createdAt: r.createdAt.toISOString(),
			lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
			expiresAt: r.expiresAt?.toISOString() ?? null,
			revokedAt: r.revokedAt?.toISOString() ?? null,
			status: r.revokedAt ? "revoked" : r.expiresAt && r.expiresAt <= now ? "expired" : "active",
		})),
	};
}
