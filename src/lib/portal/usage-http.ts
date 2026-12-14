import getMessage from "@/constants/messages";
import { writeAuditEvent, type AuditOutcome } from "@/lib/audit/record";
import { portalJson } from "@/lib/portal/http";
import type { ReceiveRefusal } from "@/lib/portal/usage";

// SHIELD: usage reporting, portal side — how a refused report or statement
// is answered, and the audit records for pinning and refusals. A refusal
// carries a short `code` the install acts on (key_required: send the key
// again) and a message for people; never what was in the token.

const STATUS: Record<ReceiveRefusal, number> = {
	malformed: 400,
	unknown_deployment: 404,
	key_required: 400,
	key_mismatch: 409,
	bad_signature: 401,
	future_month: 400,
};

export type UsageRefusalCode = ReceiveRefusal | "too_large" | "rate_limited" | "failed";

export function usageRefusal(reason: UsageRefusalCode): Response {
	const status = reason === "too_large" ? 413 : reason === "rate_limited" ? 429 : reason === "failed" ? 500 : STATUS[reason];
	return portalJson({ err: getMessage().PORTAL_USAGE_REFUSED(reason), code: reason }, status);
}

/**
 * A usage record by no signed-in person (a daily report) or by a portal
 * person (an upload). Ids, months and reason codes only. Never throws.
 */
export async function auditUsage(
	request: Request,
	record: { action: string; outcome: AuditOutcome; customerId?: string; deploymentRowId?: string; metadata?: Record<string, unknown> },
	actor: { actorType: "system" | "portal_user"; actorId?: string; actorEmail?: string } = { actorType: "system" }
): Promise<void> {
	await writeAuditEvent(
		{
			category: "change",
			action: record.action,
			outcome: record.outcome,
			targetType: "portal_deployment",
			targetId: record.deploymentRowId,
			metadata: { portalCustomerId: record.customerId, ...record.metadata },
		},
		actor,
		request
	).catch(() => undefined);
}

/** The request body as text, or null when it is longer than `max` characters. */
export async function boundedText(request: Request, max: number): Promise<string | null> {
	const declared = Number(request.headers.get("content-length") || "0");
	if (Number.isFinite(declared) && declared > max) return null;
	const text = await request.text().catch(() => "");
	return text.length > max ? null : text;
}
