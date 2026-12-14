import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";
import { listAnomalies, resolveAnomaly } from "@/lib/platform/account-protection/read";
import type { AnomalySeverity, AnomalyStatus, AnomalyType } from "@/lib/platform/account-protection/types";

export const dynamic = "force-dynamic";

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	const body = (context.body && typeof context.body === "object" ? context.body : {}) as Record<string, unknown>;
	const since = body.since ? new Date(String(body.since)) : undefined;

	try {
		const data = await listAnomalies(context.tenantId!, {
			upn: body.upn ? String(body.upn) : undefined,
			anomalyType: body.anomalyType as AnomalyType | undefined,
			severity: body.severity as AnomalySeverity | undefined,
			status: body.status as AnomalyStatus | undefined,
			since: since && !Number.isNaN(since.getTime()) ? since : undefined,
			limit: body.limit ? Number(body.limit) : undefined,
			offset: body.offset ? Number(body.offset) : undefined,
		});
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

async function PATCHHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	const body = (context.body && typeof context.body === "object" ? context.body : {}) as Record<string, unknown>;
	const anomalyId = body.anomalyId ? String(body.anomalyId) : "";
	const status = body.status ? String(body.status) : "";
	const resolvedBy = body.resolvedBy ? String(body.resolvedBy) : "";
	const note = body.note ? String(body.note) : "";

	if (!anomalyId || !status) return Response.json({ err: "anomalyId and status are required" }, { status: 400 });

	try {
		await resolveAnomaly(context.tenantId!, anomalyId, status as AnomalyStatus, resolvedBy, note);
		return Response.json({ ok: true });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("account_protection.read", POSTHandler, { requireDbConfig: true });
export const PATCH = withAudit(withRouteAccess("account_protection.resolve", PATCHHandler, { requireDbConfig: true }));
