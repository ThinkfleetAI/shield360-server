import { getCurrentUser } from "@/lib/session";
import { AgentGatewayError } from "@/lib/platform/agent-gateway/identity";
import { storeRequestTenant } from "@/lib/platform/vault/external/request";
import getMessage from "@/constants/messages";

// Shared plumbing for the Agent access admin routes: which tenant the caller
// acts on (never from the body), who they are, and error mapping.

export async function adminContext(request: Request): Promise<
	{ denied: Response } | { denied?: undefined; tenantId: string; userId: string }
> {
	const [err, tenantId] = await storeRequestTenant(request);
	const user = await getCurrentUser();
	if (err || !tenantId || !user) {
		return { denied: Response.json({ err: err || "Unauthorized" }, { status: 401 }) };
	}
	return { tenantId, userId: user.id };
}

export function gatewayError(error: unknown): Response {
	if (error instanceof AgentGatewayError) return Response.json({ err: error.message }, { status: error.status });
	throw error;
}

/** SHIELD: gateway workspaces — a JSON object body, or a 400 for anything else. */
export async function readJsonObject(
	request: Request
): Promise<{ invalid: Response; value?: undefined } | { invalid?: undefined; value: Record<string, unknown> }> {
	let value: unknown;
	try {
		value = await request.json();
	} catch {
		return { invalid: Response.json({ err: getMessage().GATEWAY_REQUEST_INVALID_JSON }, { status: 400 }) };
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return { invalid: Response.json({ err: getMessage().GATEWAY_REQUEST_INVALID_JSON }, { status: 400 }) };
	}
	return { value: value as Record<string, unknown> };
}
