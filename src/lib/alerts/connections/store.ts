import { createHash, randomInt } from "crypto";
import prisma from "@/lib/prisma";
import type { ConnectionView } from "@/lib/alerts/shared";
import { encryptConnectionSecret, type SlackInstall } from "./slack";

// Chat workspaces an organisation connected. Every read and write names the
// organisation, so another organisation's connection id is simply not found.
// The encrypted token leaves this module only for sending and uninstalling.

export type StoredConnection = { id: string; organisationId: string; provider: string; name: string; externalId: string; secret: string };

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The connection, if it is this organisation's. */
export async function findConnection(organisationId: string, id: string): Promise<StoredConnection | null> {
	if (!ID.test(id)) return null;
	return prisma.alertChatConnection.findFirst({
		where: { id, organisationId },
		select: { id: true, organisationId: true, provider: true, name: true, externalId: true, secret: true },
	});
}

/** Alert channels of the organisation that post through a connection. */
async function channelsUsing(organisationId: string, connectionId: string) {
	return prisma.alertChannel.findMany({
		where: { organisationId, config: { path: ["connectionId"], equals: connectionId } },
		select: { id: true },
	});
}

export async function listConnections(organisationId: string): Promise<ConnectionView[]> {
	const rows = await prisma.alertChatConnection.findMany({
		where: { organisationId },
		select: { id: true, provider: true, name: true, externalId: true, createdAt: true },
		orderBy: [{ createdAt: "asc" }],
	});
	return Promise.all(
		rows.map(async (row) => ({
			id: row.id,
			provider: (row.provider === "teams" ? "teams" : "slack") as ConnectionView["provider"],
			name: row.name,
			externalId: row.externalId,
			createdAt: row.createdAt.toISOString(),
			channels: (await channelsUsing(organisationId, row.id)).length,
		}))
	);
}

/**
 * Keeps an install. Installing into a workspace already connected replaces
 * its token, so channels using it keep working with the new one.
 */
export async function saveSlackConnection(organisationId: string, userId: string, install: SlackInstall): Promise<string> {
	const data = {
		name: install.teamName,
		botUserId: install.botUserId,
		secret: encryptConnectionSecret({ botToken: install.botToken }),
		installedByUserId: userId,
	};
	const row = await prisma.alertChatConnection.upsert({
		where: { organisationId_provider_externalId: { organisationId, provider: "slack", externalId: install.teamId } },
		create: { organisationId, provider: "slack", externalId: install.teamId, ...data },
		update: data,
		select: { id: true },
	});
	return row.id;
}

/**
 * Removes a connection. Channels posting through it are switched off rather
 * than left to fail on every alert; they keep their settings so reconnecting
 * and switching them back on is enough.
 */
export async function deleteConnection(organisationId: string, id: string): Promise<StoredConnection | null> {
	const connection = await findConnection(organisationId, id);
	if (!connection) return null;
	const using = await channelsUsing(organisationId, id);
	if (using.length) {
		await prisma.alertChannel.updateMany({ where: { organisationId, id: { in: using.map((c) => c.id) } }, data: { enabled: false } });
	}
	await prisma.alertChatConnection.deleteMany({ where: { id, organisationId } });
	return connection;
}

// ------------------------------------------------------------ Teams links

/** Letters and digits that cannot be mistaken for one another. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CONNECT_CODE_TTL_MS = 15 * 60 * 1000;

const hashCode = (code: string) => createHash("sha256").update(`shield360-connect:${code}`).digest("hex");

/** "abcd efgh", "ABCD-EFGH" and "abcdefgh" are the same code. */
export function normaliseConnectCode(raw: string): string | null {
	const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
	return cleaned.length === 8 && Array.from(cleaned).every((c) => CODE_ALPHABET.includes(c)) ? cleaned : null;
}

/** A new single-use code for linking a Teams team to the organisation. Only its hash is kept. */
export async function createConnectCode(organisationId: string, userId: string, now = new Date()): Promise<{ code: string; expiresAt: Date }> {
	const code = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
	const expiresAt = new Date(now.getTime() + CONNECT_CODE_TTL_MS);
	// Expired codes are cleared on the way.
	await prisma.alertConnectCode.deleteMany({ where: { expiresAt: { lt: now } } });
	await prisma.alertConnectCode.create({ data: { organisationId, provider: "teams", codeHash: hashCode(code), createdByUserId: userId, expiresAt } });
	return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt };
}

/** Uses up a code. Returns the organisation it links to, or null for an unknown, used or expired code. */
export async function redeemConnectCode(raw: string, now = new Date()): Promise<{ organisationId: string; userId: string | null } | null> {
	const code = normaliseConnectCode(raw);
	if (!code) return null;
	const row = await prisma.alertConnectCode.findFirst({ where: { codeHash: hashCode(code), provider: "teams" } });
	if (!row) return null;
	// Single use: whoever deletes it first gets it.
	const { count } = await prisma.alertConnectCode.deleteMany({ where: { id: row.id } });
	if (!count || row.expiresAt.getTime() < now.getTime()) return null;
	return { organisationId: row.organisationId, userId: row.createdByUserId ?? null };
}

export type TeamsLink = { teamId: string; teamName: string; serviceUrl: string; tenantId: string };

/** Links a team to the organisation. Linking it again refreshes where it is reached. */
export async function saveTeamsConnection(organisationId: string, userId: string | null, link: TeamsLink): Promise<string> {
	const data = {
		name: link.teamName,
		secret: encryptConnectionSecret({ serviceUrl: link.serviceUrl, tenantId: link.tenantId }),
		installedByUserId: userId,
	};
	const row = await prisma.alertChatConnection.upsert({
		where: { organisationId_provider_externalId: { organisationId, provider: "teams", externalId: link.teamId } },
		create: { organisationId, provider: "teams", externalId: link.teamId, ...data },
		update: data,
		select: { id: true },
	});
	return row.id;
}

/**
 * The bot was removed from a team: every organisation's link to that team
 * goes, and channels that posted through it are switched off. Called only
 * for an activity verified as Microsoft's.
 */
export async function removeTeamsTeam(teamId: string): Promise<number> {
	const links = await prisma.alertChatConnection.findMany({ where: { provider: "teams", externalId: teamId }, select: { id: true, organisationId: true } });
	for (const link of links) await deleteConnection(link.organisationId, link.id);
	return links.length;
}
