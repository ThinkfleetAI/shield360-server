import { appNameOf } from "@/lib/security/app-identity";
import { withRouteAccess } from "@/lib/access/route-access";
import {
	collectorReadError,
	collectorRequestContext,
} from "@/lib/platform/collector/read-context";
import { summariseFindings } from "@/lib/platform/connectors/inspection/findings";

export const dynamic = "force-dynamic";

// POST /api/inspection/findings — what inspections have found, by kind.
// Pass `scanId` for one run; omit it for everything retained.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	const { scanId, app } = (context.body || {}) as { scanId?: unknown; app?: unknown };
	try {
		const data = await summariseFindings(
			context.tenantId!,
			typeof scanId === "string" ? scanId : undefined,
			// SHIELD: security per app — a malformed name is no filter rather than a guess.
			appNameOf(app) || undefined
		);
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("inspection.view", POSTHandler, {
	requireDbConfig: true,
});
