import { randomBytes } from "crypto";
import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { decryptValue, encryptValue, isEncrypted } from "@/utils/crypto";
import {
	isAws,
	isIssueCode,
	isProvider,
	MAX_FIREWALLS,
	UNVERIFIED_PROVIDERS,
	type EnvironmentRef,
	type ExternalFirewallProvider,
	type ExternalFirewallView,
	type FirewallConfig,
	type FirewallInput,
	type FirewallStatus,
} from "./model";

// SHIELD: external firewalls — storage. Every read and write names the
// organization the route resolved for the caller, so another organization's
// firewall id is simply not found. Secrets are encrypted with the server's
// vault key (enc:v1), decrypted only to build a connector for one operation,
// and never returned by any route.

export type FirewallRow = {
	id: string;
	organisationId: string;
	name: string;
	provider: string;
	config: unknown;
	secretEncrypted: string | null;
	externalId: string | null;
	enabled: boolean;
	status: string;
	lastError: string | null;
	lastErrorDetail: string | null;
	lastCheckedAt: Date | null;
	lastSyncedAt: Date | null;
	lockedUntil: Date | null;
	createdAt: Date;
	updatedAt: Date;
};

export class TooManyFirewallsError extends Error {}

/** The external id AWS's trust policy requires: unguessable, tied to the organization. Not a secret. */
export function newExternalId(organisationId: string): string {
	return `shield360-${organisationId.slice(0, 24)}-${randomBytes(12).toString("hex")}`;
}

export const providerOf = (row: Pick<FirewallRow, "provider">): ExternalFirewallProvider => (isProvider(row.provider) ? row.provider : "cloudflare");
export const configOf = (row: Pick<FirewallRow, "config">): FirewallConfig =>
	row.config && typeof row.config === "object" && !Array.isArray(row.config) ? (row.config as FirewallConfig) : {};

/** The decrypted secret, or null when there is none or it cannot be decrypted (never the ciphertext). */
export function secretOf(row: Pick<FirewallRow, "secretEncrypted">): string | null {
	if (!row.secretEncrypted) return null;
	const plain = decryptValue(row.secretEncrypted, { logErrors: false });
	return isEncrypted(plain) ? null : plain;
}

export async function listFirewalls(organisationId: string): Promise<FirewallRow[]> {
	return (await prisma.externalFirewall.findMany({ where: { organisationId }, orderBy: { createdAt: "asc" }, take: MAX_FIREWALLS })) as FirewallRow[];
}

export async function getFirewall(organisationId: string, id: string): Promise<FirewallRow | null> {
	return (await prisma.externalFirewall.findFirst({ where: { id, organisationId } })) as FirewallRow | null;
}

/** Every environment of the organization: the choices an attachment or a block can name. */
export async function organisationEnvironments(organisationId: string): Promise<EnvironmentRef[]> {
	const projects = await prisma.project.findMany({ where: { organisationId }, select: { id: true, name: true }, orderBy: { createdAt: "asc" }, take: 500 });
	if (!projects.length) return [];
	const names = new Map(projects.map((p) => [p.id, p.name]));
	const configs = await prisma.databaseConfig.findMany({ where: { projectId: { in: projects.map((p) => p.id) } }, select: { id: true, name: true, projectId: true }, take: 2000 });
	return configs
		.filter((c) => c.projectId && names.has(c.projectId))
		.map((c) => ({ id: c.id, name: c.name, projectId: c.projectId as string, projectName: names.get(c.projectId as string) as string }))
		.sort((a, b) => a.projectName.localeCompare(b.projectName) || a.name.localeCompare(b.name));
}

/** Ids that are not environments of the organization; empty when all are. */
export async function foreignEnvironments(organisationId: string, ids: string[]): Promise<string[]> {
	if (!ids.length) return [];
	const own = new Set((await organisationEnvironments(organisationId)).map((e) => e.id));
	return ids.filter((id) => !own.has(id));
}

export async function environmentIdsOf(firewallIds: string[]): Promise<Map<string, string[]>> {
	const out = new Map<string, string[]>();
	if (!firewallIds.length) return out;
	const rows = await prisma.externalFirewallEnvironment.findMany({ where: { firewallId: { in: firewallIds } }, select: { firewallId: true, databaseConfigId: true } });
	for (const r of rows) out.set(r.firewallId, [...(out.get(r.firewallId) ?? []), r.databaseConfigId]);
	return out;
}

async function setEnvironments(tx: Prisma.TransactionClient, firewallId: string, ids: string[]) {
	await tx.externalFirewallEnvironment.deleteMany({ where: { firewallId } });
	if (ids.length) await tx.externalFirewallEnvironment.createMany({ data: ids.map((databaseConfigId) => ({ firewallId, databaseConfigId })), skipDuplicates: true });
}

export async function createFirewall(organisationId: string, input: FirewallInput, userId: string): Promise<FirewallRow> {
	const count = await prisma.externalFirewall.count({ where: { organisationId } });
	if (count >= MAX_FIREWALLS) throw new TooManyFirewallsError();
	return prisma.$transaction(async (tx) => {
		const row = (await tx.externalFirewall.create({
			data: {
				organisationId,
				name: input.name,
				provider: input.provider,
				config: input.config as Prisma.InputJsonValue,
				secretEncrypted: input.secret ? encryptValue(input.secret) : null,
				externalId: isAws(input.provider) ? newExternalId(organisationId) : null,
				enabled: input.enabled,
				createdByUserId: userId,
				updatedByUserId: userId,
			},
		})) as FirewallRow;
		await setEnvironments(tx, row.id, input.environmentIds);
		return row;
	});
}

export async function updateFirewall(organisationId: string, id: string, input: FirewallInput, userId: string): Promise<FirewallRow | null> {
	return prisma.$transaction(async (tx) => {
		const data: Record<string, unknown> = {
			name: input.name,
			config: input.config as Prisma.InputJsonValue,
			enabled: input.enabled,
			updatedByUserId: userId,
			// New settings have not been tried yet.
			status: "unchecked",
			lastError: null,
			lastErrorDetail: null,
		};
		if (typeof input.secret === "string") data.secretEncrypted = encryptValue(input.secret);
		const res = await tx.externalFirewall.updateMany({ where: { id, organisationId }, data });
		if (!res.count) return null;
		await setEnvironments(tx, id, input.environmentIds);
		return (await tx.externalFirewall.findFirst({ where: { id, organisationId } })) as FirewallRow | null;
	});
}

export async function deleteFirewall(organisationId: string, id: string): Promise<boolean> {
	return (await prisma.externalFirewall.deleteMany({ where: { id, organisationId } })).count > 0;
}

export async function recordCheck(id: string, outcome: { ok: true } | { ok: false; code: string; detail: string | null }, now = new Date(), synced = false) {
	await prisma.externalFirewall.updateMany({
		where: { id },
		data: {
			status: outcome.ok ? "ok" : "error",
			lastError: outcome.ok ? null : outcome.code,
			lastErrorDetail: outcome.ok ? null : outcome.detail,
			lastCheckedAt: now,
			...(synced ? { lastSyncedAt: now } : {}),
		},
	});
}

export type EntryCounts = { applied: number; pending: number; failed: number };

export async function entryCounts(firewallIds: string[]): Promise<Map<string, EntryCounts>> {
	const out = new Map<string, EntryCounts>();
	if (!firewallIds.length) return out;
	const rows = await prisma.externalFirewallEntry.findMany({
		where: { firewallId: { in: firewallIds }, status: { in: ["applied", "pending", "failed", "removing"] } },
		select: { firewallId: true, status: true },
		take: 20_000,
	});
	for (const r of rows) {
		const c = out.get(r.firewallId) ?? { applied: 0, pending: 0, failed: 0 };
		if (r.status === "applied") c.applied++;
		else if (r.status === "failed" || r.status === "removing") c.failed++;
		else c.pending++;
		out.set(r.firewallId, c);
	}
	return out;
}

export function toView(row: FirewallRow, environments: EnvironmentRef[], counts: EntryCounts | undefined): ExternalFirewallView {
	const provider = providerOf(row);
	return {
		id: row.id,
		name: row.name,
		provider,
		config: configOf(row),
		hasSecret: !!row.secretEncrypted,
		externalId: row.externalId,
		environments,
		enabled: row.enabled,
		status: (["ok", "error", "unchecked"].includes(row.status) ? row.status : "unchecked") as FirewallStatus,
		lastError: isIssueCode(row.lastError) ? row.lastError : null,
		lastErrorDetail: row.lastErrorDetail,
		lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
		lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
		managed: counts ?? { applied: 0, pending: 0, failed: 0 },
		unverified: UNVERIFIED_PROVIDERS.includes(provider),
	};
}

/** Views of the organization's firewalls with their environments and entry counts. */
export async function firewallViews(organisationId: string, rows?: FirewallRow[]): Promise<ExternalFirewallView[]> {
	const list = rows ?? (await listFirewalls(organisationId));
	const ids = list.map((r) => r.id);
	const [envIds, counts, envs] = await Promise.all([environmentIdsOf(ids), entryCounts(ids), organisationEnvironments(organisationId)]);
	const byId = new Map(envs.map((e) => [e.id, e]));
	return list.map((r) => toView(r, (envIds.get(r.id) ?? []).map((id) => byId.get(id)).filter((e): e is EnvironmentRef => !!e), counts.get(r.id)));
}
