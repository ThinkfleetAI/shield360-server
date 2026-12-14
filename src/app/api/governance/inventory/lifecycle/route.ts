import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import prisma from "@/lib/prisma";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { saveRecord } from "@/lib/platform/governance/inventory/records";
import { LIFECYCLE_ACTIONS, isFingerprint, toView, type LifecycleAction } from "@/lib/platform/governance/inventory/lifecycle/model";
import { acceptChange, getAssetLifecycle, retireAsset, type ActionRefusal } from "@/lib/platform/governance/inventory/lifecycle/store";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: inventory lifecycle.
//
// GET  /api/governance/inventory/lifecycle?key=…  one asset's lifecycle: its
//      state, the accepted baseline and what was last observed (with the
//      difference), and its history. Names no people or machines.
// POST /api/governance/inventory/lifecycle        { key, action, fingerprint? }
//      accept  — a pending or changed asset: what was last observed becomes
//                the baseline. `fingerprint` is the current fingerprint the
//                reviewer saw; if the asset changed again since, 409.
//      retire  — a vanished (or unknown) asset is acknowledged as gone; its
//                register status becomes retired.
//
// Both act on the caller's own database config; a config id in the request
// is ignored.

async function reviewedAt(databaseConfigId: string, key: string): Promise<boolean> {
	const row = await prisma.aiInventoryRecord.findUnique({ where: { databaseConfigId_assetKey: { databaseConfigId, assetKey: key } }, select: { reviewedAt: true } });
	return !!row?.reviewedAt;
}

async function GETHandler(request: Request) {
	const m = getMessage();
	const key = new URL(request.url).searchParams.get("key");
	if (!isAssetKey(key)) return Response.json({ err: m.INVENTORY_INVALID_KEY }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const { lifecycle, timeline } = await getAssetLifecycle(tenantId, key, await reviewedAt(tenantId, key));
		const principal = await currentPrincipal(request);
		// Whether to offer the actions. The POST checks the permission itself.
		const canManage = !!principal && !principal.auditor && allows(principal.permissions, "inventory.manage");
		return Response.json({ data: { key, lifecycle, timeline, canManage } });
	} catch (err) {
		consoleLog(`AI inventory lifecycle could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

type ActionBody = { key: string; action: LifecycleAction; fingerprint: string | null };

function parseAction(body: unknown): [string | null, ActionBody | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const input = body as Record<string, unknown>;
	if (!isAssetKey(input.key)) return [m.INVENTORY_INVALID_KEY, null];
	if (typeof input.action !== "string" || !(LIFECYCLE_ACTIONS as readonly string[]).includes(input.action)) return [m.INVENTORY_LIFECYCLE_INVALID_ACTION, null];
	const action = input.action as LifecycleAction;
	if (action === "accept" && !isFingerprint(input.fingerprint)) return [m.INVENTORY_LIFECYCLE_INVALID_FINGERPRINT, null];
	return [null, { key: input.key, action, fingerprint: action === "accept" ? (input.fingerprint as string) : null }];
}

function refusal(reason: ActionRefusal) {
	const m = getMessage();
	if (reason === "not_found") return Response.json({ err: m.INVENTORY_LIFECYCLE_NOT_TRACKED }, { status: 404 });
	if (reason === "stale") return Response.json({ err: m.INVENTORY_LIFECYCLE_STALE }, { status: 409 });
	return Response.json({ err: m.INVENTORY_LIFECYCLE_WRONG_STATE }, { status: 409 });
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, body] = parseAction(parsed.data);
	if (parseErr || !body) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const { databaseConfigId, userId } = session;

	try {
		const [reason, result] =
			body.action === "accept"
				? await acceptChange(databaseConfigId, body.key, body.fingerprint as string, userId)
				: await retireAsset(databaseConfigId, body.key, userId);
		if (reason || !result) return refusal(reason ?? "not_found");
		// The register says so too: a retired asset needs no review.
		if (body.action === "retire") await saveRecord(databaseConfigId, body.key, { statusOverride: "retired", decisionExpiresAt: null }, userId);
		// States and fingerprints only: attribute values may name endpoints and keys.
		await recordAuditEvent({
			action: "inventory.asset.lifecycle",
			category: "change",
			targetType: "ai_inventory_asset",
			targetId: body.key,
			metadata: {
				tenantId: databaseConfigId,
				lifecycleAction: body.action,
				previousState: result.before.state,
				state: result.after.state,
				previousBaseline: result.before.baselineFingerprint,
				baseline: result.after.baselineFingerprint,
			},
		});
		const reviewed = await reviewedAt(databaseConfigId, body.key);
		return Response.json({ data: { key: body.key, lifecycle: toView(result.after, reviewed) } });
	} catch (err) {
		consoleLog(`AI inventory lifecycle action failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({
			action: "inventory.asset.lifecycle",
			category: "change",
			targetType: "ai_inventory_asset",
			targetId: body.key,
			metadata: { tenantId: databaseConfigId, lifecycleAction: body.action, outcome: "error" },
		}).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("inventory.manage", POSTHandler, { requireDbConfig: true });
