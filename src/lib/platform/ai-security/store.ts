import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { defaultAiSecurityPolicy, storedAiSecurityPolicy, type AiSecurityPolicy } from "@/lib/platform/ai-security/policy";

// SHIELD: AI app security — per-app policies and the MCP tools apps reported.
// Every read and write names the environment (database config) the caller was
// placed in; nothing here takes one from a request body.

export type AppPolicyRecord = { app: string; policy: AiSecurityPolicy; version: number; updatedAt: Date | null; updatedByUserId: string | null };

export async function getAppPolicy(databaseConfigId: string, app: string): Promise<AppPolicyRecord> {
	const row = await prisma.aiSecurityAppPolicy.findUnique({ where: { databaseConfigId_app: { databaseConfigId, app } } });
	if (!row) return { app, policy: defaultAiSecurityPolicy(), version: 0, updatedAt: null, updatedByUserId: null };
	return { app, policy: storedAiSecurityPolicy(row.policy), version: row.version, updatedAt: row.updatedAt, updatedByUserId: row.updatedByUserId };
}

export async function saveAppPolicy(databaseConfigId: string, app: string, policy: AiSecurityPolicy, userId: string | null): Promise<AppPolicyRecord> {
	const data = policy as unknown as Prisma.InputJsonValue;
	const row = await prisma.aiSecurityAppPolicy.upsert({
		where: { databaseConfigId_app: { databaseConfigId, app } },
		create: { databaseConfigId, app, policy: data, version: 1, updatedByUserId: userId },
		update: { policy: data, version: { increment: 1 }, updatedByUserId: userId },
	});
	return { app, policy: storedAiSecurityPolicy(row.policy), version: row.version, updatedAt: row.updatedAt, updatedByUserId: row.updatedByUserId };
}

/** Bumps the policy version so SDKs re-apply it (pins changed). Creates the row when there is none. */
export async function touchAppPolicy(databaseConfigId: string, app: string, userId: string | null): Promise<void> {
	await prisma.aiSecurityAppPolicy.upsert({
		where: { databaseConfigId_app: { databaseConfigId, app } },
		create: { databaseConfigId, app, policy: defaultAiSecurityPolicy() as unknown as Prisma.InputJsonValue, version: 1, updatedByUserId: userId },
		update: { version: { increment: 1 } },
	});
}

export async function listAppPolicies(databaseConfigId: string) {
	return prisma.aiSecurityAppPolicy.findMany({ where: { databaseConfigId }, select: { app: true, version: true, updatedAt: true }, orderBy: { app: "asc" }, take: 500 });
}

// ---------------------------------------------------------------- MCP tools

export const PIN_STATUSES = ["pending", "approved", "rejected"] as const;
export type PinStatus = (typeof PIN_STATUSES)[number];

export type ObservedTool = {
	name: string;
	descriptionHash: string;
	schemaHash: string;
	description: string;
	poisoningScore: number;
	poisoningRules: string[];
};

export type ObservedServer = { name: string; version: string | null; publisher: string | null };

/**
 * Records the tools an SDK saw: a new (server, tool, description, schema)
 * is pending; one already known only has its last-seen time moved. Never
 * changes a decision.
 */
export async function recordObservedTools(databaseConfigId: string, app: string, server: ObservedServer, tools: ObservedTool[]): Promise<{ added: number }> {
	let added = 0;
	const now = new Date();
	for (const t of tools) {
		const where = {
			databaseConfigId,
			app,
			server: server.name,
			tool: t.name,
			descriptionHash: t.descriptionHash,
			schemaHash: t.schemaHash,
		};
		const existing = await prisma.aiSecurityToolPin.findFirst({ where, select: { id: true } });
		if (existing) {
			await prisma.aiSecurityToolPin.update({ where: { id: existing.id }, data: { lastSeenAt: now } });
			continue;
		}
		await prisma.aiSecurityToolPin
			.create({
				data: {
					...where,
					serverVersion: server.version,
					publisher: server.publisher,
					description: t.description,
					poisoningScore: t.poisoningScore,
					poisoningRules: t.poisoningRules,
					status: "pending",
				},
			})
			.then(() => {
				added++;
			})
			.catch(() => undefined); // a concurrent report created it
	}
	return { added };
}

export async function listToolPins(databaseConfigId: string, app: string) {
	return prisma.aiSecurityToolPin.findMany({
		where: { databaseConfigId, app },
		orderBy: [{ status: "asc" }, { server: "asc" }, { tool: "asc" }, { lastSeenAt: "desc" }],
		take: 1000,
	});
}

/** Approves or rejects one reported tool. Approving a tool's new version keeps the older approvals as they are; the SDK pins by hash. */
export async function decideToolPin(databaseConfigId: string, app: string, id: string, status: "approved" | "rejected", userId: string | null) {
	const pin = await prisma.aiSecurityToolPin.findFirst({ where: { id, databaseConfigId, app } });
	if (!pin) return null;
	const updated = await prisma.aiSecurityToolPin.update({ where: { id: pin.id }, data: { status, decidedByUserId: userId, decidedAt: new Date() } });
	await touchAppPolicy(databaseConfigId, app, userId);
	return updated;
}

/** The approved servers and tool pins, as the SDK policy carries them. */
export async function approvedPins(databaseConfigId: string, app: string) {
	const rows = await prisma.aiSecurityToolPin.findMany({
		where: { databaseConfigId, app, status: "approved" },
		select: { server: true, serverVersion: true, publisher: true, tool: true, descriptionHash: true, schemaHash: true },
		take: 2000,
	});
	const servers = new Map<string, { name: string; publisher?: string }>();
	for (const r of rows) {
		if (!servers.has(r.server)) servers.set(r.server, { name: r.server, ...(r.publisher ? { publisher: r.publisher } : {}) });
	}
	return {
		servers: Array.from(servers.values()),
		tools: rows.map((r) => ({ server: r.server, name: r.tool, descriptionHash: r.descriptionHash, schemaHash: r.schemaHash })),
	};
}
