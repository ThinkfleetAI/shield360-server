import { withRouteAccess } from "@/lib/access/route-access";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";
import { getProtectionSummary } from "@/lib/platform/account-protection/read";

export const dynamic = "force-dynamic";

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	try {
		const data = await getProtectionSummary(context.tenantId!);
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("account_protection.read", POSTHandler, { requireDbConfig: true });
