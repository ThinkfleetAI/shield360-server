import getMessage from "@/constants/messages";
import { NO_STORE, signingKeyAuth } from "@/lib/platform/agent-signing/sdk-auth";
import { getSigner } from "@/lib/platform/agent-signing/store";
import { SIGNING_LIMITS, signerAddress, signerDomain } from "@/lib/platform/agent-signing/types";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: agent request signing.
//
// GET /api/agent-signing/sdk/signer — where the API key's environment
// publishes its agents' keys: { name, authority, directoryUrl,
// signatureAgent, refreshAfterSeconds }. The SDK signs the directory for
// `authority` and puts `signatureAgent` on every request. 409 when request
// signing is not set up on this server, or the environment has no signer name
// yet (set one in the console). Bearer API key only; rate limited per key.

const PER_MINUTE = Number(process.env.SHIELD360_AGENT_SIGNING_SIGNER_PER_MINUTE) || 120;

export async function GET(request: Request) {
	const m = getMessage();
	const ctx = await signingKeyAuth(request, "signer", PER_MINUTE);
	if (ctx.denied) return ctx.denied;
	const domain = signerDomain();
	if (!domain) return Response.json({ err: m.AGENT_SIGNING_NOT_AVAILABLE }, { status: 409, headers: NO_STORE });
	try {
		const signer = await getSigner(ctx.tenantId);
		if (!signer) return Response.json({ err: m.AGENT_SIGNING_NO_NAME }, { status: 409, headers: NO_STORE });
		return Response.json({ ...signerAddress(signer.name, domain), refreshAfterSeconds: SIGNING_LIMITS.refreshAfterSeconds }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Agent signer could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.AGENT_SIGNING_LOAD_FAILED }, { status: 503, headers: NO_STORE });
	}
}
