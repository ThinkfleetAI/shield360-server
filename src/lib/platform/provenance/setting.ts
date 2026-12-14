import prisma from "@/lib/prisma";
import { contentPolicyFor, resetContentPolicyCache } from "@/lib/platform/retention/store";
import { provenanceEnabled, resolveProvenanceSetting, type ProvenanceSettingSource } from "@/lib/platform/provenance/enabled";

// SHIELD: activity provenance — the organisation's setting, stored, and the
// one question readers ask: does this tenant (database config) record it?
// See enabled.ts for how the deployment's kill switch and the setting combine.

export type ProvenanceSettingState = {
	/** Whether the organisation records provenance now. */
	enabled: boolean;
	source: ProvenanceSettingSource;
	/** What an administrator chose; null when nobody has chosen (the default or the old deployment setting applies). */
	chosen: boolean | null;
	/** PROVENANCE_ENABLED=false: the deployment records for no organisation. */
	deploymentOff: boolean;
	/** An organisation that predates the setting and does not record: an administrator is asked to turn it on. */
	suggestEnable: boolean;
	updatedAt: string | null;
};

export async function getProvenanceSetting(organisationId: string): Promise<ProvenanceSettingState> {
	const row = await prisma.provenanceSetting.findUnique({ where: { organisationId }, select: { enabled: true, updatedAt: true } });
	return stateOf(row);
}

export function stateOf(row: { enabled: boolean | null; updatedAt?: Date | null } | null): ProvenanceSettingState {
	const { enabled, source } = resolveProvenanceSetting(row);
	return {
		enabled,
		source,
		chosen: row && typeof row.enabled === "boolean" ? row.enabled : null,
		deploymentOff: !provenanceEnabled(),
		suggestEnable: source === "legacy" && !enabled,
		updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
	};
}

/** Records the administrator's choice. The cached content policy is reset so this pod applies it at once. */
export async function saveProvenanceSetting(
	organisationId: string,
	enabled: boolean,
	userId: string
): Promise<{ before: ProvenanceSettingState; after: ProvenanceSettingState }> {
	const before = await getProvenanceSetting(organisationId);
	const row = await prisma.provenanceSetting.upsert({
		where: { organisationId },
		create: { organisationId, enabled, updatedByUserId: userId },
		update: { enabled, updatedByUserId: userId },
		select: { enabled: true, updatedAt: true },
	});
	resetContentPolicyCache();
	return { before, after: stateOf(row) };
}

/**
 * Whether new activity for this tenant is recorded: the deployment allows it
 * and the tenant's organisation records it. Read through the content policy
 * ingest already caches, so asking costs no extra query on a warm pod.
 */
export async function provenanceRecordingFor(tenantId: string): Promise<boolean> {
	if (!provenanceEnabled()) return false;
	const policy = await contentPolicyFor(tenantId);
	return policy.recordProvenance === true;
}

/** Parses `{ enabled: boolean }`. */
export function parseProvenanceSettingPatch(input: unknown): { enabled: boolean } | null {
	if (!input || typeof input !== "object" || Array.isArray(input)) return null;
	const enabled = (input as { enabled?: unknown }).enabled;
	return typeof enabled === "boolean" ? { enabled } : null;
}
