import getMessage from "@/constants/messages";
import { withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { allowsOrganisationWide, currentPrincipal } from "@/lib/rbac/permissions";
import { appNameOf } from "@/lib/security/app-identity";
import { getAppSecurityReport } from "@/lib/security/app-security/report";
import { timeZoneOf } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// POST /api/app-security
//
// SHIELD: security per app — one app's guard decisions, prompt-injection
// detections, failed evaluations and sensitive-data findings over a window,
// for the app's Security tab. Body: { app, timeLimit?, timezone? }.
//
// The route needs Data protection; each other section is read only when the
// caller's role also allows that report, so the tab never shows more than the
// screens it links to would.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const body = (context.body || {}) as Record<string, unknown>;
	const app = appNameOf(body.app);
	if (!app) return Response.json({ err: getMessage().APP_SECURITY_APP_REQUIRED }, { status: 400 });
	const [rangeErr, window] = parseWindow(body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	// Route access has already resolved the caller; their grants decide the rest.
	const principal = await currentPrincipal(request);
	const grants = { permissions: principal?.permissions || new Set<string>() };
	const may = (key: string) => !!principal && allowsOrganisationWide(grants, key);
	const [injection, evaluations, findings, calls] = ["compliance.injection.view", "evaluation.read", "inspection.view", "observability.read"].map(may);
	try {
		const data = await getAppSecurityReport(
			context.tenantId!,
			window,
			app,
			{ guard: true, injection, evaluations, findings, calls },
			timeZoneOf(body)
		);
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"security.app.read",
	withRouteAccess("compliance.dataprotection.view", POSTHandler, { requireDbConfig: true }),
	(body) => {
		const limit = (body.timeLimit || {}) as { start?: unknown; end?: unknown };
		const app = appNameOf(body.app);
		return {
			targetType: "app",
			targetId: app || undefined,
			metadata: {
				from: typeof limit.start === "string" ? limit.start : undefined,
				to: typeof limit.end === "string" ? limit.end : undefined,
			},
		};
	}
);
