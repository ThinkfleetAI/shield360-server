import getMessage from "@/constants/messages";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { extensionPreflight, withExtensionCors } from "@/lib/platform/collector/extension-cors";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { parseDecisionQuery, spendDecisionFor } from "@/lib/budgets/enforcement/service";
import type { SpendSubject } from "@/lib/budgets/enforcement/shared";
import { withModuleAccess } from "@/lib/modules/enforcement";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: budget enforcement — GET /api/budgets/decision?person=&agent=&key=&tool=&model=&app=&cost=
//
// The one spend decision every enforcement point asks for: the AI proxy, the
// coding-agent hooks and the browser extension, each with its own collector
// token (never a person's session). The environment is the token's own; the
// subject is what the device knows about the request. The answer is
// { action: allow | warn | throttle | block, reason, … } (enforcement/shared.ts)
// with ttlSeconds the device may reuse it for.
//
// SHIELD: cost per app — an instrumented app's SDK asks with the
// environment's API key (Authorization: Bearer, verified by the middleware
// like every SDK route) and its service name as app=. The key's own database
// config is the environment; the subject is the app and, when given, the
// model — nothing about people, keys or tools, which an app cannot vouch for.
// Project-wide budgets apply to it as to every other subject.
//
// A device that cannot read an answer applies its fail mode: open (allow) by
// default; closed only when the last answer it read said failClosed, which a
// budget with a block rule asks for. A 503 here is "cannot read".
//
// It is on the module runtime list (lib/modules/routes.ts): a lapsed Finance
// module stops the Budgets screens, not the enforcement already configured.

const SDK_PER_MINUTE = Number(process.env.SHIELD360_BUDGET_DECISION_PER_MINUTE) || 1200;
const NO_STORE = { "Cache-Control": "no-store" };

type Resolved = { tenantId: string; subject: SpendSubject; estimatedCost: number } | { denied: Response };

async function resolveCaller(request: Request, params: URLSearchParams): Promise<Resolved> {
	const m = getMessage();
	const { subject, estimatedCost } = parseDecisionQuery(params);
	const token = request.headers.get(COLLECTOR_TOKEN_HEADER);
	if (token) {
		const collector = await authenticateCollector(token);
		if (!collector) return { denied: Response.json({ err: m.COLLECTOR_TOKEN_REJECTED }, { status: 401 }) };
		return { tenantId: collector.databaseConfigId, subject, estimatedCost };
	}
	if (!(request.headers.get("authorization") || "").startsWith("Bearer ")) {
		return { denied: Response.json({ err: m.BUDGET_DECISION_CREDENTIAL_REQUIRED }, { status: 401, headers: NO_STORE }) };
	}
	// Loaded only for an API-key request: the session helpers are not needed for a collector token.
	const { resolveRequestAuth } = await import("@/helpers/server/auth");
	const [authErr, auth] = await resolveRequestAuth(request);
	const tenantId = auth?.databaseConfigId;
	if (authErr || !auth || auth.via !== "apiKey" || !isValidTenantId(tenantId)) {
		return { denied: Response.json({ err: m.BUDGET_DECISION_CREDENTIAL_REQUIRED }, { status: 401, headers: NO_STORE }) };
	}
	if (!subject.app) return { denied: Response.json({ err: m.BUDGET_DECISION_APP_REQUIRED }, { status: 400, headers: NO_STORE }) };
	const limit = await getLimiter().consume(`budget:decision:${tenantId}`, SDK_PER_MINUTE, 60_000);
	if (!limit.allowed) {
		return {
			denied: Response.json(
				{ err: m.BUDGET_DECISION_RATE_LIMITED },
				{ status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } }
			),
		};
	}
	return { tenantId, subject: { app: subject.app, model: subject.model }, estimatedCost };
}

async function GETHandler(request: Request) {
	const caller = await resolveCaller(request, new URL(request.url).searchParams);
	if ("denied" in caller) return caller.denied;
	try {
		const decision = await spendDecisionFor(caller.tenantId, caller.subject, caller.estimatedCost);
		return Response.json(decision, { headers: { "Cache-Control": `private, max-age=${decision.ttlSeconds}` } });
	} catch (err) {
		consoleLog(`Spend decision failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		return Response.json({ err: getMessage().BUDGET_DECISION_UNAVAILABLE }, { status: 503 });
	}
}

export const GET = withModuleAccess(withExtensionCors(GETHandler));

export function OPTIONS(request: Request) {
	return extensionPreflight(request);
}
