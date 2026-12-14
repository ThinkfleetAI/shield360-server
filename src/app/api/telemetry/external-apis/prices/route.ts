import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { alertError } from "@/lib/alerts/route";
import { externalApiCaller } from "@/lib/external-apis/caller";
import { PriceLimitError, clearHostPrice, listHostPrices, setHostPrice } from "@/lib/external-apis/prices";
import { normalizeHost, parseHostPrice } from "@/lib/external-apis/shared";

export const dynamic = "force-dynamic";

// SHIELD: external APIs — the caller's project's prices for paid API hosts.
// GET    lists them (costs.read).
// PUT    { host, price, unit: "call" | "1k", note? } sets one (costs.manage, audited).
// DELETE ?host=… removes one (costs.manage, audited).
// The project is the caller's current one, never one named in the request.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	try {
		const { scope, caller } = await externalApiCaller(request);
		return Response.json({ data: { prices: await listHostPrices(scope.projectId), canManage: caller.canManagePrices } }, { headers: NO_STORE });
	} catch (err) {
		return alertError(err);
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.EXTERNAL_API_PRICE_INVALID_JSON }, { status: 400, headers: NO_STORE });
	}
	const parsed = parseHostPrice(body);
	if (!parsed.ok) return Response.json({ err: m.EXTERNAL_API_PRICE_INVALID(parsed.field) }, { status: 400, headers: NO_STORE });
	try {
		const { scope, caller } = await externalApiCaller(request);
		if (!caller.canManagePrices) return Response.json({ err: m.EXTERNAL_API_PRICE_FORBIDDEN }, { status: 403, headers: NO_STORE });
		const saved = await setHostPrice({ organisationId: scope.organisationId, projectId: scope.projectId, userId: scope.userId }, parsed.value);
		await recordAuditEvent({
			action: "external_apis.price.update",
			targetType: "project",
			targetId: scope.projectId,
			metadata: { host: saved.host, price: saved.price, unit: saved.unit },
		}).catch(() => undefined);
		return Response.json({ data: { price: saved } }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof PriceLimitError) return Response.json({ err: m.EXTERNAL_API_PRICE_LIMIT }, { status: 400, headers: NO_STORE });
		return alertError(err);
	}
}

async function DELETEHandler(request: Request) {
	const m = getMessage();
	const host = normalizeHost(new URL(request.url).searchParams.get("host"));
	if (!host) return Response.json({ err: m.EXTERNAL_API_PRICE_INVALID("host") }, { status: 400, headers: NO_STORE });
	try {
		const { scope, caller } = await externalApiCaller(request);
		if (!caller.canManagePrices) return Response.json({ err: m.EXTERNAL_API_PRICE_FORBIDDEN }, { status: 403, headers: NO_STORE });
		const removed = await clearHostPrice(scope.projectId, host);
		if (!removed) return Response.json({ err: m.EXTERNAL_API_PRICE_NOT_FOUND }, { status: 404, headers: NO_STORE });
		await recordAuditEvent({ action: "external_apis.price.clear", targetType: "project", targetId: scope.projectId, metadata: { host } }).catch(() => undefined);
		return Response.json({ data: { removed: true } }, { headers: NO_STORE });
	} catch (err) {
		return alertError(err);
	}
}

export const GET = withRouteAccess("costs.read", GETHandler);
export const PUT = withRouteAccess("costs.manage", withAudit(PUTHandler));
export const DELETE = withRouteAccess("costs.manage", withAudit(DELETEHandler));
