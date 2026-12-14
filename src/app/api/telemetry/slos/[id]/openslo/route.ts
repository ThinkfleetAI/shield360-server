import { withRouteAccess } from "@/lib/access/route-access";
import { alertError, routeId } from "@/lib/alerts/route";
import { alertScope } from "@/lib/alerts/scope";
import { exportOpenSlo } from "@/lib/slo/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: SLOs as code.
// GET /api/telemetry/slos/[id]/openslo — the SLO as an OpenSLO v1 YAML document.

async function GETHandler(request: Request, context: { params: Record<string, string> }) {
	try {
		const scope = await alertScope(request);
		const { name, yaml } = await exportOpenSlo(scope, await routeId(context));
		return new Response(yaml, {
			status: 200,
			headers: {
				"Content-Type": "application/yaml; charset=utf-8",
				"Content-Disposition": `attachment; filename="${name}.openslo.yaml"`,
				"Cache-Control": "private, no-store",
			},
		});
	} catch (err) {
		return alertError(err);
	}
}

export const GET = withResolvedParams(withRouteAccess("observability.read", GETHandler));
