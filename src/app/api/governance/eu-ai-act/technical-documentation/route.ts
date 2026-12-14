import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { getTechDocPack } from "@/lib/platform/governance/eu-ai-act";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: EU AI Act Art. 11, Annex IV — GET /api/governance/eu-ai-act/technical-documentation?asset=<key>
//   One AI system's technical documentation pack as JSON (ready to lay out as
//   a PDF): each Annex IV item observed, referenced or missing, the records
//   behind the observed ones (counts, ids, levels and statuses; never names)
//   and what is missing. Recorded as data access.

async function GETHandler(request: Request) {
	const m = getMessage();
	const asset = new URL(request.url).searchParams.get("asset");
	if (!isAssetKey(asset)) return Response.json({ err: m.INVENTORY_INVALID_KEY }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const pack = await getTechDocPack(tenantId, asset);
		if (!pack) return Response.json({ err: m.EU_SYSTEM_NOT_FOUND }, { status: 404 });
		const day = pack.generatedAt.slice(0, 10);
		const slug = asset.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 60) || "system";
		return new Response(JSON.stringify(pack, null, 2), {
			headers: {
				"Cache-Control": "no-store",
				"Content-Disposition": `attachment; filename="shield360-annex-iv_${slug}_${day}.json"`,
				"Content-Type": "application/json; charset=utf-8",
			},
		});
	} catch (err) {
		consoleLog(`Technical documentation pack failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withAccessLog("governance.eu_ai_act.technical_documentation", withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true }));
