import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { profileView } from "@/lib/platform/governance/ai-systems";
import { badLink, defaultKind, linkOptions, refOf } from "@/lib/platform/governance/ai-systems/assets";
import { parseProfileUpdate, residualNeedsRationale } from "@/lib/platform/governance/ai-systems/input";
import { emptyProfile, loadProfile, methodologyForConfig, saveProfile } from "@/lib/platform/governance/ai-systems/store";
import { getInventory } from "@/lib/platform/governance/inventory";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AI system register — one asset's profile.
//
// GET /api/governance/ai-systems/profile?key=…
//   The asset's NAIC profile (an empty one when nothing is recorded yet),
//   its inherent risk tier with the reasons, the organisation's methodology,
//   and what it may link to: the environment's vendors and systems.
// PUT /api/governance/ai-systems/profile  { key, …fields }
//   Records profile fields and tiering answers for an asset of this
//   environment's inventory, discovered or registered by hand. A field left
//   out keeps its value.
//
// Both act on the caller's own database config; a config id in the request
// is ignored, and a key that is not in this environment is not found.

async function GETHandler(request: Request) {
	const m = getMessage();
	const key = new URL(request.url).searchParams.get("key");
	if (!isAssetKey(key)) return Response.json({ err: m.INVENTORY_INVALID_KEY }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const [inventory, stored, methodology] = await Promise.all([getInventory(tenantId), loadProfile(tenantId, key), methodologyForConfig(tenantId)]);
		const asset = inventory.assets.find((a) => a.key === key);
		if (!asset && !stored) return Response.json({ err: m.INVENTORY_ASSET_NOT_FOUND }, { status: 404 });
		const profile = profileView(stored ?? emptyProfile(key, defaultKind(asset?.type ?? "")), methodology);
		const principal = await currentPrincipal(request);
		// Whether to offer the form. The PUT checks the permission itself.
		const canManage = !!principal && !principal.auditor && allows(principal.permissions, "inventory.manage");
		return Response.json({ data: { asset: asset ? refOf(asset) : null, profile, recorded: !!stored, methodology, canManage, options: linkOptions(inventory) } });
	} catch (err) {
		consoleLog(`AI system profile could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, update] = parseProfileUpdate(parsed.data);
	if (parseErr || !update) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	try {
		const tenantId = session.databaseConfigId;
		const [inventory, stored, methodology] = await Promise.all([getInventory(tenantId), loadProfile(tenantId, update.key), methodologyForConfig(tenantId)]);
		const asset = inventory.assets.find((a) => a.key === update.key);
		if (!asset && !stored) return Response.json({ err: m.INVENTORY_ASSET_NOT_FOUND }, { status: 404 });
		const bad = badLink(inventory, update.patch);
		if (bad) return Response.json({ err: m.AI_SYSTEM_UNKNOWN_LINK(bad) }, { status: 400 });
		if (residualNeedsRationale(update.patch, stored)) return Response.json({ err: m.AI_SYSTEM_RESIDUAL_NEEDS_RATIONALE }, { status: 400 });

		const saved = await saveProfile(tenantId, update.key, update.patch, { kind: defaultKind(asset?.type ?? "") }, session.userId);
		const before = stored ? profileView(stored, methodology) : null;
		const after = profileView(saved.after, methodology);
		// Which fields changed and the resulting tiers; never the text typed.
		await recordAuditEvent({
			action: "ai_system.profile.update",
			category: "change",
			targetType: "ai_inventory_asset",
			targetId: update.key,
			metadata: {
				tenantId,
				changed: saved.changed,
				productionStatus: after.productionStatus,
				inherentRisk: after.inherent.tier,
				previousInherentRisk: before?.inherent.tier ?? null,
				reportedRisk: after.effectiveRisk,
				residualRisk: after.residualRisk,
				previousResidualRisk: before?.residualRisk ?? null,
			},
		});
		return Response.json({ data: { key: update.key, profile: after, changed: saved.changed } });
	} catch (err) {
		consoleLog(`AI system profile could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true });
export const PUT = withAudit(withRouteAccess("inventory.manage", PUTHandler, { requireDbConfig: true }));
