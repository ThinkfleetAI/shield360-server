import getMessage from "@/constants/messages";
import { getInboundPolicy } from "@/lib/platform/inbound-agents/policy";
import { inboundKey } from "@/lib/platform/inbound-agents/sdk-auth";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: inbound agents.
//
// GET /api/inbound-agents/policy — the receiver policy of the API key's own
// environment, for the SDK verifiers (`policyFrom`), exactly in the policy
// shape: { mode, requireAgent, operators, requireOnBehalfOf, online,
// minAssurance }. The
// defaults when none is set in the console. A verifier caches it for 60 s.
// Bearer API key only; rate limited per key.

const PER_MINUTE = Number(process.env.SHIELD360_INBOUND_POLICY_PER_MINUTE) || 600;

export async function GET(request: Request) {
	const ctx = await inboundKey(request, "policy", PER_MINUTE);
	if (ctx.denied) return ctx.denied;
	try {
		const { policy } = await getInboundPolicy(ctx.tenantId);
		return Response.json(policy, { headers: { "Cache-Control": "private, max-age=60" } });
	} catch (err) {
		consoleLog(`Inbound agent policy could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: getMessage().INBOUND_AGENTS_LOAD_FAILED }, { status: 503, headers: { "Cache-Control": "no-store" } });
	}
}
