import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { getSystemRegister, profileView } from "@/lib/platform/governance/ai-systems";
import { badLink } from "@/lib/platform/governance/ai-systems/assets";
import { parseRegistration, residualNeedsRationale } from "@/lib/platform/governance/ai-systems/input";
import { methodologyForConfig, registerSystem } from "@/lib/platform/governance/ai-systems/store";
import { RISK_TIERS } from "@/lib/platform/governance/ai-systems/types";
import { getInventory } from "@/lib/platform/governance/inventory";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AI system register.
//
// GET  /api/governance/ai-systems?tier=high|moderate|low|untiered
//   Every AI system and model with a profile in the caller's environment:
//   its inventory name and type, the NAIC fields, and its inherent, reported
//   and residual risk tier with the reasons; and the organisation's risk
//   methodology. `tier` narrows to the tier reported.
// POST /api/governance/ai-systems  { kind: system|model, name, …profile fields }
//   Registers an AI system or model by hand: an inventory entry keyed
//   application:<slug> or model:<slug>, and its profile. 409 when that key
//   already has a profile. Registering never changes the approved-model list.
//
// Both act on the caller's own database config; a config id in the request
// is ignored.

async function GETHandler(request: Request) {
	const m = getMessage();
	const tier = new URL(request.url).searchParams.get("tier");
	if (tier !== null && tier !== "untiered" && !(RISK_TIERS as readonly string[]).includes(tier)) return Response.json({ err: m.INVENTORY_INVALID_FILTER("tier") }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const [register, inventory] = await Promise.all([getSystemRegister(tenantId), getInventory(tenantId)]);
		const assets = new Map(inventory.assets.map((a) => [a.key, a]));
		const systems = Array.from(register.profiles.values())
			.filter((p) => !tier || (p.effectiveRisk ?? "untiered") === tier)
			.map((p) => {
				const asset = assets.get(p.assetKey);
				return { ...p, asset: asset ? { type: asset.type, name: asset.name, vendor: asset.vendor, active: asset.active, status: asset.status } : null };
			})
			.sort((a, b) => (a.asset?.name || a.name || a.assetKey).localeCompare(b.asset?.name || b.name || b.assetKey));
		return Response.json({ data: { systems, methodology: register.methodology } });
	} catch (err) {
		consoleLog(`AI system register could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseRegistration(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });
	if (residualNeedsRationale(input.patch, null)) return Response.json({ err: m.AI_SYSTEM_RESIDUAL_NEEDS_RATIONALE }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	try {
		// A parent system or vendor link must be an asset of this environment.
		const inventory = await getInventory(session.databaseConfigId);
		const bad = badLink(inventory, input.patch);
		if (bad) return Response.json({ err: m.AI_SYSTEM_UNKNOWN_LINK(bad) }, { status: 400 });

		const saved = await registerSystem(session.databaseConfigId, input.key, input.patch, session.userId);
		if (!saved) return Response.json({ err: m.AI_SYSTEM_ALREADY_REGISTERED, key: input.key }, { status: 409 });
		const view = profileView(saved.after, await methodologyForConfig(session.databaseConfigId));
		// Choices and tiers only: the name and descriptions are typed by people.
		await recordAuditEvent({
			action: "ai_system.register",
			category: "change",
			targetType: "ai_inventory_asset",
			targetId: input.key,
			metadata: {
				tenantId: session.databaseConfigId,
				kind: view.kind,
				productionStatus: view.productionStatus,
				modelTypes: view.modelTypes,
				operationAreas: view.operationAreas,
				inherentRisk: view.inherent.tier,
				changed: saved.changed,
			},
		});
		return Response.json({ data: { key: input.key, profile: view } }, { status: 201 });
	} catch (err) {
		consoleLog(`AI system could not be registered: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true });
export const POST = withAudit(withRouteAccess("inventory.manage", POSTHandler, { requireDbConfig: true }));
