import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { getEdgeSettings, parseEdgeSettings, saveEdgeSettings, type EdgeRulePackSummary, type EdgeSettingsView } from "@/lib/platform/edge/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
// SHIELD: security rules engine — the WAF settings' lists are rules of the rule set now.
import { importQuietly } from "@/lib/security/rules/import";
import { changesEngineLists } from "@/lib/security/rules/legacy";
import { SECURITY_RULES_PATH } from "@/lib/security/rules/view";
// SHIELD: virtual patching — the pack catalog is bundled plus the CVE protection feed.
import { ensurePatchFeed } from "@/lib/security/patch-feed/catalog";
import { getEdgeRulePacks } from "@/lib/security/patch-feed/effective";

export const dynamic = "force-dynamic";

// SHIELD: GET/PUT /api/edge/settings — what Shield360 Edge instances in the
// current environment read with the AI policy: the per-key budget. Each
// instance enforces it in memory (not shared across replicas).
//
// SHIELD: security rules engine — the allow and deny lists, country rules,
// rule exclusions and browser check paths are the rule set's (Security →
// Application security → Rules). A read moves any left here into it; a save
// that changes them is a 409 `managed_by_rules_engine`, everything else is
// saved as before.
//
// SHIELD: virtual patching — both answers carry `packs`, the rule packs the
// console can offer (bundled and from the CVE protection feed). A save that
// turns on a pack id the catalog does not have is a 400; one already saved
// that the feed has since withdrawn is kept (Edge is no longer sent it).

function packSummaries(): EdgeRulePackSummary[] {
	return getEdgeRulePacks().map((p) => ({ id: p.id, cve: p.cve, ...(p.title ? { title: p.title } : {}), ...(p.description ? { description: p.description } : {}) }));
}

function withPacks(view: EdgeSettingsView): EdgeSettingsView {
	return { ...view, packs: packSummaries() };
}

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	await importQuietly(session.databaseConfigId, session.userId);
	await ensurePatchFeed();
	return Response.json(withPacks(await getEdgeSettings(session.databaseConfigId)));
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const view = parseEdgeSettings(body);
	if (!view) return Response.json({ err: m.EDGE_SETTINGS_INVALID }, { status: 400 });
	const current = view.waf ? await getEdgeSettings(session.databaseConfigId) : null;
	if (view.waf && current && changesEngineLists(current.waf, view.waf)) {
		return Response.json({ err: m.SR_MANAGED_BY_ENGINE, code: "managed_by_rules_engine", rulesPath: SECURITY_RULES_PATH }, { status: 409 });
	}
	if (view.waf && current) {
		await ensurePatchFeed();
		const known = new Set(getEdgeRulePacks().map((p) => p.id));
		if (view.waf.rulePacks.some((id) => !known.has(id) && !current.waf.rulePacks.includes(id))) return Response.json({ err: m.EDGE_WAF_PACK_UNKNOWN }, { status: 400 });
	}
	return Response.json(withPacks(await saveEdgeSettings(session.databaseConfigId, session.userId, view)));
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector.manage", PUTHandler));
