import prisma from "@/lib/prisma";
import {
	captureColumns,
	captureFromRow,
	captureOverrideColumns,
	captureOverrideFromRow,
	type ContentCaptureOverride,
	type ContentCaptureSettings,
	DEFAULT_CONTENT_CAPTURE,
	effectiveCapture,
} from "@/lib/platform/capture/model";

// SHIELD: content capture — the setting, stored in the data retention rows
// (the organisation's and an environment's), and the one question every
// ingest path asks: what may be captured for this tenant (database config)?
// Never throws at ingest: a setting that cannot be read captures nothing.

const SELECT = { captureMode: true, captureSamplePercent: true, captureBodyBytes: true, storeCredentials: true, credentialRetentionDays: true } as const;

export async function getOrganisationCapture(organisationId: string): Promise<ContentCaptureSettings> {
	const row = await prisma.dataRetentionPolicy.findUnique({ where: { organisationId }, select: SELECT });
	return captureFromRow(row);
}

/** Replaces the organisation's setting. The caller has validated it. */
export async function saveOrganisationCapture(organisationId: string, settings: ContentCaptureSettings, userId: string): Promise<ContentCaptureSettings> {
	const data = { ...captureColumns(settings), updatedByUserId: userId };
	const row = await prisma.dataRetentionPolicy.upsert({ where: { organisationId }, create: { organisationId, ...data }, update: data, select: SELECT });
	resetCapturePolicyCache();
	return captureFromRow(row);
}

/** Each environment's own narrower setting, by id; environments without one are left out. */
export async function environmentCaptureOverrides(databaseConfigIds: string[]): Promise<Map<string, ContentCaptureOverride>> {
	if (!databaseConfigIds.length) return new Map();
	const rows = await prisma.dataRetentionOverride.findMany({ where: { databaseConfigId: { in: databaseConfigIds } }, select: { databaseConfigId: true, ...SELECT } });
	const out = new Map<string, ContentCaptureOverride>();
	for (const row of rows || []) {
		const override = captureOverrideFromRow(row);
		if (Object.keys(override).length) out.set(row.databaseConfigId, override);
	}
	return out;
}

/**
 * Replaces one environment's override (an empty one clears it). The row is
 * shared with the other retention categories, so it is updated in place and
 * never deleted here; the caller has validated the override against the
 * organisation's setting and checked the environment is the organisation's.
 */
export async function saveEnvironmentCapture(databaseConfigId: string, override: ContentCaptureOverride, userId: string): Promise<ContentCaptureOverride> {
	const data = { ...captureOverrideColumns(override), updatedByUserId: userId };
	const row = await prisma.dataRetentionOverride.upsert({ where: { databaseConfigId }, create: { databaseConfigId, ...data }, update: data, select: SELECT });
	resetCapturePolicyCache(databaseConfigId);
	return captureOverrideFromRow(row);
}

/** What applies to one environment, read now. Throws when it cannot be read. */
export async function readCapturePolicy(tenantId: string): Promise<{ organisationId: string | null; settings: ContentCaptureSettings }> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { project: { select: { organisationId: true } } } });
	const organisationId = config?.project?.organisationId || null;
	if (!organisationId) return { organisationId: null, settings: { ...DEFAULT_CONTENT_CAPTURE } };
	const [organisation, override] = await Promise.all([
		getOrganisationCapture(organisationId),
		// Started inside an async function, so a throw here rejects with the first read still handled.
		(async () => prisma.dataRetentionOverride.findUnique({ where: { databaseConfigId: tenantId }, select: SELECT }))(),
	]);
	return { organisationId, settings: effectiveCapture(organisation, captureOverrideFromRow(override)) };
}

export type CapturePolicy = { tenantId: string; organisationId: string | null; settings: ContentCaptureSettings; fallback?: boolean };

/** Kept briefly, as the content policy is; saving resets this pod's cache. */
export const CAPTURE_POLICY_CACHE_TTL_MS = 30_000;
const cache = new Map<string, { at: number; policy: Promise<CapturePolicy> }>();

/**
 * What may be captured for `tenantId`. Never throws: when the setting cannot
 * be read nothing is captured, and the failure is not cached.
 */
export function capturePolicyFor(tenantId: string, now = Date.now()): Promise<CapturePolicy> {
	const hit = cache.get(tenantId);
	if (hit && now - hit.at < CAPTURE_POLICY_CACHE_TTL_MS) return hit.policy;
	const policy = readCapturePolicy(tenantId)
		.then((read) => ({ tenantId, ...read }))
		.catch(() => {
			cache.delete(tenantId);
			return { tenantId, organisationId: null, settings: { ...DEFAULT_CONTENT_CAPTURE }, fallback: true };
		});
	if (cache.size > 5000) cache.clear();
	cache.set(tenantId, { at: now, policy });
	return policy;
}

export function resetCapturePolicyCache(tenantId?: string): void {
	if (tenantId) cache.delete(tenantId);
	else cache.clear();
}

// ---------------------------------------------------------------- view

export type CaptureEnvironmentView = {
	databaseConfigId: string;
	name: string;
	projectName: string | null;
	override: ContentCaptureOverride;
	effective: ContentCaptureSettings;
};

/** The organisation's setting and what applies in each of its environments. */
export async function captureView(organisationId: string, environments: { databaseConfigId: string; name: string; projectName?: string | null }[]) {
	const [organisation, overrides] = await Promise.all([getOrganisationCapture(organisationId), environmentCaptureOverrides(environments.map((e) => e.databaseConfigId))]);
	return {
		organisation,
		environments: environments.map((e): CaptureEnvironmentView => {
			const override = overrides.get(e.databaseConfigId) ?? {};
			return { databaseConfigId: e.databaseConfigId, name: e.name, projectName: e.projectName ?? null, override, effective: effectiveCapture(organisation, override) };
		}),
	};
}
