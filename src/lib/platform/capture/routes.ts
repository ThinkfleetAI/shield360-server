import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import prisma from "@/lib/prisma";
import { allowsOrganisationWide, type Principal } from "@/lib/rbac/permissions";
import { deleteCapturedCredentials } from "@/lib/platform/capture/credentials";
import {
	type CaptureKey,
	type ContentCaptureOverride,
	type ContentCaptureSettings,
	effectiveCapture,
	parseContentCapture,
	storesCredentials,
	validateCaptureOverride,
	widenedCaptureKeys,
	widensCredentials,
} from "@/lib/platform/capture/model";
import { queueCapturePurges } from "@/lib/platform/capture/purge";
import { environmentCaptureOverrides, getOrganisationCapture, resetCapturePolicyCache, saveEnvironmentCapture, saveOrganisationCapture } from "@/lib/platform/capture/store";
import { RetentionRouteError, retentionView } from "@/lib/platform/retention/routes";

// SHIELD: content capture — changing "Request and response contents" for the
// organisation or one environment (Settings → Data retention).
//
//   PUT /api/data-retention/content-capture                     the organisation's setting
//   PUT /api/data-retention/environments/{id}/content-capture   one environment's narrower one
//
// Both need data_retention.manage on the organisation role (the routes wrap
// these in withRouteAccess(…, { organisationWide: true })). On top of that:
//   - capturing or keeping more than before needs `confirm: true`; without it
//     the answer is 409 with what would widen, which the screen shows;
//   - starting to keep credentials, or keeping them from more requests or for
//     longer, needs "Store captured credentials"
//     (data_retention.keep_credentials), which the Administrator role does not
//     have: the owner, or a role given it.
// Turning credential storage off deletes the environment's stored credentials
// at once; turning capture off queues the deletion of its captured contents.
// Every change is audited with the setting before and after; never contents.

export const KEEP_CREDENTIALS = "data_retention.keep_credentials";
const ENV_ID = /^[A-Za-z0-9_-]{1,64}$/;

function changedKeys(before: ContentCaptureSettings, after: ContentCaptureSettings): CaptureKey[] {
	return (Object.keys(after) as CaptureKey[]).filter((k) => before[k] !== after[k]);
}

function gate(principal: Principal, before: ContentCaptureSettings, after: ContentCaptureSettings, confirm: unknown): CaptureKey[] {
	const m = getMessage();
	if (widensCredentials(before, after) && !allowsOrganisationWide(principal, KEEP_CREDENTIALS)) {
		throw new RetentionRouteError(m.CONTENT_CAPTURE_KEEP_CREDENTIALS_FORBIDDEN, 403);
	}
	const widened = widenedCaptureKeys(before, after);
	if (widened.length && confirm !== true) throw new RetentionRouteError(m.CONTENT_CAPTURE_CONFIRM_REQUIRED, 409, { confirm: widened });
	return widened;
}

/** What a change to these environments' effective settings sets off: credential deletion and content purges. */
async function applyNarrowing(changes: { databaseConfigId: string; before: ContentCaptureSettings; after: ContentCaptureSettings }[], userId: string) {
	const stopCredentials = changes.filter((c) => storesCredentials(c.before) && !storesCredentials(c.after)).map((c) => c.databaseConfigId);
	const shorter = changes.filter((c) => storesCredentials(c.after) && c.after.credentialDays < c.before.credentialDays);
	const stopCapture = changes.filter((c) => c.before.mode !== "off" && c.after.mode === "off").map((c) => c.databaseConfigId);
	let credentialsDeleted = await deleteCapturedCredentials(stopCredentials);
	for (const c of shorter) {
		const { count } = await prisma.capturedCredential.deleteMany({ where: { databaseConfigId: c.databaseConfigId, lastSeenAt: { lt: new Date(Date.now() - c.after.credentialDays * 86_400_000) } } });
		credentialsDeleted += count;
	}
	const purgesQueued = await queueCapturePurges(stopCapture, userId);
	return { credentialsDeleted, purgesQueued };
}

/** Replaces the organisation's setting ({ settings?, confirm? }; keys left out keep their value). */
export async function updateOrganisationCapture(principal: Principal, organisationId: string, body: unknown) {
	const m = getMessage();
	const input = (body && typeof body === "object" && !Array.isArray(body) ? body : null) as Record<string, unknown> | null;
	if (!input) throw new RetentionRouteError(m.CONTENT_CAPTURE_INVALID, 400);
	const before = await getOrganisationCapture(organisationId);
	const parsed = parseContentCapture(input.settings ?? input, before);
	if (!parsed.ok) throw new RetentionRouteError(m.CONTENT_CAPTURE_INVALID, 400);
	const widened = gate(principal, before, parsed.value, input.confirm);
	const configs = await prisma.databaseConfig.findMany({ where: { project: { organisationId } }, select: { id: true } });
	const ids = configs.map((c) => c.id);
	const overrides = await environmentCaptureOverrides(ids);
	const saved = await saveOrganisationCapture(organisationId, parsed.value, principal.userId);
	resetCapturePolicyCache();
	const effects = await applyNarrowing(
		ids.map((id) => ({ databaseConfigId: id, before: effectiveCapture(before, overrides.get(id)), after: effectiveCapture(saved, overrides.get(id)) })),
		principal.userId
	);
	const changed = changedKeys(before, saved);
	if (changed.length) {
		await recordAuditEvent({
			action: "data_retention.content_capture.update",
			category: "change",
			targetType: "data_retention_policy",
			targetId: organisationId,
			metadata: { changed, before, after: saved, confirmed: widened.length > 0, ...effects },
		}).catch(() => undefined);
	}
	return { ...(await retentionView(principal, organisationId)), ...effects };
}

/** Replaces one environment's override ({ override?, confirm? }; null or absent keys follow the organisation). */
export async function updateEnvironmentCapture(principal: Principal, organisationId: string, databaseConfigId: string, body: unknown) {
	const m = getMessage();
	if (typeof databaseConfigId !== "string" || !ENV_ID.test(databaseConfigId)) throw new RetentionRouteError(m.DATA_RETENTION_ENVIRONMENT_NOT_FOUND, 404);
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
	if (config?.project?.organisationId !== organisationId) throw new RetentionRouteError(m.DATA_RETENTION_ENVIRONMENT_NOT_FOUND, 404);
	const input = (body && typeof body === "object" && !Array.isArray(body) ? body : null) as Record<string, unknown> | null;
	const organisation = await getOrganisationCapture(organisationId);
	const result = validateCaptureOverride(input ? (input.override ?? input) : input, organisation);
	if (!result.ok) throw new RetentionRouteError(result.reason === "widens" ? m.CONTENT_CAPTURE_OVERRIDE_WIDENS : m.CONTENT_CAPTURE_INVALID, 400);
	const previous: ContentCaptureOverride = (await environmentCaptureOverrides([databaseConfigId])).get(databaseConfigId) ?? {};
	const before = effectiveCapture(organisation, previous);
	const after = effectiveCapture(organisation, result.value);
	// Clearing a narrower override widens this environment back to the organisation's setting.
	const widened = gate(principal, before, after, input?.confirm);
	const saved = await saveEnvironmentCapture(databaseConfigId, result.value, principal.userId);
	const effects = await applyNarrowing([{ databaseConfigId, before, after: effectiveCapture(organisation, saved) }], principal.userId);
	if (JSON.stringify(previous) !== JSON.stringify(saved)) {
		await recordAuditEvent({
			action: "data_retention.content_capture.override.update",
			category: "change",
			targetType: "data_retention_override",
			targetId: databaseConfigId,
			metadata: { tenantId: databaseConfigId, before: { override: previous, effective: before }, after: { override: saved, effective: after }, confirmed: widened.length > 0, ...effects },
		}).catch(() => undefined);
	}
	return { ...(await retentionView(principal, organisationId)), ...effects };
}
