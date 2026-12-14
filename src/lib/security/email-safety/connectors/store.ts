import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import prisma from "@/lib/prisma";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { keySecret } from "../mailbox-key";
import {
	EMAIL_CONNECTOR_HEALTH,
	isConnectorMode,
	isConnectorProvider,
	type EmailConnectorHealth,
	type EmailConnectorHealthCode,
	type EmailConnectorMode,
	type EmailConnectorProvider,
	type EmailConnectorStatus,
	type EmailConnectorView,
} from "./types";

// SHIELD: email connectors — the connector rows. Credentials and the webhook
// secret are sealed with the deployment's encryption key (utils/crypto) and
// opened only to call the provider or to compare a notification's secret in
// constant time. Nothing here is logged.

export type MicrosoftCredentials = { kind: "shared" } | { kind: "own"; clientId: string; clientSecret: string };
export type GoogleCredentials = { adminEmail: string; serviceAccountKey?: string };
export type ConnectorCredentials = MicrosoftCredentials | GoogleCredentials;

export type ConnectorRow = {
	id: string;
	organisationId: string;
	databaseConfigId: string;
	provider: string;
	status: string;
	mode: string;
	tenantRef: string | null;
	writeAccess: boolean;
	sealedCredentials: string | null;
	sealedWebhookSecret: string | null;
	health: unknown;
	mailboxCount: number;
	lastSyncAt: Date | null;
	lastNotificationAt: Date | null;
	lastReconcileAt: Date | null;
	createdByUserId: string | null;
	createdAt: Date;
};

export const seal = (value: unknown) => encryptValue(JSON.stringify(value));

export function open<T>(sealed: string | null | undefined): T | null {
	if (!sealed) return null;
	try {
		return JSON.parse(decryptValue(sealed)) as T;
	} catch {
		return null;
	}
}

export const newWebhookSecret = () => randomBytes(32).toString("hex");

/** Constant-time comparison of a notification's secret with the connector's. */
export function secretMatches(given: unknown, sealed: string | null | undefined): boolean {
	if (typeof given !== "string" || !given || given.length > 256) return false;
	const expected = open<string>(sealed);
	if (!expected) return false;
	const a = Buffer.from(given);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}

/** The keyed hash an admin-consent state is kept as (the state itself goes only to Microsoft and back). */
export const stateHash = (state: string) => createHmac("sha256", keySecret()).update(`email-connector-consent\u0001${state}`).digest("hex");

/** Whether a returned consent state is the one in flight (constant time). */
export function stateMatches(state: string, storedHash: string | null): boolean {
	if (!storedHash) return false;
	const a = Buffer.from(stateHash(state));
	const b = Buffer.from(storedHash);
	return a.length === b.length && timingSafeEqual(a, b);
}

export function healthOf(row: Pick<ConnectorRow, "health">): EmailConnectorHealth[] {
	if (!Array.isArray(row.health)) return [];
	return (row.health as EmailConnectorHealth[]).filter((h) => h && (EMAIL_CONNECTOR_HEALTH as readonly string[]).includes(h.code)).slice(0, 10);
}

export function credentialsKind(row: Pick<ConnectorRow, "provider" | "sealedCredentials">): "shared" | "own" {
	const c = open<ConnectorCredentials>(row.sealedCredentials);
	if (row.provider === "microsoft") return (c as MicrosoftCredentials | null)?.kind === "own" ? "own" : "shared";
	return (c as GoogleCredentials | null)?.serviceAccountKey ? "own" : "shared";
}

export function toView(row: ConnectorRow): EmailConnectorView {
	return {
		id: row.id,
		provider: (isConnectorProvider(row.provider) ? row.provider : "microsoft") as EmailConnectorProvider,
		status: row.status as EmailConnectorStatus,
		mode: (isConnectorMode(row.mode) ? row.mode : "monitor") as EmailConnectorMode,
		tenant: row.tenantRef,
		writeAccess: row.writeAccess,
		credentials: credentialsKind(row),
		health: healthOf(row),
		mailboxes: row.mailboxCount,
		databaseConfigId: row.databaseConfigId,
		lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
		lastNotificationAt: row.lastNotificationAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
	};
}

/** The health list with these codes set (and the given ones cleared). Status follows: anything left means "needs attention". */
export function nextHealth(current: EmailConnectorHealth[], set: EmailConnectorHealthCode[], clear: EmailConnectorHealthCode[], now = new Date(), counts: Partial<Record<EmailConnectorHealthCode, number>> = {}): EmailConnectorHealth[] {
	const kept = current.filter((h) => !clear.includes(h.code) && !set.includes(h.code));
	return [...kept, ...set.map((code) => ({ code, at: now.toISOString(), ...(counts[code] ? { mailboxes: counts[code] } : {}) }))];
}

export async function updateHealth(row: ConnectorRow, set: EmailConnectorHealthCode[], clear: EmailConnectorHealthCode[], extra: Record<string, unknown> = {}, now = new Date(), counts: Partial<Record<EmailConnectorHealthCode, number>> = {}) {
	const health = nextHealth(healthOf(row), set, clear, now, counts);
	const status = row.status === "disconnected" ? "disconnected" : row.status === "pending" && !extra.status ? "pending" : health.length ? "needs_attention" : "connected";
	await prisma.emailConnector.update({ where: { id: row.id }, data: { health: health as unknown as object, status: (extra.status as string) ?? status, ...extra } });
	return health;
}

export const CONNECTOR_SELECT = {
	id: true,
	organisationId: true,
	databaseConfigId: true,
	provider: true,
	status: true,
	mode: true,
	tenantRef: true,
	writeAccess: true,
	sealedCredentials: true,
	sealedWebhookSecret: true,
	health: true,
	mailboxCount: true,
	lastSyncAt: true,
	lastNotificationAt: true,
	lastReconcileAt: true,
	createdByUserId: true,
	createdAt: true,
} as const;

export async function connectorsOf(organisationId: string): Promise<ConnectorRow[]> {
	return (await prisma.emailConnector.findMany({ where: { organisationId }, select: CONNECTOR_SELECT, orderBy: { createdAt: "asc" } })) as ConnectorRow[];
}

export async function connectorById(organisationId: string, id: string): Promise<ConnectorRow | null> {
	return (await prisma.emailConnector.findFirst({ where: { id, organisationId }, select: CONNECTOR_SELECT })) as ConnectorRow | null;
}

export async function connectorByIdAny(id: string): Promise<ConnectorRow | null> {
	return (await prisma.emailConnector.findUnique({ where: { id }, select: CONNECTOR_SELECT })) as ConnectorRow | null;
}
