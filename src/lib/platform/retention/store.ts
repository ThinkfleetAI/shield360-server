import { planRetentionDays } from "@/lib/billing/plan-retention";
import prisma from "@/lib/prisma";
import { resolveProvenanceSetting } from "@/lib/platform/provenance/enabled";
// SHIELD: cost per end customer — customer ids on telemetry.
import type { CustomerIdentityPolicy } from "@/lib/platform/end-customers/identity";
import { getGuardFingerprintKey } from "@/lib/platform/collector/policy";
import type { ContentCaptureLevel } from "@/lib/platform/collector/collection-levels";
import { type CredentialContext, credentialContextFor } from "@/lib/platform/retention/credentials";
import {
	contentCaptureCeiling,
	type DataRetentionOverride,
	type DataRetentionSettings,
	DEFAULT_DATA_RETENTION,
	effectiveRetention,
	RETENTION_KEYS,
	retentionFromRow,
	retentionOverrideFromRow,
	STRICTEST_DATA_RETENTION,
} from "@/lib/platform/retention/model";
// SHIELD: log retention — how long the trace and log tables keep rows.
import { DAY_HOURS, effectiveLogRetentionHours, logRetentionDaysFromRow } from "@/lib/platform/retention/log-retention";
// SHIELD: runtime protection retention — the RASP tables' periods.
import {
	choosesRaspRetention,
	effectiveRaspRetention,
	NO_RASP_RETENTION,
	RASP_RETENTION_DEFAULT_DAYS,
	type RaspRetention,
	type RaspRetentionDays,
	raspRetentionColumns,
	raspRetentionFromRow,
} from "@/lib/platform/retention/rasp-retention";
// SHIELD: content capture and AI security findings share the override row: a row holding either is never deleted as empty.
import { captureOverrideFromRow } from "@/lib/platform/capture/model";
import { aiSecurityDaysFromRow } from "@/lib/platform/retention/ai-security-retention";

/** SHIELD: the override row also holds a capture setting or an AI security period. */
function keepsSharedOverrides(row: Record<string, unknown> | null | undefined): boolean {
	if (!row) return false;
	return Object.keys(captureOverrideFromRow(row)).length > 0 || aiSecurityDaysFromRow(row.aiSecurityRetentionDays) !== null;
}

// SHIELD: data retention — the setting, stored, and the one question every
// ingest path asks: what may be stored for this tenant (database config)?
//
// The organisation's row holds its setting; an environment's row holds only
// what it stores less of. No organisation row reads as the defaults (nothing
// stored); an environment in no organisation gets the defaults too.

export type OrganisationRetention = {
	organisationId: string;
	settings: DataRetentionSettings;
	/** When the defaults were changed for this organisation (the in-app notice). */
	noticeSince: Date | null;
	updatedAt: Date | null;
	updatedByUserId: string | null;
};

export type ContentPolicy = {
	tenantId: string;
	organisationId: string | null;
	/** What applies to this environment: the organisation's setting, made stricter by its override. */
	settings: DataRetentionSettings;
	/** The most coding-agent hooks should send (the device policy's contentCapture ceiling). */
	contentCapture: ContentCaptureLevel;
	/** True when the setting could not be read and the strictest was used instead. */
	fallback?: boolean;
	/** SHIELD: the tenant's fingerprint key and vault fingerprints, for tokens and vault references. */
	credentials?: CredentialContext;
	/**
	 * SHIELD: activity provenance — the organisation's fingerprint key, which
	 * credential tokens in stored actions are keyed with. Absent when it could
	 * not be read: tokens then carry the type alone.
	 */
	actionKey?: string;
	/**
	 * SHIELD: activity provenance — whether the organisation records it (its
	 * setting, under the deployment's kill switch). Absent or false: nothing is
	 * assembled for this tenant.
	 */
	recordProvenance?: boolean;
	/**
	 * SHIELD: cost per end customer — how customer ids on telemetry are kept
	 * (end-customers/identity.ts). Absent when it could not be read: neither
	 * id is kept.
	 */
	customerIdentity?: CustomerIdentityPolicy;
};

export async function getOrganisationRetention(organisationId: string): Promise<OrganisationRetention> {
	const row = await prisma.dataRetentionPolicy.findUnique({ where: { organisationId } });
	return {
		organisationId,
		settings: retentionFromRow(row),
		noticeSince: row?.noticeSince ?? null,
		updatedAt: row?.updatedAt ?? null,
		updatedByUserId: row?.updatedByUserId ?? null,
	};
}

/** Replaces the organisation's setting. The caller has validated it. */
export async function saveOrganisationRetention(organisationId: string, settings: DataRetentionSettings, userId: string): Promise<OrganisationRetention> {
	const data = { ...pick(settings), updatedByUserId: userId };
	const row = await prisma.dataRetentionPolicy.upsert({
		where: { organisationId },
		create: { organisationId, ...data },
		update: data,
	});
	resetContentPolicyCache();
	return { organisationId, settings: retentionFromRow(row), noticeSince: row.noticeSince ?? null, updatedAt: row.updatedAt, updatedByUserId: row.updatedByUserId };
}

export async function getEnvironmentRetentionOverride(databaseConfigId: string): Promise<{ override: DataRetentionOverride; updatedAt: Date | null }> {
	const row = await prisma.dataRetentionOverride.findUnique({ where: { databaseConfigId } });
	return { override: retentionOverrideFromRow(row), updatedAt: row?.updatedAt ?? null };
}

/**
 * Replaces one environment's override, or removes it when it overrides
 * nothing. The caller has validated it against the organisation's setting and
 * checked the environment is the organisation's.
 */
export async function saveEnvironmentRetentionOverride(databaseConfigId: string, override: DataRetentionOverride, userId: string): Promise<DataRetentionOverride> {
	const columns = Object.fromEntries(RETENTION_KEYS.map((key) => [key, typeof override[key] === "boolean" ? override[key] : null]));
	// SHIELD: log retention — the row also holds the environment's log period, which this does not change.
	const existing = await prisma.dataRetentionOverride.findUnique({ where: { databaseConfigId } });
	const keepsLogPeriod = logRetentionDaysFromRow(existing?.logRetentionDays) !== null || choosesRaspRetention(existing) || keepsSharedOverrides(existing);
	if (Object.values(columns).every((value) => value === null) && !keepsLogPeriod) {
		await prisma.dataRetentionOverride.deleteMany({ where: { databaseConfigId } });
		resetContentPolicyCache(databaseConfigId);
		return {};
	}
	const data = { ...columns, updatedByUserId: userId };
	const row = await prisma.dataRetentionOverride.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, ...data },
		update: data,
	});
	resetContentPolicyCache(databaseConfigId);
	return retentionOverrideFromRow(row);
}

/** The organisation's environments, each with its override and what applies to it. */
export async function environmentsWithRetention(organisationId: string, organisation: DataRetentionSettings) {
	const configs = await prisma.databaseConfig.findMany({
		where: { project: { organisationId } },
		select: { id: true, name: true, environment: true, project: { select: { id: true, name: true } } },
		orderBy: { createdAt: "asc" },
	});
	const rows = configs.length ? await prisma.dataRetentionOverride.findMany({ where: { databaseConfigId: { in: configs.map((c) => c.id) } } }) : [];
	const byId = new Map(rows.map((row) => [row.databaseConfigId, retentionOverrideFromRow(row)]));
	return configs.map((c) => {
		const override = byId.get(c.id) ?? {};
		return {
			databaseConfigId: c.id,
			name: c.name,
			environment: c.environment,
			projectId: c.project?.id ?? null,
			projectName: c.project?.name ?? null,
			override,
			effective: effectiveRetention(organisation, override),
		};
	});
}

/** What applies to one environment, read now. Throws when it cannot be read. */
export async function readContentPolicy(tenantId: string): Promise<ContentPolicy> {
	const config = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { project: { select: { organisationId: true } } },
	});
	const organisationId = config?.project?.organisationId || null;
	if (!organisationId) return { ...policyOf(tenantId, null, { ...DEFAULT_DATA_RETENTION }), customerIdentity: { hashTenants: false } };
	const [organisation, { override }, provenance, customerIdentity] = await Promise.all([
		getOrganisationRetention(organisationId),
		getEnvironmentRetentionOverride(tenantId),
		// SHIELD: activity provenance — a setting that cannot be read records nothing.
		Promise.resolve()
			.then(() => prisma.provenanceSetting.findUnique({ where: { organisationId }, select: { enabled: true } }))
			.then((row) => resolveProvenanceSetting(row).enabled)
			.catch(() => false),
		// SHIELD: cost per end customer — a setting that cannot be read keeps neither id.
		customerIdentityPolicy(organisationId),
	]);
	const settings = effectiveRetention(organisation.settings, override);
	// SHIELD: activity provenance — the key tokens are fingerprinted with. Read
	// only when actions are stored; a key that cannot be read costs the
	// fingerprint, never the policy.
	const actionKey = settings.storeActions ? await getGuardFingerprintKey(tenantId).catch(() => undefined) : undefined;
	return { ...policyOf(tenantId, organisationId, settings), ...(actionKey ? { actionKey } : {}), recordProvenance: provenance, customerIdentity };
}

/**
 * SHIELD: cost per end customer — the organisation's choice about tenant ids
 * and its account hash key (made on first use, as AI account identity does).
 * Never throws: an unreadable setting keeps neither id, an unreadable key
 * keeps no user id (and no tenant id when tenant ids are hashed).
 */
async function customerIdentityPolicy(organisationId: string): Promise<CustomerIdentityPolicy> {
	try {
		const row = await prisma.endCustomerSettings.findUnique({ where: { organisationId }, select: { hashTenantIds: true } });
		const { getAccountHashKey } = await import("@/lib/platform/ai-accounts/settings");
		const hashKey = await getAccountHashKey(organisationId).catch(() => "");
		return { hashTenants: row?.hashTenantIds === true, ...(hashKey ? { hashKey } : {}) };
	} catch {
		return { hashTenants: true, unknown: true };
	}
}

// ---------------------------------------------------------------------------
// SHIELD: log retention — the organisation's period and an environment's
// shorter one (log-retention.ts). Kept in the same rows as the content
// setting; null keeps the default and follows the organisation.

/** The organisation's log period in days; null is the deployment's default. */
export async function getOrganisationLogRetention(organisationId: string): Promise<number | null> {
	const row = await prisma.dataRetentionPolicy.findUnique({ where: { organisationId }, select: { logRetentionDays: true } });
	return logRetentionDaysFromRow(row?.logRetentionDays);
}

/** Replaces the organisation's log period. The caller has validated it. */
export async function saveOrganisationLogRetention(organisationId: string, days: number | null, userId: string): Promise<number | null> {
	const row = await prisma.dataRetentionPolicy.upsert({
		where: { organisationId },
		create: { organisationId, logRetentionDays: days, updatedByUserId: userId },
		update: { logRetentionDays: days, updatedByUserId: userId },
		select: { logRetentionDays: true },
	});
	return logRetentionDaysFromRow(row?.logRetentionDays);
}

/** Each environment's own shorter log period, by id; environments without one are left out. */
export async function environmentLogRetentionOverrides(databaseConfigIds: string[]): Promise<Map<string, number>> {
	if (!databaseConfigIds.length) return new Map();
	const rows = await prisma.dataRetentionOverride.findMany({
		where: { databaseConfigId: { in: databaseConfigIds } },
		select: { databaseConfigId: true, logRetentionDays: true },
	});
	const out = new Map<string, number>();
	for (const row of rows || []) {
		const days = logRetentionDaysFromRow(row?.logRetentionDays);
		if (days !== null) out.set(row.databaseConfigId, days);
	}
	return out;
}

/**
 * Replaces one environment's log period, or clears it (null). The caller has
 * validated it against the organisation's and checked the environment is the
 * organisation's. A row left overriding nothing is removed.
 */
export async function saveEnvironmentLogRetention(databaseConfigId: string, days: number | null, userId: string): Promise<number | null> {
	const existing = await prisma.dataRetentionOverride.findUnique({ where: { databaseConfigId } });
	// SHIELD: runtime protection retention — a row holding RASP periods is kept too.
	const overridesContent = RETENTION_KEYS.some((key) => typeof (existing as Record<string, unknown> | null)?.[key] === "boolean") || choosesRaspRetention(existing) || keepsSharedOverrides(existing);
	if (days === null && !overridesContent) {
		await prisma.dataRetentionOverride.deleteMany({ where: { databaseConfigId } });
		return null;
	}
	const row = await prisma.dataRetentionOverride.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, logRetentionDays: days, updatedByUserId: userId },
		update: { logRetentionDays: days, updatedByUserId: userId },
	});
	return logRetentionDaysFromRow(row?.logRetentionDays);
}

/**
 * The log period that applies to one environment, in hours, and whether
 * anyone chose it (the organisation or the environment) rather than the
 * default standing.
 */
export async function configuredLogRetention(databaseConfigId: string): Promise<{ explicit: boolean; hours: number }> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
	const organisationId = config?.project?.organisationId || null;
	const [organisationDays, override, planDays] = await Promise.all([
		organisationId ? getOrganisationLogRetention(organisationId) : Promise.resolve(null),
		prisma.dataRetentionOverride.findUnique({ where: { databaseConfigId }, select: { logRetentionDays: true } }),
		planRetentionDays(organisationId),
	]);
	const overrideDays = logRetentionDaysFromRow(override?.logRetentionDays);
	const explicit = organisationDays !== null || overrideDays !== null;
	const hours = effectiveLogRetentionHours(organisationDays, overrideDays);
	// SHIELD: plans (SaaS, organizations created since the cutoff) — the plan's
	// days unless something shorter was chosen; never longer than the plan.
	if (planDays !== null) return { explicit: true, hours: explicit ? Math.min(hours, planDays * DAY_HOURS) : planDays * DAY_HOURS };
	return { explicit, hours };
}

/** SHIELD: plans — the most hours an environment's plan keeps telemetry, or null when it does not limit them. */
export async function planRetentionHoursFor(databaseConfigId: string): Promise<number | null> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
	const days = await planRetentionDays(config?.project?.organisationId);
	return days === null ? null : days * DAY_HOURS;
}

function policyOf(tenantId: string, organisationId: string | null, settings: DataRetentionSettings, fallback = false): ContentPolicy {
	return { tenantId, organisationId, settings, contentCapture: contentCaptureCeiling(settings), ...(fallback ? { fallback } : {}) };
}

/**
 * Ingest asks on every export, so the answer is kept briefly. A change takes
 * effect on this pod at once (saving resets the cache) and on others within
 * this long.
 */
export const CONTENT_POLICY_CACHE_TTL_MS = 30_000;
const cache = new Map<string, { at: number; policy: Promise<ContentPolicy> }>();

/**
 * What may be stored for `tenantId`: the effective data retention setting of
 * the environment, and the content capture level it implies. Never throws:
 * when the setting cannot be read the strictest applies (nothing stored) and
 * the failure is not cached, so the next request asks again.
 */
export function contentPolicyFor(tenantId: string, now = Date.now()): Promise<ContentPolicy> {
	const hit = cache.get(tenantId);
	if (hit && now - hit.at < CONTENT_POLICY_CACHE_TTL_MS) return hit.policy;
	const policy = readContentPolicy(tenantId)
		.then(async (read) => ({ ...read, credentials: await credentialContextFor(tenantId, read.settings) }))
		.catch(() => {
			cache.delete(tenantId);
			return policyOf(tenantId, null, { ...STRICTEST_DATA_RETENTION }, true);
		});
	cache.set(tenantId, { at: now, policy });
	return policy;
}

/** Forget cached answers: after a change, so this pod applies it at once, and in tests. */
export function resetContentPolicyCache(tenantId?: string): void {
	if (tenantId) cache.delete(tenantId);
	else cache.clear();
}

function pick(settings: DataRetentionSettings): DataRetentionSettings {
	return {
		storeContent: settings.storeContent,
		storeToolContent: settings.storeToolContent,
		storeSensitiveValues: settings.storeSensitiveValues,
		storeFreeText: settings.storeFreeText,
		storeActions: settings.storeActions,
		maskPii: settings.maskPii,
		keepKinds: settings.keepKinds ?? [],
	};
}

// ---------------------------------------------------------------------------
// SHIELD: runtime protection retention — the organisation's RASP periods and
// an environment's shorter ones (rasp-retention.ts), kept in the same rows as
// the content setting. Null keeps the default and follows the organisation.

/** The organisation's RASP periods (null: the default). */
export async function getOrganisationRaspRetention(organisationId: string): Promise<RaspRetention> {
	const row = await prisma.dataRetentionPolicy.findUnique({ where: { organisationId }, select: { raspEventsDays: true, raspComponentsDays: true, raspSnippetsDays: true } });
	return raspRetentionFromRow(row);
}

/** Replaces the organisation's RASP periods. The caller has validated them. */
export async function saveOrganisationRaspRetention(organisationId: string, value: RaspRetention, userId: string): Promise<RaspRetention> {
	const data = { ...raspRetentionColumns(value), updatedByUserId: userId };
	const row = await prisma.dataRetentionPolicy.upsert({ where: { organisationId }, create: { organisationId, ...data }, update: data, select: { raspEventsDays: true, raspComponentsDays: true, raspSnippetsDays: true } });
	resetRaspRetentionCache();
	return raspRetentionFromRow(row);
}

/** Each environment's own shorter RASP periods, by id; environments without one are left out. */
export async function environmentRaspRetentionOverrides(databaseConfigIds: string[]): Promise<Map<string, RaspRetention>> {
	if (!databaseConfigIds.length) return new Map();
	const rows = await prisma.dataRetentionOverride.findMany({
		where: { databaseConfigId: { in: databaseConfigIds } },
		select: { databaseConfigId: true, raspEventsDays: true, raspComponentsDays: true, raspSnippetsDays: true },
	});
	const out = new Map<string, RaspRetention>();
	for (const row of rows || []) if (choosesRaspRetention(row)) out.set(row.databaseConfigId, raspRetentionFromRow(row));
	return out;
}

/**
 * Replaces one environment's RASP periods (nulls follow the organisation).
 * The caller has validated them and checked the environment is the
 * organisation's. A row left overriding nothing at all is removed.
 */
export async function saveEnvironmentRaspRetention(databaseConfigId: string, value: RaspRetention, userId: string): Promise<RaspRetention> {
	const existing = await prisma.dataRetentionOverride.findUnique({ where: { databaseConfigId } });
	const keepsOther = RETENTION_KEYS.some((key) => typeof (existing as Record<string, unknown> | null)?.[key] === "boolean") || logRetentionDaysFromRow(existing?.logRetentionDays) !== null || keepsSharedOverrides(existing);
	resetRaspRetentionCache(databaseConfigId);
	if (!choosesRaspRetention(raspRetentionColumns(value)) && !keepsOther) {
		await prisma.dataRetentionOverride.deleteMany({ where: { databaseConfigId } });
		return { ...NO_RASP_RETENTION };
	}
	const data = { ...raspRetentionColumns(value), updatedByUserId: userId };
	const row = await prisma.dataRetentionOverride.upsert({ where: { databaseConfigId }, create: { databaseConfigId, ...data }, update: data });
	return raspRetentionFromRow(row);
}

/** The RASP periods that apply to one environment, read fresh. */
export async function readRaspRetention(databaseConfigId: string): Promise<RaspRetentionDays> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
	const organisationId = config?.project?.organisationId || null;
	const [organisation, override] = await Promise.all([
		organisationId ? getOrganisationRaspRetention(organisationId) : Promise.resolve({ ...NO_RASP_RETENTION }),
		prisma.dataRetentionOverride.findUnique({ where: { databaseConfigId }, select: { raspEventsDays: true, raspComponentsDays: true, raspSnippetsDays: true } }),
	]);
	return effectiveRaspRetention(organisation, raspRetentionFromRow(override));
}

const raspCache = new Map<string, { at: number; days: Promise<RaspRetentionDays> }>();

/**
 * The RASP periods ingest stamps on each row. Kept briefly, like the content
 * policy; a change resets this pod's cache. Never throws: when the setting
 * cannot be read the defaults apply (the tables' own column defaults too), and
 * the failure is not cached.
 */
export function raspRetentionFor(tenantId: string, now = Date.now()): Promise<RaspRetentionDays> {
	const hit = raspCache.get(tenantId);
	if (hit && now - hit.at < CONTENT_POLICY_CACHE_TTL_MS) return hit.days;
	const days = readRaspRetention(tenantId).catch(() => {
		raspCache.delete(tenantId);
		return { ...RASP_RETENTION_DEFAULT_DAYS };
	});
	raspCache.set(tenantId, { at: now, days });
	return days;
}

export function resetRaspRetentionCache(tenantId?: string): void {
	if (tenantId) raspCache.delete(tenantId);
	else raspCache.clear();
}
