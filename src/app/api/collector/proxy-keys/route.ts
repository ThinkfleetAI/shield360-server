import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import {
	countActiveProxyKeys,
	createProxyKey,
	hostedProxyInfo,
	listProxyKeys,
	MAX_ACTIVE_PROXY_KEYS,
	MAX_PROXY_KEY_NAME,
} from "@/lib/platform/collector/proxy-keys";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: the hosted AI proxy's keys for the current environment.
//
// GET lists them (never a key or its hash). POST makes one; the key itself is
// in that response only. The permission is the one that manages install keys.
// Audit records the route, the outcome and who did it — never the key, which
// is only in the response body.

const MAX_EXPIRY_DAYS = 730;
const DAY_MS = 24 * 60 * 60 * 1000;

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	return Response.json({ keys: await listProxyKeys(session.databaseConfigId) });
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	if (!hostedProxyInfo()) {
		return Response.json({ err: m.HOSTED_PROXY_UNAVAILABLE }, { status: 404 });
	}
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (!name) return Response.json({ err: m.HOSTED_PROXY_KEY_NAME_REQUIRED }, { status: 400 });
	if (name.length > MAX_PROXY_KEY_NAME) return Response.json({ err: m.HOSTED_PROXY_KEY_NAME_TOO_LONG }, { status: 400 });

	let expiresAt: Date | null = null;
	const days = body.expiresInDays;
	if (days !== undefined && days !== null) {
		if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
			return Response.json({ err: m.HOSTED_PROXY_KEY_EXPIRY_INVALID }, { status: 400 });
		}
		expiresAt = new Date(Date.now() + days * DAY_MS);
	}

	// A closing organisation makes no new credentials.
	const { isDatabaseConfigReadOnly } = await import("@/lib/offboarding/lifecycle");
	if (await isDatabaseConfigReadOnly(session.databaseConfigId)) {
		return Response.json({ err: m.HOSTED_PROXY_KEY_READ_ONLY }, { status: 403 });
	}
	if ((await countActiveProxyKeys(session.databaseConfigId)) >= MAX_ACTIVE_PROXY_KEYS) {
		return Response.json({ err: m.HOSTED_PROXY_KEY_LIMIT(MAX_ACTIVE_PROXY_KEYS) }, { status: 400 });
	}

	const { proxyKey, key } = await createProxyKey({
		databaseConfigId: session.databaseConfigId,
		userId: session.userId,
		name,
		expiresAt,
	});
	return Response.json({ proxyKey, key });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", POSTHandler));
