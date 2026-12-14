import { withRouteAccess } from "@/lib/access/route-access";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";
import { listBaselines, resetBaseline } from "@/lib/platform/account-protection/baselines";
import type { BaselineStatus } from "@/lib/platform/account-protection/types";

export const dynamic = "force-dynamic";

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	const body = (context.body && typeof context.body === "object" ? context.body : {}) as Record<string, unknown>;

	try {
		const data = await listBaselines(context.tenantId!, {
			status: body.status as BaselineStatus | undefined,
			isServiceAccount: body.isServiceAccount === true ? true : body.isServiceAccount === false ? false : undefined,
			limit: body.limit ? Number(body.limit) : undefined,
			offset: body.offset ? Number(body.offset) : undefined,
		});
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

async function DELETEHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	const body = (context.body && typeof context.body === "object" ? context.body : {}) as Record<string, unknown>;
	const upn = body.upn ? String(body.upn) : "";
	if (!upn) return Response.json({ err: "upn is required" }, { status: 400 });

	try {
		await resetBaseline(context.tenantId!, upn);
		return Response.json({ ok: true });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("account_protection.read", POSTHandler, { requireDbConfig: true });
export const DELETE = withRouteAccess("account_protection.configure", DELETEHandler, { requireDbConfig: true });
