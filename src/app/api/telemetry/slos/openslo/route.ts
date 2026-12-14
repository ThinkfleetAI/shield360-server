import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { withAlertScope } from "@/lib/alerts/route";
import { OPENSLO_MAX_BYTES } from "@/lib/slo/openslo";
import { importOpenSlo } from "@/lib/slo/store";

export const dynamic = "force-dynamic";

// SHIELD: SLOs as code.
// POST /api/telemetry/slos/openslo — add an SLO from an OpenSLO v1 YAML document (the request body).

async function POSTHandler(request: Request) {
	let text: string;
	try {
		text = await request.text();
	} catch {
		return Response.json({ err: getMessage().SLO_OPENSLO_INVALID(getMessage().SLO_OPENSLO_EMPTY) }, { status: 400 });
	}
	if (text.length > OPENSLO_MAX_BYTES * 2) return Response.json({ err: getMessage().SLO_OPENSLO_INVALID(getMessage().SLO_OPENSLO_TOO_LARGE(OPENSLO_MAX_BYTES / 1024)) }, { status: 400 });
	return withAlertScope(request, (scope) => importOpenSlo(scope, text), 201);
}

export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
