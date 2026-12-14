import getMessage from "@/constants/messages";
import { isAddressOrCidr } from "@/lib/platform/edge/waf-settings";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { appNameOf } from "@/lib/security/app-identity";
import { defendKey, NO_STORE, readCappedJson } from "@/lib/security/defend/http";
import { parseDecide } from "@/lib/security/defend/settings";
import { compileDefend, defendRulesFor } from "@/lib/security/rules/compile";
import { ruleSetInForce } from "@/lib/security/rules/serve";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: Defend — shared rate limits. POST /api/defend/decide
// { app, ip, ruleIds } → { over: { <ruleId>: boolean } }: whether the client is
// over each rate rule, counted across every instance of the app. The rates
// come from the environment's rule set, never from the request (an id that is
// not a rate rule for this app is left out). Counted in Redis when REDIS_URL
// is set (lib/ratelimit/limiter.ts), else in this server's memory: then the
// count is per server, which the docs say. Opt-in in the SDK
// (sharedRateLimits); it falls back to its local count when this fails.

const PER_MINUTE = Number(process.env.SHIELD360_DEFEND_DECIDE_PER_MINUTE) || 60_000;

export async function POST(request: Request) {
	const m = getMessage();
	const ctx = await defendKey(request, "decide", PER_MINUTE);
	if (ctx.denied) return ctx.denied;
	const parsed = await readCappedJson(request, 8 * 1024);
	if (!parsed.ok) return Response.json({ err: m.MALFORMED_INPUTS }, { status: parsed.status, headers: NO_STORE });
	const input = parseDecide(parsed.body, isAddressOrCidr, appNameOf);
	if (!input.ok) return Response.json({ err: m.DEFEND_INVALID_FIELD(input.error) }, { status: 400, headers: NO_STORE });
	try {
		const stored = await ruleSetInForce(ctx.tenantId);
		const rules = stored ? defendRulesFor(compileDefend(stored.set, { ourPeople: [], installedApps: [] }).rules, input.app) : [];
		const over: Record<string, boolean> = {};
		const limiter = getLimiter();
		for (const id of input.ruleIds) {
			const rule = rules.find((r) => r.id === id && r.rate);
			if (!rule?.rate) continue;
			// A one-second window holding rps plus the burst: the same allowance as the SDK's bucket at its fullest.
			const allowance = Math.max(1, Math.ceil(rule.rate.rps) + rule.rate.burst);
			const r = await limiter.consume(`defend:rate:${ctx.tenantId}:${input.app}:${id}:${input.ip}`, allowance, 1000);
			over[id] = !r.allowed;
		}
		return Response.json({ over }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Defend decide unavailable: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.DEFEND_POLICY_UNAVAILABLE }, { status: 503, headers: NO_STORE });
	}
}
