import { randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { configHash } from "@/lib/platform/change-control/hash";
import { storedFields } from "./parse";
import { FlagError, isFlagId, type FlagScope } from "./scope";
import { FLAG_LIMITS, type FlagChange, type FlagFields, type FlagVersionView, type FlagView } from "./types";

// SHIELD: feature flags of an environment (database config), in PostgreSQL.
//
// Every change writes a version (the whole flag as saved, who, why, who
// approved it) beside it, and an audit record naming what changed — field
// names only, never values. Writes take a client (Prisma or a transaction's)
// so an approved change is applied inside the approval's transaction, and are
// conditional on the version read: of two saves at once, the second is
// refused (409) rather than lost. Freeze, comment and approval are checked in
// changes.ts, before these run.

export type Row = {
	id: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	key: string;
	name: string;
	description: string;
	type: string;
	variations: unknown;
	offVariation: string;
	on: boolean;
	rules: unknown;
	fallthrough: unknown;
	salt: string;
	archived: boolean;
	appName: string | null;
	version: number;
	createdAt: Date;
	updatedAt: Date;
};

/** Prisma, or a transaction's client. */
export type FlagDb = Pick<typeof prisma, "featureFlag" | "featureFlagVersion">;

export type FlagWriter = Pick<FlagScope, "organisationId" | "projectId" | "databaseConfigId" | "userId">;

/** A version's comment and approver, and what kind of change it was when the caller knows better. */
export type FlagChangeMeta = { comment?: string; approvedByUserId?: string | null; change?: FlagChange };

/** What a version keeps, in a fixed order. */
export function snapshotOf(fields: FlagFields) {
	return {
		key: fields.key,
		name: fields.name,
		description: fields.description,
		type: fields.type,
		variations: fields.variations,
		offVariation: fields.offVariation,
		on: fields.on,
		rules: fields.rules,
		fallthrough: fields.fallthrough,
		archived: fields.archived,
		appName: fields.appName,
	};
}

function rowSnapshot(row: Row) {
	return {
		key: row.key,
		name: row.name,
		description: row.description,
		type: row.type,
		variations: row.variations,
		offVariation: row.offVariation,
		on: row.on,
		rules: row.rules,
		fallthrough: row.fallthrough,
		archived: row.archived,
		appName: row.appName,
	};
}

/** Change control: the hash of a flag's live config and version — what a change is made against. */
export const flagHash = (row: Row) => configHash({ version: row.version, snapshot: rowSnapshot(row) });

/** Change control: the base hash of a flag that does not exist yet. */
export const NEW_FLAG_HASH = configHash({ version: 0, snapshot: null });

/** A new flag's salt: random, so two flags do not roll out to the same people. */
export const newSalt = () => randomBytes(12).toString("base64url");

export function toView(row: Row): FlagView {
	return {
		id: row.id,
		key: row.key,
		name: row.name,
		description: row.description,
		type: row.type as FlagView["type"],
		variations: row.variations as FlagView["variations"],
		offVariation: row.offVariation,
		on: row.on,
		rules: (row.rules ?? []) as FlagView["rules"],
		fallthrough: row.fallthrough as FlagView["fallthrough"],
		archived: row.archived,
		appName: row.appName,
		version: row.version,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** The fields of a row; a 409 when the stored flag no longer validates (it is never served then either). */
export function fieldsOf(row: Row): FlagFields {
	const fields = storedFields(row);
	if (!fields) throw new FlagError(getMessage().FLAG_STORED_INVALID, 409);
	return fields;
}

export async function listFlags(databaseConfigId: string): Promise<FlagView[]> {
	const rows = (await prisma.featureFlag.findMany({
		where: { databaseConfigId },
		orderBy: { key: "asc" },
		take: FLAG_LIMITS.flagsPerEnvironment,
	})) as Row[];
	return rows.map(toView);
}

export async function findRow(databaseConfigId: string, id: string, db: FlagDb = prisma): Promise<Row> {
	if (!isFlagId(id)) throw new FlagError(getMessage().FLAG_NOT_FOUND, 404);
	// Always by config as well as id: another environment's flag is not found, never read.
	const row = (await db.featureFlag.findFirst({ where: { id, databaseConfigId } })) as Row | null;
	if (!row) throw new FlagError(getMessage().FLAG_NOT_FOUND, 404);
	return row;
}

export async function getFlag(databaseConfigId: string, id: string): Promise<{ flag: FlagView; versions: FlagVersionView[] }> {
	const row = await findRow(databaseConfigId, id);
	const versions = await prisma.featureFlagVersion.findMany({
		where: { flagId: row.id },
		orderBy: { version: "desc" },
		take: FLAG_LIMITS.versionsShown,
	});
	const ids = Array.from(new Set(versions.flatMap((v) => [v.changedByUserId, v.approvedByUserId]).filter((x): x is string => !!x)));
	const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } }) : [];
	const emails = new Map(users.map((u) => [u.id, u.email]));
	return {
		flag: toView(row),
		versions: versions.map((v) => ({
			version: v.version,
			change: v.change,
			comment: v.comment,
			changedBy: (v.changedByUserId && emails.get(v.changedByUserId)) || null,
			approvedBy: (v.approvedByUserId && emails.get(v.approvedByUserId)) || null,
			createdAt: v.createdAt.toISOString(),
			snapshot: (v.snapshot ?? {}) as FlagVersionView["snapshot"],
		})),
	};
}

/** A stored version's flag, for a revert; null when it is gone. */
export async function versionSnapshot(flagId: string, version: number): Promise<unknown | null> {
	const stored = await prisma.featureFlagVersion.findFirst({ where: { flagId, version } });
	return stored ? stored.snapshot : null;
}

export async function audit(action: string, scope: Pick<FlagScope, "databaseConfigId" | "projectId">, id: string, metadata: Record<string, unknown>) {
	await recordAuditEvent({
		action,
		category: "change",
		targetType: "feature_flag",
		targetId: id,
		metadata: { tenantId: scope.databaseConfigId, projectId: scope.projectId, ...metadata },
	}).catch(() => undefined);
}

const versionMeta = (meta: FlagChangeMeta) => ({
	...(meta.comment ? { comment: meta.comment } : {}),
	...(meta.approvedByUserId ? { approvedByUserId: meta.approvedByUserId } : {}),
});

/** Which top-level fields differ, for the version's change and the audit record (names only). */
export function changedFields(before: FlagFields | null, after: FlagFields): string[] {
	const b = snapshotOf(after) as Record<string, unknown>;
	if (!before) return Object.keys(b);
	const a = snapshotOf(before) as Record<string, unknown>;
	return Object.keys(b).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

/** What kind of change `changed` is, when only the state moved. */
function changeKind(changed: string[], after: FlagFields, meta: FlagChangeMeta): FlagChange {
	if (meta.change) return meta.change;
	if (changed.length === 1 && changed[0] === "on") return after.on ? "enabled" : "disabled";
	if (changed.length === 1 && changed[0] === "archived") return after.archived ? "archived" : "restored";
	return "updated";
}

/** Makes a flag and its first version, through `db`. 409 when the key is taken in this environment. */
export async function writeFlagCreate(db: FlagDb, writer: FlagWriter, fields: FlagFields, salt: string, meta: FlagChangeMeta = {}): Promise<Row> {
	const m = getMessage();
	const count = await db.featureFlag.count({ where: { databaseConfigId: writer.databaseConfigId } });
	if (count >= FLAG_LIMITS.flagsPerEnvironment) throw new FlagError(m.FLAG_TOO_MANY, 400);
	const taken = await db.featureFlag.findFirst({ where: { databaseConfigId: writer.databaseConfigId, key: fields.key }, select: { id: true } });
	if (taken) throw new FlagError(m.FLAG_KEY_TAKEN, 409, { code: "key_taken", path: "key" });
	let row: Row;
	try {
		row = (await db.featureFlag.create({
			data: {
				organisationId: writer.organisationId,
				projectId: writer.projectId,
				databaseConfigId: writer.databaseConfigId,
				...snapshotOf(fields),
				variations: fields.variations as object,
				rules: fields.rules as object,
				fallthrough: fields.fallthrough as object,
				salt,
				version: 1,
				createdByUserId: writer.userId,
				updatedByUserId: writer.userId,
			},
		})) as Row;
	} catch (err) {
		// Made by someone else in between: the unique index answers.
		if ((err as { code?: string })?.code === "P2002") throw new FlagError(m.FLAG_KEY_TAKEN, 409, { code: "key_taken", path: "key" });
		throw err;
	}
	await db.featureFlagVersion.create({
		data: { flagId: row.id, version: 1, change: "created", snapshot: snapshotOf(fields) as object, changedByUserId: writer.userId, ...versionMeta(meta) },
	});
	return row;
}

export type FlagUpdateWritten = { version: number; change: FlagChange; changed: string[] };

/**
 * Writes `fields` over `row` and its next version, through `db`, only while
 * the row is still the version read (409 otherwise). Null when nothing changed.
 */
export async function writeFlagUpdate(db: FlagDb, writer: Pick<FlagWriter, "databaseConfigId" | "userId">, row: Row, fields: FlagFields, meta: FlagChangeMeta = {}): Promise<FlagUpdateWritten | null> {
	const changed = changedFields(storedFields(row), fields);
	if (!changed.length) return null;
	const change = changeKind(changed, fields, meta);
	const version = row.version + 1;
	const { key: _key, ...rest } = snapshotOf(fields);
	const { count } = await db.featureFlag.updateMany({
		where: { id: row.id, databaseConfigId: writer.databaseConfigId, version: row.version },
		data: {
			...rest,
			variations: fields.variations as object,
			rules: fields.rules as object,
			fallthrough: fields.fallthrough as object,
			version,
			updatedByUserId: writer.userId,
		},
	});
	if (count !== 1) throw new FlagError(getMessage().FLAG_CHANGED_ELSEWHERE, 409);
	await db.featureFlagVersion.create({
		data: { flagId: row.id, version, change, snapshot: snapshotOf(fields) as object, changedByUserId: writer.userId, ...versionMeta(meta) },
	});
	return { version, change, changed };
}

export async function auditFlagUpdate(scope: Pick<FlagScope, "databaseConfigId" | "projectId">, row: Pick<Row, "id" | "key">, written: FlagUpdateWritten, extra: Record<string, unknown> = {}) {
	const verb: Record<FlagChange, string> = {
		created: "create",
		updated: "update",
		enabled: "enable",
		disabled: "disable",
		archived: "archive",
		restored: "restore",
		reverted: "revert",
	};
	await audit(`feature-flag.${verb[written.change]}`, scope, row.id, {
		key: row.key,
		version: written.version,
		// Names only, never values; a string, so the audit record keeps it.
		changes: written.changed.join(", "),
		...extra,
	});
}
