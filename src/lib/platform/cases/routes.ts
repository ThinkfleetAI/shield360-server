// SHIELD: security cases — what every case and review route shares: the
// caller's flags (which forms to offer; every change checks its own
// permission on the server), audit records without free text, and failures
// logged without request content.

import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import type { CaseFlags } from "./types";

export const CASE_ACCESS = {
	read: "cases.read",
	manage: "cases.manage",
	review: "cases.review",
	reveal: "cases.reveal",
	configure: "cases.configure",
} as const;

export async function caseFlags(request: Request): Promise<CaseFlags> {
	const principal = await currentPrincipal(request);
	const grants = principal?.permissions ?? new Set<string>();
	const has = (key: string) => !!principal && allows(grants, key);
	return {
		canManage: has(CASE_ACCESS.manage),
		canReview: has(CASE_ACCESS.review),
		canReveal: has(CASE_ACCESS.reveal),
		canConfigure: has(CASE_ACCESS.configure),
		canRaiseFinding: has("compliance.findings.manage"),
		canReadContent: has("traces.read"),
	};
}

/**
 * An audit record of a case or review step: ids, codes and dates only. Never
 * a title, description, comment, note or name — free text may name a person,
 * and the audit log outlives it.
 */
export async function auditCase(action: string, targetType: string, targetId: string | undefined, metadata: Record<string, string | number | boolean>): Promise<void> {
	await recordAuditEvent({ action, category: "change", targetType, targetId, metadata }).catch(() => undefined);
}

export function failed(what: string, err: unknown): Response {
	consoleLog(`${what}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
}
