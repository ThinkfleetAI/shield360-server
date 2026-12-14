import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { profileView } from "@/lib/platform/governance/ai-systems";
import { defaultKind } from "@/lib/platform/governance/ai-systems/assets";
import { parseOverride } from "@/lib/platform/governance/ai-systems/input";
import { loadProfile, methodologyForConfig, saveOverride } from "@/lib/platform/governance/ai-systems/store";
import { computeInherentRisk } from "@/lib/platform/governance/ai-systems/tiering";
import { getInventory } from "@/lib/platform/governance/inventory";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AI system register — an analyst's risk tier.
//
// PUT /api/governance/ai-systems/override  { key, risk: high|moderate|low|null, reason }
//   Reports this tier in place of the computed inherent one, with the reason
//   (required); `risk: null` returns to the computed tier. Who set it and
//   when are stamped by the server, and the change is audited with the
//   computed tier beside the tier set.
//
// Acts on the caller's own database config; a key that is not in this
// environment is not found.

async function PUTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseOverride(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	try {
		const tenantId = session.databaseConfigId;
		const [inventory, stored, methodology] = await Promise.all([getInventory(tenantId), loadProfile(tenantId, input.key), methodologyForConfig(tenantId)]);
		const asset = inventory.assets.find((a) => a.key === input.key);
		if (!asset && !stored) return Response.json({ err: m.INVENTORY_ASSET_NOT_FOUND }, { status: 404 });

		const saved = await saveOverride(tenantId, input.key, input, { kind: defaultKind(asset?.type ?? "") }, session.userId);
		const after = profileView(saved.after, methodology);
		// The reason is kept on the profile; the audit log records that one was given, not its text.
		await recordAuditEvent({
			action: input.risk ? "ai_system.risk_override.set" : "ai_system.risk_override.clear",
			category: "change",
			targetType: "ai_inventory_asset",
			targetId: input.key,
			metadata: {
				tenantId,
				riskOverride: saved.after.riskOverride,
				previousRiskOverride: saved.before?.riskOverride ?? null,
				inherentRisk: computeInherentRisk(saved.after, methodology).tier,
				reportedRisk: after.effectiveRisk,
				reasonGiven: !!input.reason,
			},
		});
		return Response.json({ data: { key: input.key, profile: after } });
	} catch (err) {
		consoleLog(`AI system risk override could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const PUT = withAudit(withRouteAccess("inventory.manage", PUTHandler, { requireDbConfig: true }));
