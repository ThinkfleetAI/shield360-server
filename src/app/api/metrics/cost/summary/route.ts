import { withRouteAccess } from "@/lib/access/route-access";
import { MetricParams, TimeLimit } from "@/lib/platform/common";
import { getCostSummary } from "@/lib/platform/cost/summary";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import {
	validateMetricsRequest,
	validateMetricsRequestType,
} from "@/helpers/server/platform";
import { getRequestEnvironment } from "@/constants/shield360-context";

async function POSTHandler(request: Request) {
	let formData: Record<string, unknown>;
	try {
		formData = await request.json();
	} catch {
		return Response.json("Invalid JSON body", { status: 400 });
	}

	const timeLimit = formData.timeLimit as TimeLimit;
	const params: MetricParams = {
		timeLimit,
		selectedConfig: formData.selectedConfig,
		environment:
			typeof formData.environment === "string"
				? formData.environment
				: getRequestEnvironment(request),
	};

	const validationParam = validateMetricsRequest(
		params,
		validateMetricsRequestType.COST_SUMMARY
	);

	if (!validationParam.success)
		return Response.json(validationParam.err, {
			status: 400,
		});

	// The collector bucket is tenant-scoped; without a tenant it is left out
	// rather than run wide.
	const [, tenantId] = await resolveCollectorTenant(request);
	const res = await getCostSummary(params, { tenantId: tenantId || undefined });
	return Response.json(res);
}

export const POST = withRouteAccess("metrics.read", POSTHandler, {
	requireDbConfig: true,
});
