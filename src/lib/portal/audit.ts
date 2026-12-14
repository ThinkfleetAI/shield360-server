import { writeAuditEvent, type AuditOutcome } from "@/lib/audit/record";
import type { PortalPrincipal } from "@/lib/portal/session";

// SHIELD: customer portal — audit records for what happens in the portal.
//
// The actor is the portal person ("portal_user"), never a SaaS user, and the
// record belongs to no organisation: these are Shield360's own records of its
// customers. Metadata goes through safeMetadata (record.ts) and is built here
// from ids and names only — never a password, a token, an emailed link, a
// licence string or a registry credential.

export type PortalAuditRecord = {
	action: string;
	outcome?: AuditOutcome;
	targetType?: string;
	targetId?: string;
	metadata?: Record<string, unknown>;
};

/** Records a portal action by a signed-in portal person. Never throws. */
export async function auditPortal(request: Request | undefined, principal: PortalPrincipal, record: PortalAuditRecord): Promise<void> {
	await writeAuditEvent(
		{
			category: "change",
			action: record.action,
			outcome: record.outcome ?? "success",
			targetType: record.targetType,
			targetId: record.targetId,
			metadata: { portalCustomerId: principal.customer.id, portalCustomer: principal.customer.slug, ...record.metadata },
		},
		{ actorType: "portal_user", actorId: principal.user.id, actorEmail: principal.user.email },
		request
	).catch(() => undefined);
}

/** A super admin's change to portal records (Settings → Super admin). The actor is the signed-in SaaS user. */
export async function auditPortalAdmin(request: Request, record: PortalAuditRecord): Promise<void> {
	const { resolveActor } = await import("@/lib/audit/record");
	const actor = await resolveActor(request).catch(() => null);
	if (!actor) return;
	await writeAuditEvent(
		{
			category: "change",
			action: record.action,
			outcome: record.outcome ?? "success",
			targetType: record.targetType,
			targetId: record.targetId,
			metadata: { source: "platform_admin", ...record.metadata },
		},
		actor,
		request
	).catch(() => undefined);
}

/** Sign-in events, where there may be no principal yet: the person is named by id when known. */
export async function auditPortalAuth(
	request: Request | undefined,
	action: string,
	outcome: AuditOutcome,
	who: { userId?: string; email?: string; customerId?: string } = {},
	/** SHIELD: portal SSO — ids and reason codes only (method, refusal reason). */
	extra: Record<string, string> = {}
): Promise<void> {
	await writeAuditEvent(
		{
			category: "auth",
			action,
			outcome,
			targetType: "portal_user",
			targetId: who.userId,
			metadata: { ...extra, portalCustomerId: who.customerId },
		},
		{ actorType: "portal_user", actorId: who.userId, actorEmail: who.email },
		request
	).catch(() => undefined);
}
