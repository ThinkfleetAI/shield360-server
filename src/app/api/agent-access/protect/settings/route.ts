import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { isProtectMode, isSensitiveDataSetting, readProtectSettings, saveProtectSettings } from "@/lib/platform/agent-gateway/protect/mode";
import { parseJsonBody } from "@/utils/request-json";
import { adminContext } from "../../shared";

export const dynamic = "force-dynamic";

// SHIELD: Shield Protect — the environment's enforcement mode.
// GET /api/agent-access/protect/settings            { mode, updatedAt, updatedByUserId }
// PUT /api/agent-access/protect/settings  { mode?, sensitiveData? }
//     mode observe | warn | enforced; sensitiveData off | on (SHIELD: gateway data protection). At least one.

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return Response.json({ data: await readProtectSettings(ctx.tenantId) }, { headers: { "Cache-Control": "no-store" } });
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = (parsed.data && typeof parsed.data === "object" ? parsed.data : {}) as { mode?: unknown; sensitiveData?: unknown };
	if (body.mode === undefined && body.sensitiveData === undefined) return Response.json({ err: m.PROTECT_MODE_INVALID }, { status: 400 });
	if (body.mode !== undefined && !isProtectMode(body.mode)) return Response.json({ err: m.PROTECT_MODE_INVALID }, { status: 400 });
	if (body.sensitiveData !== undefined && !isSensitiveDataSetting(body.sensitiveData)) return Response.json({ err: m.PROTECT_SENSITIVE_DATA_INVALID }, { status: 400 });
	const change = {
		...(isProtectMode(body.mode) ? { mode: body.mode } : {}),
		...(isSensitiveDataSetting(body.sensitiveData) ? { sensitiveData: body.sensitiveData } : {}),
	};
	return Response.json({ data: await saveProtectSettings(ctx.tenantId, change, ctx.userId) }, { headers: { "Cache-Control": "no-store" } });
}

export const GET = withCurrentOrganisationPermission("agent_access.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("agent_access.write", PUTHandler));
