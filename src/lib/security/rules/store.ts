import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { diffValues } from "@/lib/platform/change-control/diff";
import { configHash } from "@/lib/platform/change-control/hash";
// SHIELD: fast delivery — a change is checked for again at once on this server.
import { invalidateDelivery } from "@/lib/platform/response-rules/delivery-cache";
import type { DiffEntry } from "@/lib/platform/change-control/types";
import { emptyRuleSet, hasEnabledThreshold, ruleContent, storedRuleSet, type SecurityRuleSet } from "./model";

// SHIELD: security rules engine — storage. Every save is a new version of the
// environment's rule set (security_rule_set_versions); the highest is in
// force. Every read and write names the environment (databaseConfigId) the
// route resolved for the caller: another environment's version is not found.

export type StoredRuleSet = {
	set: SecurityRuleSet;
	version: number;
	hash: string;
	appRoutes: Record<string, string[]>;
	updatedAt: string | null;
	changedByUserId: string | null;
};

/** The hash of what a rule set enforces: its rules (without change stamps) and groups. */
export const ruleSetHash = (set: SecurityRuleSet) => configHash({ rules: set.rules.map(ruleContent), groups: set.groups });
export const EMPTY_HASH = ruleSetHash(emptyRuleSet());

export function storedAppRoutes(raw: unknown): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
	for (const [app, routes] of Object.entries(raw as Record<string, unknown>).slice(0, 1000)) {
		if (!Array.isArray(routes)) continue;
		const list = routes.filter((r): r is string => typeof r === "string" && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(r)).slice(0, 64);
		if (list.length) out[app] = list;
	}
	return out;
}

type Row = {
	id: string;
	version: number;
	rules: unknown;
	appRoutes: unknown;
	hash: string;
	change: string;
	source: string;
	comment: string;
	changedByUserId: string | null;
	approvedByUserId: string | null;
	rolledBackFromVersion: number | null;
	createdAt: Date;
};

const toStored = (row: Row | null): StoredRuleSet =>
	row
		? { set: storedRuleSet(row.rules), version: row.version, hash: row.hash, appRoutes: storedAppRoutes(row.appRoutes), updatedAt: row.createdAt.toISOString(), changedByUserId: row.changedByUserId }
		: { set: emptyRuleSet(), version: 0, hash: EMPTY_HASH, appRoutes: {}, updatedAt: null, changedByUserId: null };

/** The rule set in force in this environment (an empty one before the first save). */
export async function getRuleSet(databaseConfigId: string): Promise<StoredRuleSet> {
	const row = (await prisma.securityRuleSetVersion.findFirst({ where: { databaseConfigId }, orderBy: { version: "desc" } })) as Row | null;
	return toStored(row);
}

export type SaveMeta = {
	/** null: no person (the import run when a layer's policy is served). */
	userId: string | null;
	change: "created" | "updated" | "rolled_back" | "imported";
	/** import: the old custom rules moved into the rule set (import.ts), not a person's edit. */
	source: "direct" | "approval" | "import";
	comment: string;
	approvedByUserId?: string | null;
	rolledBackFromVersion?: number | null;
	/** Applied only while the rule set in force still has this hash (change control). */
	baseHash?: string;
};

export class StaleRuleSetError extends Error {
	constructor() {
		super("stale");
	}
}

type Tx = Prisma.TransactionClient;

/** Writes the next version inside `tx`; StaleRuleSetError when the base moved on or another save won. */
export async function writeVersion(tx: Tx, databaseConfigId: string, set: SecurityRuleSet, appRoutes: Record<string, string[]>, meta: SaveMeta): Promise<StoredRuleSet> {
	const current = (await tx.securityRuleSetVersion.findFirst({ where: { databaseConfigId }, orderBy: { version: "desc" }, select: { version: true, hash: true } })) ?? { version: 0, hash: EMPTY_HASH };
	if (meta.baseHash !== undefined && meta.baseHash !== current.hash) throw new StaleRuleSetError();
	const row = (await tx.securityRuleSetVersion.create({
		data: {
			databaseConfigId,
			version: current.version + 1,
			rules: set as unknown as Prisma.InputJsonValue,
			appRoutes: appRoutes as unknown as Prisma.InputJsonValue,
			hash: ruleSetHash(set),
			// SHIELD: one rules engine — the threshold evaluator finds the environments to read by this.
			hasThreshold: hasEnabledThreshold(set),
			change: current.version === 0 && meta.change !== "imported" ? "created" : meta.change,
			source: meta.source,
			comment: meta.comment.slice(0, 1000),
			changedByUserId: meta.userId,
			approvedByUserId: meta.approvedByUserId ?? null,
			rolledBackFromVersion: meta.rolledBackFromVersion ?? null,
		},
	})) as Row;
	return toStored(row);
}

/**
 * Saves a new version. Two saves at once: the second fails on the unique
 * version and is reported stale. `also` runs in the same transaction (the
 * setting changes a save was confirmed with, overrides.ts).
 */
export async function saveRuleSet(databaseConfigId: string, set: SecurityRuleSet, appRoutes: Record<string, string[]>, meta: SaveMeta, also?: (tx: Tx) => Promise<void>): Promise<StoredRuleSet> {
	try {
		const saved = await prisma.$transaction(async (tx) => {
			const written = await writeVersion(tx, databaseConfigId, set, appRoutes, meta);
			if (also) await also(tx);
			return written;
		});
		invalidateDelivery(databaseConfigId);
		return saved;
	} catch (err) {
		if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new StaleRuleSetError();
		throw err;
	}
}

export type RuleSetVersionView = {
	version: number;
	change: string;
	source: string;
	comment: string;
	changedBy: string | null;
	approvedBy: string | null;
	rolledBackFromVersion: number | null;
	createdAt: string;
	rules: number;
	/** What changed from the version before it (secrets redacted). */
	diff: DiffEntry[];
	current: boolean;
};

export const VERSIONS_SHOWN = 50;

const comparable = (set: SecurityRuleSet) => ({ rules: Object.fromEntries(set.rules.map((r, i) => [r.id, { priority: i + 1, ...ruleContent(r) }])), groups: set.groups });

/** The diff people read: rules by id with their priority, so a reorder shows as a priority change. */
export const ruleSetDiff = (before: SecurityRuleSet | null, after: SecurityRuleSet) => diffValues(before ? comparable(before) : null, comparable(after));

/** The versions, newest first, each with what changed from the one before it. */
export async function listVersions(databaseConfigId: string): Promise<RuleSetVersionView[]> {
	const rows = (await prisma.securityRuleSetVersion.findMany({ where: { databaseConfigId }, orderBy: { version: "desc" }, take: VERSIONS_SHOWN + 1 })) as Row[];
	const ids = Array.from(new Set(rows.flatMap((r) => [r.changedByUserId, r.approvedByUserId]).filter((id): id is string => !!id)));
	const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } }) : [];
	const emails = new Map(users.map((u) => [u.id, u.email]));
	return rows.slice(0, VERSIONS_SHOWN).map((row, i) => {
		const previous = rows[i + 1];
		const set = storedRuleSet(row.rules);
		return {
			version: row.version,
			change: row.change,
			source: row.source,
			comment: row.comment,
			changedBy: (row.changedByUserId && emails.get(row.changedByUserId)) || null,
			approvedBy: (row.approvedByUserId && emails.get(row.approvedByUserId)) || null,
			rolledBackFromVersion: row.rolledBackFromVersion,
			createdAt: row.createdAt.toISOString(),
			rules: set.rules.length,
			diff: ruleSetDiff(previous ? storedRuleSet(previous.rules) : null, set),
			current: i === 0,
		};
	});
}

/** One version of this environment, or null. */
export async function getVersion(databaseConfigId: string, version: number): Promise<StoredRuleSet | null> {
	if (!Number.isInteger(version) || version < 1) return null;
	const row = (await prisma.securityRuleSetVersion.findUnique({ where: { databaseConfigId_version: { databaseConfigId, version } } })) as Row | null;
	return row ? toStored(row) : null;
}

/** People's emails for the "last changed by" column. */
export async function emailsOf(userIds: (string | null)[]): Promise<Record<string, string>> {
	const ids = Array.from(new Set(userIds.filter((id): id is string => !!id))).slice(0, 200);
	if (!ids.length) return {};
	const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } });
	return Object.fromEntries(users.map((u) => [u.id, u.email]));
}
