import prisma from "@/lib/prisma";
import {
	type CollectorPolicy,
	collectorPolicyFromRow,
	DEFAULT_COLLECTOR_POLICY,
} from "@/lib/platform/collector/policy-model";
import {
	type EnforcementSettings,
	type EnforcementView,
	canonicalSettingsJson,
	effectiveSettings,
	enforcementView,
	legacyToSettings,
	planOrganisationPolicy,
	storedEnforcementSettings,
} from "@/lib/platform/collector/enforcement-settings";
// SHIELD: change control — every applied change is a version.
import {
	type VersionMeta,
	recordEnforcementVersion,
	storedSettingsHash,
	withVersionRetry,
} from "@/lib/platform/collector/enforcement-versions";
import { StaleChangeError } from "@/lib/platform/change-control/hash";

// SHIELD: central policy — the organisation's enforcement policy and each
// environment's overrides, stored. The rules for combining them live in
// enforcement-settings.ts; this file reads and writes rows.
//
// effectiveEnforcementPolicy is the one function every reader goes through:
// getCollectorPolicy (and so the device policy the extension, the collector
// and the local proxy fetch), the hosted proxy's resolve route and the policy
// version hash.
//
// An organisation's policy is made the first time anything needs it, from
// the collector_policy rows of its environments (planOrganisationPolicy), so
// what every environment enforces is the same the moment before and after.
// Writes keep the collector_policy enforcement columns equal to each
// environment's effective policy (syncLegacyColumns), for code that still
// reads those columns directly.

export type OrganisationPolicyRecord = {
	organisationId: string;
	settings: EnforcementSettings;
	updatedAt: Date | null;
	updatedByUserId: string | null;
};

export type EffectiveEnforcement = {
	/** Null for an environment in no organisation (no project): it keeps its own row. */
	organisationId: string | null;
	settings: EnforcementSettings;
	view: EnforcementView;
};

/** The organisation an environment belongs to, through its project. */
export async function organisationIdOfConfig(databaseConfigId: string): Promise<string | null> {
	const config = await prisma.databaseConfig.findUnique({
		where: { id: databaseConfigId },
		select: { project: { select: { organisationId: true } } },
	});
	return config?.project?.organisationId || null;
}

/** An environment's name, database name and project (with its organisation), for the override routes. */
export async function environmentOf(databaseConfigId: string) {
	return prisma.databaseConfig.findUnique({
		where: { id: databaseConfigId },
		select: { id: true, name: true, environment: true, project: { select: { id: true, name: true, organisationId: true } } },
	});
}

const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === "P2002";

function recordOf(row: { organisationId: string; settings: string; updatedAt: Date; updatedByUserId: string | null }): OrganisationPolicyRecord {
	return {
		organisationId: row.organisationId,
		settings: storedEnforcementSettings(row.settings),
		updatedAt: row.updatedAt,
		updatedByUserId: row.updatedByUserId,
	};
}

/** The environments of an organisation, oldest first. */
async function configsOf(organisationId: string) {
	return prisma.databaseConfig.findMany({
		where: { project: { organisationId } },
		select: { id: true, environment: true, createdAt: true },
		orderBy: { createdAt: "asc" },
	});
}

/** What an environment's collector_policy row enforced (the defaults with no row). */
async function legacyPolicies(ids: string[]): Promise<Map<string, CollectorPolicy>> {
	const rows = ids.length ? await prisma.collectorPolicy.findMany({ where: { databaseConfigId: { in: ids } } }) : [];
	const byId = new Map(rows.map((row) => [row.databaseConfigId, collectorPolicyFromRow(row)]));
	return new Map(ids.map((id) => [id, byId.get(id) ?? { ...DEFAULT_COLLECTOR_POLICY }]));
}

/**
 * The organisation's policy, made from its environments' collector_policy
 * rows if it has none yet. Two requests making it at once both end up with
 * whichever was saved first: the plan is the same for both, and the loser's
 * insert fails on the unique organisation id and reads the winner's.
 */
export async function ensureOrganisationPolicy(organisationId: string): Promise<OrganisationPolicyRecord> {
	const existing = await prisma.enforcementPolicy.findUnique({ where: { organisationId } });
	if (existing) return recordOf(existing);

	const configs = await configsOf(organisationId);
	const legacy = await legacyPolicies(configs.map((c) => c.id));
	const plan = planOrganisationPolicy(
		configs.map((c) => ({
			databaseConfigId: c.id,
			environment: c.environment,
			createdAt: c.createdAt,
			settings: legacyToSettings(legacy.get(c.id) ?? { ...DEFAULT_COLLECTOR_POLICY }),
		}))
	);
	try {
		const [created] = await prisma.$transaction([
			prisma.enforcementPolicy.create({ data: { organisationId, settings: JSON.stringify(plan.organisation) } }),
			...Object.entries(plan.overrides).map(([databaseConfigId, overrides]) =>
				prisma.enforcementPolicyOverride.upsert({
					where: { databaseConfigId },
					create: { databaseConfigId, overrides: JSON.stringify(overrides) },
					update: { overrides: JSON.stringify(overrides) },
				})
			),
		]);
		return recordOf(created);
	} catch (err) {
		if (!isUniqueViolation(err)) throw err;
		const winner = await prisma.enforcementPolicy.findUnique({ where: { organisationId } });
		if (!winner) throw err;
		return recordOf(winner);
	}
}

/** The keys one environment overrides; empty when it overrides nothing. */
export async function getEnvironmentOverrides(databaseConfigId: string): Promise<{ overrides: EnforcementSettings; updatedAt: Date | null }> {
	const row = await prisma.enforcementPolicyOverride.findUnique({ where: { databaseConfigId } });
	return { overrides: row ? storedEnforcementSettings(row.overrides) : {}, updatedAt: row?.updatedAt ?? null };
}

/**
 * What one environment enforces. `legacy` is its collector_policy row as
 * already read (the caller has it); an environment in no organisation
 * enforces that row, as it always did.
 */
export async function effectiveEnforcementPolicy(databaseConfigId: string, legacy?: CollectorPolicy): Promise<EffectiveEnforcement> {
	const organisationId = await organisationIdOfConfig(databaseConfigId);
	if (!organisationId) {
		const own = legacy ?? (await legacyPolicies([databaseConfigId])).get(databaseConfigId)!;
		const settings = effectiveSettings(legacyToSettings(own));
		return { organisationId: null, settings, view: enforcementView(settings) };
	}
	const [organisation, { overrides }] = await Promise.all([ensureOrganisationPolicy(organisationId), getEnvironmentOverrides(databaseConfigId)]);
	const settings = effectiveSettings(organisation.settings, overrides);
	return { organisationId, settings, view: enforcementView(settings) };
}

/** The collector_policy columns that mirror an effective policy. */
function legacyColumns(view: EnforcementView) {
	return {
		agentGuard: view.agentGuard,
		agentGuardFiles: view.agentGuardFiles,
		guardFailClosed: view.guardFailClosed,
		editRules: JSON.stringify(view.editPolicy.rules),
		editCostPatterns: view.editPolicy.costPatterns,
		injectionMode: view.injectionMode,
		gatewayInjectionMode: view.gatewayInjectionMode,
		injectionLlmCheck: view.injectionLlmCheck,
		aiGuard: view.aiGuard,
		aiGuardKinds: JSON.stringify(view.aiGuardKinds),
		aiTools: JSON.stringify(view.aiTools),
		aiWarnOverride: view.aiWarnOverride,
	};
}

/**
 * Writes each environment's effective policy into its collector_policy
 * enforcement columns, where they differ. Code that reads those columns
 * directly (an older release, during a rollback) then enforces what applies.
 */
export async function syncLegacyColumns(organisationId: string, onlyDatabaseConfigId?: string): Promise<void> {
	const organisation = await ensureOrganisationPolicy(organisationId);
	const ids = onlyDatabaseConfigId ? [onlyDatabaseConfigId] : (await configsOf(organisationId)).map((c) => c.id);
	if (!ids.length) return;
	const [rows, overrides] = await Promise.all([
		prisma.collectorPolicy.findMany({ where: { databaseConfigId: { in: ids } } }),
		prisma.enforcementPolicyOverride.findMany({ where: { databaseConfigId: { in: ids } } }),
	]);
	const rowOf = new Map(rows.map((row) => [row.databaseConfigId, row as unknown as Record<string, unknown>]));
	const overridesOf = new Map(overrides.map((row) => [row.databaseConfigId, storedEnforcementSettings(row.overrides)]));
	for (const databaseConfigId of ids) {
		const columns = legacyColumns(enforcementView(effectiveSettings(organisation.settings, overridesOf.get(databaseConfigId))));
		const row = rowOf.get(databaseConfigId);
		if (row && Object.entries(columns).every(([key, value]) => canonicalSettingsJson(row[key]) === canonicalSettingsJson(value))) continue;
		await prisma.collectorPolicy.upsert({
			where: { databaseConfigId },
			create: { databaseConfigId, ...columns },
			update: columns,
		});
	}
}

/**
 * Replaces the organisation's policy. The caller has validated it (complete).
 * SHIELD: change control — the change is recorded as a version in the same
 * transaction; `meta` says why and how it was made.
 */
export async function saveOrganisationPolicy(
	organisationId: string,
	settings: EnforcementSettings,
	userId: string,
	meta: VersionMeta = {}
): Promise<OrganisationPolicyRecord> {
	const before = await ensureOrganisationPolicy(organisationId);
	const row = await withVersionRetry(() =>
		prisma.$transaction(async (tx) => {
			const updated = await tx.enforcementPolicy.update({
				where: { organisationId },
				data: { settings: JSON.stringify(settings), updatedByUserId: userId },
			});
			await recordEnforcementVersion(tx, { organisationId, before: before.settings, after: settings, userId, ...meta });
			return updated;
		})
	);
	await syncLegacyColumns(organisationId);
	return recordOf(row);
}

/**
 * Replaces one environment's overrides, or removes them when there are none.
 * The caller has validated them and checked the environment is the
 * organisation's. SHIELD: change control — recorded as a version.
 */
export async function saveEnvironmentOverrides(
	organisationId: string,
	databaseConfigId: string,
	overrides: EnforcementSettings,
	userId: string,
	meta: VersionMeta = {}
): Promise<EnforcementSettings> {
	await ensureOrganisationPolicy(organisationId);
	const { overrides: before } = await getEnvironmentOverrides(databaseConfigId);
	await withVersionRetry(() =>
		prisma.$transaction(async (tx) => {
			if (!Object.keys(overrides).length) {
				await tx.enforcementPolicyOverride.deleteMany({ where: { databaseConfigId } });
			} else {
				const data = { overrides: JSON.stringify(overrides), updatedByUserId: userId };
				await tx.enforcementPolicyOverride.upsert({
					where: { databaseConfigId },
					create: { databaseConfigId, ...data },
					update: data,
				});
			}
			await recordEnforcementVersion(tx, { organisationId, databaseConfigId, before, after: overrides, userId, ...meta });
		})
	);
	await syncLegacyColumns(organisationId, databaseConfigId);
	return overrides;
}

/** SHIELD: change control — a transaction's client, as far as applying a change needs it. */
type ApplyDb = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * SHIELD: change control — applies an approved organisation policy, exactly
 * the text approved, only while the live policy still has `baseHash`
 * (compare-and-swap on the stored text). StaleChangeError otherwise. Runs
 * inside the approval's transaction; the caller syncs the legacy columns
 * after it commits.
 */
export async function applyOrganisationPolicyIfUnchanged(
	tx: ApplyDb,
	input: { organisationId: string; payload: string; baseHash: string; userId: string } & VersionMeta
): Promise<void> {
	const row = await tx.enforcementPolicy.findUnique({ where: { organisationId: input.organisationId } });
	if (!row || storedSettingsHash(row.settings) !== input.baseHash) throw new StaleChangeError();
	const { count } = await tx.enforcementPolicy.updateMany({
		where: { organisationId: input.organisationId, settings: row.settings },
		data: { settings: input.payload, updatedByUserId: input.userId },
	});
	if (count !== 1) throw new StaleChangeError();
	const { organisationId, payload, baseHash: _base, userId, ...meta } = input;
	await recordEnforcementVersion(tx, {
		organisationId,
		before: storedEnforcementSettings(row.settings),
		after: storedEnforcementSettings(payload),
		userId,
		...meta,
	});
}

/** SHIELD: change control — the same for one environment's overrides. `{}` removes them. */
export async function applyEnvironmentOverridesIfUnchanged(
	tx: ApplyDb,
	input: { organisationId: string; databaseConfigId: string; payload: string; baseHash: string; userId: string } & VersionMeta
): Promise<void> {
	const { databaseConfigId } = input;
	const row = await tx.enforcementPolicyOverride.findUnique({ where: { databaseConfigId } });
	if (storedSettingsHash(row?.overrides ?? "{}") !== input.baseHash) throw new StaleChangeError();
	const next = storedEnforcementSettings(input.payload);
	const empty = !Object.keys(next).length;
	if (row) {
		const { count } = empty
			? await tx.enforcementPolicyOverride.deleteMany({ where: { databaseConfigId, overrides: row.overrides } })
			: await tx.enforcementPolicyOverride.updateMany({
					where: { databaseConfigId, overrides: row.overrides },
					data: { overrides: input.payload, updatedByUserId: input.userId },
				});
		if (count !== 1) throw new StaleChangeError();
	} else if (!empty) {
		try {
			await tx.enforcementPolicyOverride.create({ data: { databaseConfigId, overrides: input.payload, updatedByUserId: input.userId } });
		} catch (err) {
			if (isUniqueViolation(err)) throw new StaleChangeError();
			throw err;
		}
	}
	const { organisationId, databaseConfigId: _config, payload: _payload, baseHash: _base, userId, ...meta } = input;
	await recordEnforcementVersion(tx, {
		organisationId,
		databaseConfigId,
		before: row ? storedEnforcementSettings(row.overrides) : {},
		after: next,
		userId,
		...meta,
	});
}

/** The organisation's environments with how many settings each overrides. */
export async function environmentsWithOverrides(organisationId: string) {
	const configs = await prisma.databaseConfig.findMany({
		where: { project: { organisationId } },
		select: { id: true, name: true, environment: true, project: { select: { id: true, name: true } } },
		orderBy: { createdAt: "asc" },
	});
	const rows = configs.length
		? await prisma.enforcementPolicyOverride.findMany({ where: { databaseConfigId: { in: configs.map((c) => c.id) } } })
		: [];
	const counts = new Map(rows.map((row) => [row.databaseConfigId, Object.keys(storedEnforcementSettings(row.overrides)).length]));
	return configs.map((c) => ({
		databaseConfigId: c.id,
		name: c.name,
		environment: c.environment,
		projectId: c.project?.id ?? null,
		projectName: c.project?.name ?? null,
		overrides: counts.get(c.id) ?? 0,
	}));
}
