import getMessage from "@/constants/messages";
import { NO_STORE, responseCaller, type ResponseCaller } from "@/lib/platform/response-rules/http";

// SHIELD: security automation — what every Playbooks, Threat intel and Risk
// route does after its permission wrapper. The environment is the caller's
// current one (responseCaller: never named by the request, refused when it
// belongs to another organisation). What the caller may do here:
//
//   read      policies.read (the routes' wrapper)
//   manage    policies.manage: playbooks, feeds, indicators
//   approve   policies.approve: the approver of change control; decides a
//             playbook's approval step and the "allow automatic containment"
//             setting
//   addresses whether full client addresses may be shown (canSeeClientIps)
//
// An auditor reads only.

export const READ_ACCESS = "policies.read";
export const MANAGE_ACCESS = "policies.manage";
export const APPROVE_ACCESS = "policies.approve";

export type SecurityCaller = ResponseCaller & { canManage: boolean; canApprove: boolean; canSeeAddresses: boolean; email: string | null };

export async function securityCaller(request: Request, need?: "manage" | "approve"): Promise<[Response, null] | [null, SecurityCaller]> {
	const [denied, caller] = await responseCaller(request);
	if (denied) return [denied, null];
	const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request);
	if (!principal) return [Response.json({ err: getMessage().UNAUTHORIZED_USER }, { status: 401, headers: NO_STORE }), null];
	const auditor = !!principal.auditor;
	const canManage = !auditor && allows(principal.permissions, MANAGE_ACCESS);
	const canApprove = !auditor && allows(principal.permissions, APPROVE_ACCESS);
	if (need === "manage" && !canManage) return [Response.json({ err: getMessage().PB_MANAGE_FORBIDDEN }, { status: 403, headers: NO_STORE }), null];
	if (need === "approve" && !canApprove) return [Response.json({ err: getMessage().PB_APPROVE_FORBIDDEN }, { status: 403, headers: NO_STORE }), null];
	const { canSeeClientIps } = await import("@/lib/platform/edge/block-address");
	const canSeeAddresses = await canSeeClientIps(request).catch(() => false);
	const user = await import("@/lib/prisma").then(({ default: prisma }) => prisma.user.findUnique({ where: { id: caller.userId }, select: { email: true } })).catch(() => null);
	return [null, { ...caller, canManage, canApprove, canSeeAddresses, email: user?.email ?? null }];
}

export function badField(field: string, step?: number): Response {
	const m = getMessage();
	const what = m.PB_FIELD_LABELS[field] ?? field;
	return Response.json({ err: step ? m.PB_INVALID_STEP(step, what) : m.PB_INVALID_FIELD(what), field, ...(step ? { step } : {}) }, { status: 400, headers: NO_STORE });
}

export const notFound = () => Response.json({ err: getMessage().PB_NOT_FOUND }, { status: 404, headers: NO_STORE });
