import { type EnforcementSettings, storedEnforcementSettings } from "@/lib/platform/collector/enforcement-settings";
import { configHash } from "@/lib/platform/change-control/hash";

// SHIELD: change control — the version history of an organisation's
// enforcement policy and of each environment's overrides. A version is
// written beside every change that is applied (a save, an approval, a
// revert, an older client's change), in the same transaction. The first
// change of a scope also writes the settings it replaced as a baseline, so
// the state before any recorded change can be restored too.

export const ORGANISATION_SCOPE = "organisation";

export type VersionChange = "baseline" | "updated" | "reverted";
export type VersionSource = "direct" | "approval" | "legacy";

/** Who, why and how a change was made, for its version. */
export type VersionMeta = {
	comment?: string;
	source?: VersionSource;
	change?: Exclude<VersionChange, "baseline">;
	revertedFromVersion?: number | null;
	approvedByUserId?: string | null;
	pendingChangeId?: string | null;
};

/** The Prisma client, or a transaction's: only the version model is used. */
type VersionDb = {
	enforcementPolicyVersion: {
		findFirst: (args: any) => Promise<{ version: number; hash: string } | null>;
		create: (args: any) => Promise<unknown>;
	};
};

export const scopeKeyOf = (databaseConfigId: string | null | undefined) => databaseConfigId || ORGANISATION_SCOPE;

/** SHIELD: policy targeting — the history of one group's or one person's settings. */
export const targetScopeKey = (kind: string, targetKey: string) => `target:${kind}:${targetKey}`;

export const settingsHashOf = (settings: EnforcementSettings) => configHash(settings);

/** The hash of settings as stored (the text in a row), read the way every reader reads them. */
export const storedSettingsHash = (raw: string | null | undefined) => configHash(storedEnforcementSettings(raw));

/**
 * Records `after` as the newest version of a scope. Nothing is written when it
 * equals the newest version. `before` is what it replaced, written first as a
 * baseline when the scope has no history yet.
 */
export async function recordEnforcementVersion(
	db: VersionDb,
	input: {
		organisationId: string;
		databaseConfigId?: string | null;
		/** SHIELD: policy targeting — a scope other than the organisation or an environment (targetScopeKey). */
		scopeKey?: string;
		before: EnforcementSettings | null;
		after: EnforcementSettings;
		userId: string | null;
	} & VersionMeta
): Promise<number | null> {
	const scopeKey = input.scopeKey || scopeKeyOf(input.databaseConfigId);
	const afterHash = settingsHashOf(input.after);
	const latest = await db.enforcementPolicyVersion.findFirst({
		where: { organisationId: input.organisationId, scopeKey },
		orderBy: { version: "desc" },
		select: { version: true, hash: true },
	});
	if (latest && latest.hash === afterHash) return null;
	let version = latest?.version ?? 0;
	const base = { organisationId: input.organisationId, scopeKey, databaseConfigId: input.databaseConfigId || null };
	if (!latest && input.before) {
		const beforeHash = settingsHashOf(input.before);
		if (beforeHash === afterHash) return null;
		version += 1;
		await db.enforcementPolicyVersion.create({
			data: { ...base, version, settings: JSON.stringify(input.before), hash: beforeHash, change: "baseline", source: "direct" },
		});
	}
	version += 1;
	await db.enforcementPolicyVersion.create({
		data: {
			...base,
			version,
			settings: JSON.stringify(input.after),
			hash: afterHash,
			change: input.change ?? "updated",
			source: input.source ?? "direct",
			comment: input.comment ?? "",
			changedByUserId: input.userId || null,
			approvedByUserId: input.approvedByUserId ?? null,
			pendingChangeId: input.pendingChangeId ?? null,
			revertedFromVersion: input.revertedFromVersion ?? null,
		},
	});
	return version;
}

const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === "P2002";

/** Runs `work` again when two writers took the same version number at once. */
export async function withVersionRetry<T>(work: () => Promise<T>, attempts = 3): Promise<T> {
	for (let i = 1; ; i++) {
		try {
			return await work();
		} catch (err) {
			if (i >= attempts || !isUniqueViolation(err)) throw err;
		}
	}
}
