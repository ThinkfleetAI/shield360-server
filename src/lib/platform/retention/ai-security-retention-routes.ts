import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import prisma from "@/lib/prisma";
import type { Principal } from "@/lib/rbac/permissions";
import { effectiveAiSecurityRetentionDays, overrideAllowed, parseAiSecurityRetention } from "@/lib/platform/retention/ai-security-retention";
import {
	environmentAiSecurityOverrides,
	getOrganisationAiSecurityRetention,
	queueAiSecurityPurges,
	saveEnvironmentAiSecurityRetention,
	saveOrganisationAiSecurityRetention,
} from "@/lib/platform/retention/ai-security-retention-store";
import { RetentionRouteError, retentionView } from "@/lib/platform/retention/routes";

// SHIELD: data retention — changing how long AI app security findings are
// kept, for the organisation or one environment. Audited with the period
// before and after; an environment whose period got shorter gets a purge
// queued (and audited when it runs). Checks the organisation role alone,
// like the rest of data retention (the routes wrap these in
// withRouteAccess("data_retention.manage", …, { organisationWide: true })).

const ENV_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Sets the organisation's period ({ days } of the options, or null for the default). */
export async function updateOrganisationAiSecurityRetention(principal: Principal, organisationId: string, body: unknown) {
	const m = getMessage();
	const parsed = parseAiSecurityRetention(body);
	if (!parsed.ok) throw new RetentionRouteError(m.AI_SECURITY_RETENTION_INVALID, 400);
	const configs = await prisma.databaseConfig.findMany({ where: { project: { organisationId } }, select: { id: true } });
	const ids = configs.map((c) => c.id);
	const [beforeOrg, overrides] = await Promise.all([getOrganisationAiSecurityRetention(organisationId), environmentAiSecurityOverrides(ids)]);
	const changes = ids.map((id) => ({
		databaseConfigId: id,
		beforeDays: effectiveAiSecurityRetentionDays(beforeOrg, overrides.get(id) ?? null),
		afterDays: effectiveAiSecurityRetentionDays(parsed.days, overrides.get(id) ?? null),
	}));
	const saved = await saveOrganisationAiSecurityRetention(organisationId, parsed.days, principal.userId);
	const purges = await queueAiSecurityPurges(changes, principal.userId);
	if (beforeOrg !== saved) {
		await recordAuditEvent({
			action: "data_retention.ai_security.update",
			category: "change",
			targetType: "data_retention_policy",
			targetId: organisationId,
			metadata: { before: { days: beforeOrg, effective: effectiveAiSecurityRetentionDays(beforeOrg) }, after: { days: saved, effective: effectiveAiSecurityRetentionDays(saved) }, purgesQueued: purges },
		}).catch(() => undefined);
	}
	return { ...(await retentionView(principal, organisationId)), purgesQueued: purges };
}

/** Sets one environment's shorter period, or clears it ({ days: null }). */
export async function updateEnvironmentAiSecurityRetention(principal: Principal, organisationId: string, databaseConfigId: string, body: unknown) {
	const m = getMessage();
	if (typeof databaseConfigId !== "string" || !ENV_ID.test(databaseConfigId)) throw new RetentionRouteError(m.DATA_RETENTION_ENVIRONMENT_NOT_FOUND, 404);
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
	if (config?.project?.organisationId !== organisationId) throw new RetentionRouteError(m.DATA_RETENTION_ENVIRONMENT_NOT_FOUND, 404);
	const parsed = parseAiSecurityRetention(body);
	if (!parsed.ok) throw new RetentionRouteError(m.AI_SECURITY_RETENTION_INVALID, 400);
	const organisationDays = await getOrganisationAiSecurityRetention(organisationId);
	if (!overrideAllowed(organisationDays, parsed.days)) throw new RetentionRouteError(m.AI_SECURITY_RETENTION_OVERRIDE_WIDENS, 400);
	const beforeOverride = (await environmentAiSecurityOverrides([databaseConfigId])).get(databaseConfigId) ?? null;
	const beforeDays = effectiveAiSecurityRetentionDays(organisationDays, beforeOverride);
	const saved = await saveEnvironmentAiSecurityRetention(databaseConfigId, parsed.days, principal.userId);
	const afterDays = effectiveAiSecurityRetentionDays(organisationDays, saved);
	const purges = await queueAiSecurityPurges([{ databaseConfigId, beforeDays, afterDays }], principal.userId);
	if (beforeOverride !== saved) {
		await recordAuditEvent({
			action: "data_retention.ai_security.override.update",
			category: "change",
			targetType: "data_retention_override",
			targetId: databaseConfigId,
			metadata: { tenantId: databaseConfigId, before: { days: beforeOverride, effective: beforeDays }, after: { days: saved, effective: afterDays }, purgesQueued: purges },
		}).catch(() => undefined);
	}
	return { ...(await retentionView(principal, organisationId)), purgesQueued: purges };
}
