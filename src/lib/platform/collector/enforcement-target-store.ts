import prisma from "@/lib/prisma";
import type { EnforcementSettings } from "@/lib/platform/collector/enforcement-settings";
import { effectiveEnforcementPolicy, organisationIdOfConfig } from "@/lib/platform/collector/enforcement-store";
import {
	type TargetKind,
	isTargetKind,
	personSettings,
	storedTargetSettings,
	strictestSettings,
	targetPersonKey,
} from "@/lib/platform/collector/enforcement-targets";
import {
	type VersionMeta,
	recordEnforcementVersion,
	storedSettingsHash,
	targetScopeKey,
	withVersionRetry,
} from "@/lib/platform/collector/enforcement-versions";
import { StaleChangeError } from "@/lib/platform/change-control/hash";

// SHIELD: policy targeting — the targets of an organisation, stored, and who
// a machine's or a browser's account names are in the directory. The rules
// for combining targets live in enforcement-targets.ts; this file reads and
// writes rows and finds which rows apply.
//
// Who someone is comes from the device, never from the policy request alone:
// a browser is the profile e-mail it enrolled with (CollectorDevice.username,
// recorded by the server at enrolment); a machine names the accounts signed in
// on it, as it does for collection narrowing. An account name reaches the
// directory (SCIM users and their groups) by
//
//   - the e-mail itself, as a SCIM user name or a Shield360 user's e-mail;
//   - a company AI account e-mail the collector read for that account on this
//     environment's machines (AiAccountIdentity, stored in full only for
//     company domains), so `jdoe` on a laptop is jdoe@example.com;
//   - the part before the @ of a SCIM user name, when exactly one user of the
//     organisation has it.
//
// A name the directory does not know still gets person targets keyed by that
// name, and otherwise the environment's policy.

export type StoredTarget = {
	kind: TargetKind;
	targetKey: string;
	label: string;
	overrides: EnforcementSettings;
	updatedAt: Date | null;
	updatedByUserId: string | null;
};

type TargetRowShape = { kind: string; targetKey: string; label: string; overrides: string; updatedAt: Date; updatedByUserId: string | null };

function storedOf(row: TargetRowShape): StoredTarget | null {
	if (!isTargetKind(row.kind)) return null;
	return {
		kind: row.kind,
		targetKey: row.targetKey,
		label: row.label,
		overrides: storedTargetSettings(row.overrides),
		updatedAt: row.updatedAt,
		updatedByUserId: row.updatedByUserId,
	};
}

/** Every target of an organisation, groups first, then by name. */
export async function listTargets(organisationId: string): Promise<StoredTarget[]> {
	const rows = await prisma.enforcementTarget.findMany({ where: { organisationId }, orderBy: [{ kind: "asc" }, { label: "asc" }] });
	return rows.map(storedOf).filter((t): t is StoredTarget => !!t);
}

/** One target's settings; empty when there is none. */
export async function getTargetOverrides(organisationId: string, kind: TargetKind, targetKey: string): Promise<{ overrides: EnforcementSettings; label: string; updatedAt: Date | null }> {
	const row = await prisma.enforcementTarget.findUnique({ where: { organisationId_kind_targetKey: { organisationId, kind, targetKey } } });
	return { overrides: row ? storedTargetSettings(row.overrides) : {}, label: row?.label ?? "", updatedAt: row?.updatedAt ?? null };
}

/** A directory group of the organisation, or null for one that is not (or no longer) there. */
export async function scimGroupOf(organisationId: string, groupId: string) {
	return prisma.scimGroup.findFirst({ where: { id: groupId, organisationId }, select: { id: true, displayName: true } });
}

/** The organisation's directory groups with how many people each holds, for the target picker. */
export async function directoryGroups(organisationId: string) {
	const groups = await prisma.scimGroup.findMany({
		where: { organisationId },
		select: { id: true, displayName: true, _count: { select: { members: true } } },
		orderBy: { displayName: "asc" },
		take: 500,
	});
	return groups.map((g) => ({ id: g.id, displayName: g.displayName, members: g._count.members }));
}

/**
 * Replaces one target's settings, or removes the target when it sets
 * nothing. The caller has validated them (parseTargetSettings) and the
 * target. Recorded as a version of the target's own scope.
 */
export async function saveTarget(
	input: { organisationId: string; kind: TargetKind; targetKey: string; label: string; overrides: EnforcementSettings; userId: string },
	meta: VersionMeta = {}
): Promise<void> {
	const { organisationId, kind, targetKey } = input;
	const { overrides: before } = await getTargetOverrides(organisationId, kind, targetKey);
	await withVersionRetry(() =>
		prisma.$transaction(async (tx) => {
			if (!Object.keys(input.overrides).length) {
				await tx.enforcementTarget.deleteMany({ where: { organisationId, kind, targetKey } });
			} else {
				const data = { label: input.label, overrides: JSON.stringify(input.overrides), updatedByUserId: input.userId };
				await tx.enforcementTarget.upsert({
					where: { organisationId_kind_targetKey: { organisationId, kind, targetKey } },
					create: { organisationId, kind, targetKey, ...data },
					update: data,
				});
			}
			await recordEnforcementVersion(tx, { organisationId, scopeKey: targetScopeKey(kind, targetKey), before, after: input.overrides, userId: input.userId, ...meta });
		})
	);
	resetTargetCache(organisationId);
}

/** SHIELD: change control — a transaction's client, as far as applying a change needs it. */
type ApplyDb = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** "group:<id>" or "person:<key>": a pending change's target id. */
export const targetIdOf = (kind: TargetKind, targetKey: string) => `${kind}:${targetKey}`;

export function parseTargetId(id: string): { kind: TargetKind; targetKey: string } | null {
	const at = id.indexOf(":");
	if (at < 0) return null;
	const kind = id.slice(0, at);
	const targetKey = id.slice(at + 1);
	return isTargetKind(kind) && targetKey ? { kind, targetKey } : null;
}

/**
 * SHIELD: change control — applies an approved target change, exactly the
 * text approved, only while the target still has `baseHash`. `{}` removes
 * the target. StaleChangeError otherwise.
 */
export async function applyTargetIfUnchanged(
	tx: ApplyDb,
	input: { organisationId: string; kind: TargetKind; targetKey: string; label: string; payload: string; baseHash: string; userId: string } & VersionMeta
): Promise<void> {
	const { organisationId, kind, targetKey } = input;
	const row = await tx.enforcementTarget.findUnique({ where: { organisationId_kind_targetKey: { organisationId, kind, targetKey } } });
	if (storedSettingsHash(row?.overrides ?? "{}") !== input.baseHash) throw new StaleChangeError();
	const next = storedTargetSettings(input.payload);
	const empty = !Object.keys(next).length;
	if (row) {
		const { count } = empty
			? await tx.enforcementTarget.deleteMany({ where: { id: row.id, overrides: row.overrides } })
			: await tx.enforcementTarget.updateMany({
					where: { id: row.id, overrides: row.overrides },
					data: { overrides: input.payload, label: input.label || row.label, updatedByUserId: input.userId },
				});
		if (count !== 1) throw new StaleChangeError();
	} else if (!empty) {
		try {
			await tx.enforcementTarget.create({ data: { organisationId, kind, targetKey, label: input.label, overrides: input.payload, updatedByUserId: input.userId } });
		} catch (err) {
			if ((err as { code?: string } | null)?.code === "P2002") throw new StaleChangeError();
			throw err;
		}
	}
	const { organisationId: _org, payload: _payload, baseHash: _base, label: _label, kind: _kind, targetKey: _key, userId, ...meta } = input;
	await recordEnforcementVersion(tx, {
		organisationId,
		scopeKey: targetScopeKey(kind, targetKey),
		before: row ? storedTargetSettings(row.overrides) : {},
		after: next,
		userId,
		...meta,
	});
}

// ------------------------------------------------------------- resolution

/**
 * Device policy requests come from every machine and browser on every poll,
 * so an organisation's targets are kept briefly. A change applies on this pod
 * at once and on the others within this long.
 */
export const TARGET_CACHE_TTL_MS = 30_000;
const targetCache = new Map<string, { at: number; targets: Promise<StoredTarget[]> }>();

function cachedTargets(organisationId: string, now = Date.now()): Promise<StoredTarget[]> {
	const hit = targetCache.get(organisationId);
	if (hit && now - hit.at < TARGET_CACHE_TTL_MS) return hit.targets;
	const targets = listTargets(organisationId);
	targetCache.set(organisationId, { at: now, targets });
	targets.catch(() => targetCache.delete(organisationId));
	return targets;
}

/** Forget cached targets: after a change, and in tests. */
export function resetTargetCache(organisationId?: string): void {
	if (organisationId) targetCache.delete(organisationId);
	else targetCache.clear();
}

/** A machine with more accounts than this is not naming people (as namedUsers). */
const MAX_NAMES = 64;

export type DirectoryIdentity = {
	/** Every key a person target may be stored under for this name. */
	keys: Set<string>;
	/** The directory groups the name's person is in. */
	groupIds: Set<string>;
};

/** Who each account name is in the organisation's directory. See the top of this file. */
export async function directoryIdentities(organisationId: string, databaseConfigId: string, names: string[]): Promise<Map<string, DirectoryIdentity>> {
	const out = new Map<string, DirectoryIdentity>();
	for (const name of names) {
		const key = targetPersonKey(name);
		if (key) out.set(name, { keys: new Set([key]), groupIds: new Set() });
	}
	if (!out.size) return out;
	const raw = Array.from(out.keys());
	const accounts = await prisma.aiAccountIdentity.findMany({
		where: { databaseConfigId, userName: { in: raw }, accountKind: "company", identifierKind: "email", identifierStored: "full", identifierFull: { not: null } },
		select: { userName: true, identifierFull: true },
		take: 500,
	});
	for (const account of accounts) {
		const email = targetPersonKey(account.identifierFull);
		if (email) out.get(account.userName)?.keys.add(email);
	}
	const emails = new Set<string>();
	const locals = new Set<string>();
	for (const identity of Array.from(out.values())) {
		for (const key of Array.from(identity.keys)) (key.includes("@") ? emails : locals).add(key);
	}
	const users = await prisma.scimUser.findMany({
		where: {
			organisationId,
			active: true,
			OR: [
				...Array.from(emails).flatMap((email) => [
					{ userName: { equals: email, mode: "insensitive" as const } },
					{ user: { email: { equals: email, mode: "insensitive" as const } } },
				]),
				...Array.from(locals).map((local) => ({ userName: { startsWith: `${local}@`, mode: "insensitive" as const } })),
			],
		},
		select: { userName: true, user: { select: { email: true } }, groups: { select: { groupId: true } } },
		take: 1000,
	});
	type Found = { userName: string; email: string; groupIds: string[] };
	const found: Found[] = users.map((u) => ({
		userName: u.userName.toLowerCase(),
		email: (u.user?.email || "").toLowerCase(),
		groupIds: u.groups.map((g) => g.groupId),
	}));
	for (const identity of Array.from(out.values())) {
		const matched = new Set<Found>();
		for (const key of Array.from(identity.keys)) {
			if (key.includes("@")) {
				for (const user of found) if (user.userName === key || user.email === key) matched.add(user);
			} else {
				// A local part names someone only when it names one person.
				const byLocal = found.filter((user) => user.userName.split("@")[0] === key);
				if (byLocal.length === 1) matched.add(byLocal[0]);
			}
		}
		for (const user of Array.from(matched)) {
			identity.keys.add(user.userName);
			if (user.email) identity.keys.add(user.email);
			for (const groupId of user.groupIds) identity.groupIds.add(groupId);
		}
	}
	return out;
}

/** What applies to one name, given the environment's settings and the organisation's targets. */
export function settingsForIdentity(environment: EnforcementSettings, targets: StoredTarget[], identity: DirectoryIdentity): { settings: EnforcementSettings; matched: boolean } {
	const groups = targets.filter((t) => t.kind === "group" && identity.groupIds.has(t.targetKey)).map((t) => t.overrides);
	const people = targets.filter((t) => t.kind === "person" && identity.keys.has(t.targetKey)).map((t) => t.overrides);
	if (!groups.length && !people.length) return { settings: environment, matched: false };
	// Two person targets for one name (an account name and an e-mail): the stricter.
	const settings = people.length > 1 ? strictestSettings(people.map((p) => personSettings(environment, groups, p))) : personSettings(environment, groups, people[0]);
	return { settings, matched: true };
}

/**
 * The enforcement settings for the people a device names, or null when no
 * target applies to any of them — the device then gets the environment's
 * policy exactly as before. Several names get the strictest of them,
 * including the environment's own policy for a name no target covers.
 */
export async function targetedSettingsFor(databaseConfigId: string, names: string[]): Promise<EnforcementSettings | null> {
	const unique = Array.from(new Set(names.filter((n) => !!targetPersonKey(n)))).slice(0, MAX_NAMES);
	if (!unique.length) return null;
	const organisationId = await organisationIdOfConfig(databaseConfigId);
	if (!organisationId) return null;
	const targets = await cachedTargets(organisationId);
	if (!targets.length) return null;
	const [{ settings: environment }, identities] = await Promise.all([
		effectiveEnforcementPolicy(databaseConfigId),
		directoryIdentities(organisationId, databaseConfigId, unique),
	]);
	const results = Array.from(identities.values()).map((identity) => settingsForIdentity(environment, targets, identity));
	if (!results.some((r) => r.matched)) return null;
	return strictestSettings(results.map((r) => r.settings));
}
