import { withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { appNameOf } from "@/lib/security/app-identity";
import { getUploadEvents } from "@/lib/security/uploads/events";
import { uploadReason } from "@/lib/security/uploads/shared";

export const dynamic = "force-dynamic";

// POST /api/app-security/uploads/events { timeLimit?, app? }
//
// SHIELD: uploads — blocked and flagged uploads over a window, each with the
// reason in plain words. Never a file name or content (events carry neither).

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const body = (context.body || {}) as Record<string, unknown>;
	const [rangeErr, window] = parseWindow(body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	const app = appNameOf(body.app) || undefined;
	try {
		const out = await getUploadEvents(context.tenantId!, window, app);
		return Response.json({ data: { ...out, rows: out.rows.map((r) => ({ ...r, reason: uploadReason(r) })) } });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"security.uploads.read",
	withRouteAccess("compliance.dataprotection.view", POSTHandler, { requireDbConfig: true }),
	(body) => ({ targetType: "app", targetId: appNameOf(body.app) || undefined })
);
