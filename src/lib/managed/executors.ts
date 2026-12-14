import { allows, type Principal } from "@/lib/rbac/permissions";
import type { ActionParams } from "@/lib/managed/actions-policy";
import type { Environment } from "@/lib/platform/response-rules/store";

// SHIELD: managed tiers — running an approved action, and undoing it, through
// the code path the console already uses for each one. Nothing here writes a
// setting directly:
//
//   block_address    blockEdgeAddress / unblockEdgeAddress
//                    (platform/edge/block-address.ts: "Block this IP", a new
//                    version of the rule set's Edge deny list rule)
//   virtual_patch    applyProtect mode "block" / mode "off"
//                    (security/patch-feed/protect-store.ts: the Known CVEs
//                    "Protect" flow; Edge through the rules engine's save with
//                    its guardrails and change control, SDK through the RASP
//                    settings; "off" only undoes what that flow switched on)
//   route_waf_block  setEdgeRouteMode "block" / the mode that was there
//                    (platform/edge/route-mode.ts)
//   revoke_device    revokeDevice (platform/edge/device-registry.ts); undone
//                    by clearing the revocation this action made, and only
//                    that one
//
// It always runs as a customer admin — the approver, or whoever pre-approved
// the playbook — resolved in the action's environment, who must hold the
// permission the console's own route asks for (EXECUTOR_PERMISSIONS). An
// action that changed nothing (the address was already blocked) records that
// undoing it changes nothing either, so undo never removes what somebody else
// put there.

export type ExecContext = {
	env: Environment;
	/** The customer admin it runs as. */
	asUserId: string;
	principal: Principal;
	now: Date;
	/** A comment for change control: which managed action this is. */
	comment: string;
	/** The request it runs in, when there is one (for the plan's app limit). */
	request?: Request;
};

export type UndoRecord =
	| { kind: "block_address"; address: string; changed: boolean }
	| { kind: "virtual_patch"; advisory: string; asset: string; layer: "edge" | "sdk"; changed: boolean }
	| { kind: "route_waf_block"; route: string; before: string | null; changed: boolean }
	| { kind: "revoke_device"; kid: string; revokedAt: string | null; changed: boolean };

export type ExecOutcome = { ok: true; changed: boolean; undo: UndoRecord } | { ok: false; reason: string };
export type UndoOutcome = { ok: true; changed: boolean } | { ok: false; reason: string };

/** The permissions the console's own route for each action asks for. */
export const EXECUTOR_PERMISSIONS: Record<ActionParams["kind"], string[]> = {
	block_address: ["collector.manage"],
	virtual_patch: ["policies.manage"],
	route_waf_block: ["collector.manage"],
	revoke_device: ["collector.manage"],
};

/** What the acting admin lacks for this action, or null. A virtual patch at Edge also needs collector.manage (the rules engine's save). */
export function missingPermission(principal: Pick<Principal, "permissions">, params: ActionParams): string | null {
	const needed = [...EXECUTOR_PERMISSIONS[params.kind], ...(params.kind === "virtual_patch" && params.layer === "edge" ? ["collector.manage"] : [])];
	return needed.find((key) => !allows(principal.permissions, key)) ?? null;
}

/** The customer admin as they are in the action's environment, or null when they no longer belong there. */
export async function actingPrincipal(userId: string, databaseConfigId: string): Promise<Principal | null> {
	const { principalForBoundConfig } = await import("@/lib/rbac/permissions");
	return principalForBoundConfig("user", userId, databaseConfigId);
}

async function rulesCallerFor(ctx: ExecContext) {
	const { EDGE_MANAGE, RASP_MANAGE, RASP_READ } = await import("@/lib/security/rules/http");
	const canManageThreshold = allows(ctx.principal.permissions, EDGE_MANAGE);
	return {
		env: ctx.env,
		userId: ctx.asUserId,
		organisationId: ctx.env.organisationId,
		callerAddress: null,
		principal: ctx.principal,
		canManageThreshold,
		canManage: canManageThreshold && allows(ctx.principal.permissions, RASP_MANAGE),
		canReadRasp: allows(ctx.principal.permissions, RASP_READ),
	};
}

/** A response the protect flow answered with, as a reason: change control's freeze, comment or approval, a guardrail. */
async function reasonOf(response: Response): Promise<string> {
	const body = (await response.json().catch(() => null)) as { code?: string } | null;
	if (response.status === 202) return "change_approval";
	if (response.status === 423) return "change_freeze";
	return body?.code ? String(body.code).slice(0, 64) : `status_${response.status}`;
}

async function protect(ctx: ExecContext, p: { advisory: string; asset: string; layer: "edge" | "sdk" }, mode: "block" | "off"): Promise<{ ok: true; changed: boolean } | { ok: false; reason: string }> {
	if (p.layer === "sdk") {
		// The RASP settings write gets the freeze and comment check the protect route gives it.
		const { checkChange } = await import("@/lib/platform/change-control/settings");
		const [stopped] = await checkChange(ctx.env.organisationId, ctx.asUserId, ctx.comment);
		if (stopped) return { ok: false, reason: await reasonOf(stopped) };
		if (mode === "block" && ctx.request) {
			const { refuseUnprotectedApp } = await import("@/lib/billing/app-protection");
			const limited = await refuseUnprotectedApp(ctx.request, ctx.env.organisationId, p.asset);
			if (limited) return { ok: false, reason: "app_limit" };
		}
	}
	const { applyProtect } = await import("@/lib/security/patch-feed/protect-store");
	const outcome = await applyProtect(
		{ databaseConfigId: ctx.env.databaseConfigId, projectId: ctx.env.projectId, userId: ctx.asUserId, rulesCaller: p.layer === "edge" ? await rulesCallerFor(ctx) : null },
		// The approval is the confirmation a block needs.
		{ advisory: p.advisory, asset: p.asset, layer: p.layer, mode, confirmBlock: true, comment: ctx.comment },
		ctx.now
	);
	switch (outcome.kind) {
		case "done":
			return { ok: true, changed: outcome.changed };
		case "response":
			return { ok: false, reason: await reasonOf(outcome.response) };
		case "refused":
			return { ok: false, reason: outcome.reason };
		case "not_affected":
			return { ok: false, reason: "not_affected" };
		default:
			return { ok: false, reason: "unavailable" };
	}
}

/** Runs one action. The caller has checked the request, the approval and missingPermission. */
export async function executeAction(ctx: ExecContext, params: ActionParams): Promise<ExecOutcome> {
	const dbId = ctx.env.databaseConfigId;
	if (params.kind === "block_address") {
		const { blockEdgeAddress } = await import("@/lib/platform/edge/block-address");
		const result = await blockEdgeAddress(dbId, ctx.asUserId, params.address);
		if (!result.ok) return { ok: false, reason: result.reason };
		return { ok: true, changed: result.changed, undo: { kind: "block_address", address: result.address, changed: result.changed } };
	}
	if (params.kind === "virtual_patch") {
		const result = await protect(ctx, params, "block");
		if (!result.ok) return result;
		return { ok: true, changed: result.changed, undo: { kind: "virtual_patch", advisory: params.advisory, asset: params.asset, layer: params.layer, changed: result.changed } };
	}
	if (params.kind === "route_waf_block") {
		const { setEdgeRouteMode } = await import("@/lib/platform/edge/route-mode");
		const result = await setEdgeRouteMode(dbId, ctx.asUserId, params.route, "block");
		if (!result.ok) return { ok: false, reason: result.reason };
		return { ok: true, changed: result.changed, undo: { kind: "route_waf_block", route: params.route, before: result.before, changed: result.changed } };
	}
	const prisma = (await import("@/lib/prisma")).default;
	const before = await prisma.edgeDevice.findFirst({ where: { id: params.kid, databaseConfigId: dbId }, select: { revokedAt: true } });
	if (!before) return { ok: false, reason: "not_found" };
	const { revokeDevice } = await import("@/lib/platform/edge/device-registry");
	if (!(await revokeDevice(dbId, params.kid, ctx.now))) return { ok: false, reason: "not_found" };
	const changed = !before.revokedAt;
	return { ok: true, changed, undo: { kind: "revoke_device", kid: params.kid, revokedAt: changed ? ctx.now.toISOString() : null, changed } };
}

/** Reads a stored undo record; null when it is not one. */
export function undoRecordOf(value: unknown): UndoRecord | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const u = value as Record<string, unknown>;
	const changed = u.changed === true;
	if (u.kind === "block_address" && typeof u.address === "string") return { kind: "block_address", address: u.address, changed };
	if (u.kind === "virtual_patch" && typeof u.advisory === "string" && typeof u.asset === "string" && (u.layer === "edge" || u.layer === "sdk")) {
		return { kind: "virtual_patch", advisory: u.advisory, asset: u.asset, layer: u.layer, changed };
	}
	if (u.kind === "route_waf_block" && typeof u.route === "string") return { kind: "route_waf_block", route: u.route, before: typeof u.before === "string" ? u.before : null, changed };
	if (u.kind === "revoke_device" && typeof u.kid === "string") return { kind: "revoke_device", kid: u.kid, revokedAt: typeof u.revokedAt === "string" ? u.revokedAt : null, changed };
	return null;
}

/** Undoes what an action did, and nothing it did not do. */
export async function undoAction(ctx: ExecContext, undo: UndoRecord): Promise<UndoOutcome> {
	if (!undo.changed) return { ok: true, changed: false };
	const dbId = ctx.env.databaseConfigId;
	if (undo.kind === "block_address") {
		const { unblockEdgeAddress } = await import("@/lib/platform/edge/block-address");
		const result = await unblockEdgeAddress(dbId, ctx.asUserId, undo.address);
		return result.ok ? { ok: true, changed: result.changed } : { ok: false, reason: result.reason };
	}
	if (undo.kind === "virtual_patch") return protect(ctx, undo, "off");
	if (undo.kind === "route_waf_block") {
		const { EDGE_WAF_MODES } = await import("@/lib/platform/edge/waf-settings");
		const before = undo.before && (EDGE_WAF_MODES as readonly string[]).includes(undo.before) ? undo.before : null;
		const { setEdgeRouteMode } = await import("@/lib/platform/edge/route-mode");
		const result = await setEdgeRouteMode(dbId, ctx.asUserId, undo.route, before as never);
		return result.ok ? { ok: true, changed: result.changed } : { ok: false, reason: result.reason };
	}
	if (!undo.revokedAt) return { ok: true, changed: false };
	const prisma = (await import("@/lib/prisma")).default;
	// Only the revocation this action made; a device revoked again since stays revoked.
	const { count } = await prisma.edgeDevice.updateMany({ where: { id: undo.kid, databaseConfigId: dbId, revokedAt: new Date(undo.revokedAt) }, data: { revokedAt: null } });
	return { ok: true, changed: count > 0 };
}
