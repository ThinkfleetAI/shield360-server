import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import {
	countActiveEdgeTokens,
	createEdgeToken,
	listEdgeTokens,
	MAX_ACTIVE_EDGE_TOKENS,
	MAX_EDGE_NAME,
} from "@/lib/platform/edge/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 Edge enrollment tokens of the current environment.
//
// GET lists them (never a token or its hash). POST makes one; the token is in
// that response only, and the audit record carries the route and outcome,
// never the token. The permissions are the ones for install keys.

const MAX_EXPIRY_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	return Response.json({ tokens: await listEdgeTokens(session.databaseConfigId) });
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const b = body as Record<string, unknown>;
	const name = typeof b.name === "string" ? b.name.trim() : "";
	if (!name) return Response.json({ err: m.EDGE_TOKEN_NAME_REQUIRED }, { status: 400 });
	if (name.length > MAX_EDGE_NAME) return Response.json({ err: m.EDGE_TOKEN_NAME_TOO_LONG }, { status: 400 });

	let expiresAt: Date | null = null;
	if (b.expiresInDays !== undefined && b.expiresInDays !== null) {
		const days = b.expiresInDays;
		if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
			return Response.json({ err: m.EDGE_TOKEN_EXPIRY_INVALID }, { status: 400 });
		}
		expiresAt = new Date(Date.now() + days * DAY_MS);
	}

	// A closing organisation makes no new credentials.
	const { isDatabaseConfigReadOnly } = await import("@/lib/offboarding/lifecycle");
	if (await isDatabaseConfigReadOnly(session.databaseConfigId)) {
		return Response.json({ err: m.EDGE_TOKEN_READ_ONLY }, { status: 403 });
	}
	if ((await countActiveEdgeTokens(session.databaseConfigId)) >= MAX_ACTIVE_EDGE_TOKENS) {
		return Response.json({ err: m.EDGE_TOKEN_LIMIT(MAX_ACTIVE_EDGE_TOKENS) }, { status: 400 });
	}

	const { token, summary } = await createEdgeToken({
		databaseConfigId: session.databaseConfigId,
		userId: session.userId,
		name,
		expiresAt,
	});
	return Response.json({ enrollmentToken: token, summary });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", POSTHandler));
