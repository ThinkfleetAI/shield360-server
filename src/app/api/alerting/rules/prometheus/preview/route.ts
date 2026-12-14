import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { PROM_FILE_MAX_BYTES } from "@/lib/alerts/prometheus/rule-file";
import { previewPrometheusRules } from "@/lib/alerts/prometheus/service";

export const dynamic = "force-dynamic";

// SHIELD: alerts as code.
// POST /api/alerting/rules/prometheus/preview — a Prometheus rule file (the request body,
// YAML): each rule as what it would import as, or why it cannot. Nothing is saved.

async function POSTHandler(request: Request) {
	const m = getMessage();
	let text: string;
	try {
		text = await request.text();
	} catch {
		return Response.json({ err: m.PROM_FILE_INVALID(m.PROM_FILE_EMPTY) }, { status: 400 });
	}
	if (text.length > PROM_FILE_MAX_BYTES * 2) return Response.json({ err: m.PROM_FILE_INVALID(m.PROM_FILE_TOO_LARGE(PROM_FILE_MAX_BYTES / 1024)) }, { status: 400 });
	return withAlertScope(request, async () => previewPrometheusRules(text));
}

export const POST = withRouteAccess("alerts.manage", POSTHandler);
