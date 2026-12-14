import { withRouteAccess } from "@/lib/access/route-access";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";
import { listSignInEvents } from "@/lib/platform/account-protection/read";

export const dynamic = "force-dynamic";

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	const body = (context.body && typeof context.body === "object" ? context.body : {}) as Record<string, unknown>;
	const since = body.since ? new Date(String(body.since)) : undefined;

	try {
		const data = await listSignInEvents(context.tenantId!, {
			upn: body.upn ? String(body.upn) : undefined,
			outcome: body.outcome ? String(body.outcome) : undefined,
			source: body.source ? String(body.source) : undefined,
			since: since && !Number.isNaN(since.getTime()) ? since : undefined,
			limit: body.limit ? Number(body.limit) : undefined,
			offset: body.offset ? Number(body.offset) : undefined,
		});
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("account_protection.read", POSTHandler, { requireDbConfig: true });
