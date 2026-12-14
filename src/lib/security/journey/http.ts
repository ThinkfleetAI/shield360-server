import getMessage from "@/constants/messages";
import { NO_STORE, responseCaller, type ResponseCaller } from "@/lib/platform/response-rules/http";
import { JOURNEY_MANAGE_ACCESS, JOURNEY_PROVIDER_COMMENT_ACCESS } from "./shared";

// SHIELD: security journey — what every journey route does after its
// permission wrapper (risk.read). The environment is the caller's current one
// (responseCaller: never named by the request, refused when it belongs to
// another organisation). What the caller may do:
//
//   read      risk.read (the wrapper): the organization's security people,
//             compliance, Auditors and a monitoring provider's staff.
//   manage    policies.manage: dismiss with a reason, restore, assign.
//   comment   those who manage, and a monitoring provider's staff member under
//             a current grant (the permission they report findings with).
//
// An Auditor reads only. A provider never manages, whatever they hold.

export type JourneyCaller = ResponseCaller & {
	canManage: boolean;
	canComment: boolean;
	/** The provider's key when the caller is its staff member under a current grant. */
	providerKey: string | null;
};

export async function journeyCaller(request: Request, need?: "manage" | "comment"): Promise<[Response, null] | [null, JourneyCaller]> {
	const m = getMessage();
	const [denied, caller] = await responseCaller(request);
	if (denied) return [denied, null];
	const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request);
	if (!principal) return [Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: NO_STORE }), null];
	const auditor = !!principal.auditor;
	const provider = principal.provider && !principal.provider.ended && principal.provider.key ? principal.provider.key : null;
	const isProvider = !!principal.provider;
	const canManage = !auditor && !isProvider && allows(principal.permissions, JOURNEY_MANAGE_ACCESS);
	const canComment = !auditor && (canManage || (!!provider && allows(principal.permissions, JOURNEY_PROVIDER_COMMENT_ACCESS)));
	if (need === "manage" && !canManage) return [Response.json({ err: m.SJ_MANAGE_FORBIDDEN }, { status: 403, headers: NO_STORE }), null];
	if (need === "comment" && !canComment) return [Response.json({ err: m.SJ_COMMENT_FORBIDDEN }, { status: 403, headers: NO_STORE }), null];
	return [null, { ...caller, canManage, canComment, providerKey: provider }];
}

export function journeyBadField(field: string): Response {
	const m = getMessage();
	return Response.json({ err: m.SJ_INVALID_FIELD(m.SJ_FIELD_LABELS[field] ?? field), field }, { status: 400, headers: NO_STORE });
}

export const journeyNotFound = () => Response.json({ err: getMessage().SJ_NOT_FOUND }, { status: 404, headers: NO_STORE });
