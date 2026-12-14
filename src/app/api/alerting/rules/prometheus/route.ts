import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { alertError, readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { alertScope } from "@/lib/alerts/scope";
import { exportPrometheusRules, importPrometheusRules } from "@/lib/alerts/prometheus/service";

export const dynamic = "force-dynamic";

// SHIELD: alerts as code.
// GET  /api/alerting/rules/prometheus — the project's rules as a Prometheus rule file (YAML).
// POST /api/alerting/rules/prometheus — { yaml, indexes }: create the picked rules of a rule
// file. The file is read again here; rules land in the caller's current project and
// database config, with no channels.

async function GETHandler(request: Request) {
	try {
		const scope = await alertScope(request);
		const { filename, yaml } = await exportPrometheusRules(scope);
		return new Response(yaml, {
			status: 200,
			headers: {
				"Content-Type": "application/yaml; charset=utf-8",
				"Content-Disposition": `attachment; filename="${filename}"`,
				"Cache-Control": "private, no-store",
			},
		});
	} catch (err) {
		return alertError(err);
	}
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => importPrometheusRules(scope, body), 201);
}

export const GET = withRouteAccess("alerts.read", GETHandler);
export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
