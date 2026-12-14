import { createHash } from "crypto";
import prisma from "@/lib/prisma";

// SHIELD: trusted device keys (cli/internal/edge/devices.go). An app
// registers its users' devices with Shield360; each holds a non-extractable
// P-256 private key and only the public key is kept here. Edge reads the
// environment's live devices (edgeDeviceList) through /api/edge/devices and
// trusts the requests they sign. A revoked or expired device leaves the list
// at once, so Edge refuses it within one sync. The list Edge reads carries
// no user id or label: Edge needs only the key, its scope and its limits.

export const EDGE_DEVICE_TRUST = ["software", "hardware", "attested"] as const;
export type EdgeDeviceTrust = (typeof EDGE_DEVICE_TRUST)[number];

/** What Edge reads for one device (cli/internal/edge/devices.go DeviceKey). */
export type EdgeDeviceForEdge = {
	id: string;
	publicKey: string;
	app: string;
	routes: string[];
	paths: string[];
	trust: EdgeDeviceTrust;
	requestsPerMinute: number;
	expiresAt: string | null;
	revoked: false;
};

const DEVICE_ID = /^[A-Za-z0-9_-]{8,64}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
// The pseudonymous user id an app may store: no "@", so never an email address.
const USER_REF = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_DEVICES = 100_000;

/** A device public key as Edge reads it: base64url of the 65-byte uncompressed P-256 point. */
export function isDevicePublicKey(v: unknown): v is string {
	if (typeof v !== "string" || v.length !== 87 || !B64URL.test(v)) return false;
	return Buffer.from(v, "base64url")[0] === 4;
}

/** A pseudonymous user id: 1 to 128 of [A-Za-z0-9._:-]. Never an email address. */
export function isPseudonymousUserRef(v: unknown): v is string {
	return typeof v === "string" && USER_REF.test(v);
}

/** The environment's live devices, and a version that changes when they do. */
export async function edgeDeviceList(databaseConfigId: string, now = new Date()): Promise<{ version: string; devices: EdgeDeviceForEdge[] }> {
	const rows = await prisma.edgeDevice.findMany({
		where: { databaseConfigId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
		select: { id: true, publicKey: true, app: true, routes: true, paths: true, trust: true, requestsPerMinute: true, expiresAt: true },
		orderBy: { id: "asc" },
		take: MAX_DEVICES,
	});
	const devices: EdgeDeviceForEdge[] = rows
		.filter((r) => DEVICE_ID.test(r.id) && isDevicePublicKey(r.publicKey) && (EDGE_DEVICE_TRUST as readonly string[]).includes(r.trust))
		.map((r) => ({
			id: r.id,
			publicKey: r.publicKey,
			app: r.app,
			routes: r.routes,
			paths: r.paths,
			trust: r.trust as EdgeDeviceTrust,
			requestsPerMinute: r.requestsPerMinute ?? 0,
			expiresAt: r.expiresAt?.toISOString() ?? null,
			revoked: false,
		}));
	const version = createHash("sha256").update(JSON.stringify(devices)).digest("hex").slice(0, 16);
	return { version, devices };
}
