import getMessage from "@/constants/messages";
import { NO_STORE, signingKeyAuth } from "@/lib/platform/agent-signing/sdk-auth";
import { getSigner, parseRegistration, registerKey } from "@/lib/platform/agent-signing/store";
import { SIGNING_LIMITS, signerAddress, signerDomain } from "@/lib/platform/agent-signing/types";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: agent request signing.
//
// POST /api/agent-signing/sdk/keys — an agent registers the public key it
// signs with, or refreshes its directory signature:
//   { publicKey: <Ed25519 x, base64url>, label?: <host or agent name>,
//     directorySignature: { created, expires, signature: <base64> } }
// The directory signature must be the key's over the signer's directory host
// (see lib/platform/agent-signing/directory.ts), at most 7 days long and with
// at least an hour left; it is checked before anything is stored. Answers
// { keyId, signatureAgent, directoryUrl, refreshAfterSeconds }. A private key
// is never sent here. 400 for a malformed body, a bad window or signature;
// 409 when the key was revoked, the environment has too many keys or no
// signer name. Bearer API key only; rate limited per key.

const PER_MINUTE = Number(process.env.SHIELD360_AGENT_SIGNING_KEYS_PER_MINUTE) || 120;
const MAX_BODY = 4096;

export async function POST(request: Request) {
	const m = getMessage();
	const ctx = await signingKeyAuth(request, "keys", PER_MINUTE);
	if (ctx.denied) return ctx.denied;

	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}
	const input = parseRegistration(body);
	if (!input) return Response.json({ err: m.AGENT_SIGNING_KEY_INVALID }, { status: 400, headers: NO_STORE });

	const domain = signerDomain();
	if (!domain) return Response.json({ err: m.AGENT_SIGNING_NOT_AVAILABLE }, { status: 409, headers: NO_STORE });
	try {
		const signer = await getSigner(ctx.tenantId);
		if (!signer) return Response.json({ err: m.AGENT_SIGNING_NO_NAME }, { status: 409, headers: NO_STORE });
		const address = signerAddress(signer.name, domain);
		const result = await registerKey(ctx.tenantId, address.authority, input);
		if (!result.ok) {
			const err = {
				invalid: m.AGENT_SIGNING_KEY_INVALID,
				window: m.AGENT_SIGNING_WINDOW_INVALID(SIGNING_LIMITS.directorySignatureMaxSeconds / 86_400),
				bad_signature: m.AGENT_SIGNING_SIGNATURE_INVALID(address.authority),
				revoked: m.AGENT_SIGNING_KEY_REVOKED,
				too_many: m.AGENT_SIGNING_TOO_MANY_KEYS(SIGNING_LIMITS.activeKeys),
			}[result.error];
			return Response.json({ err, code: result.error }, { status: result.status, headers: NO_STORE });
		}
		return Response.json(
			{ keyId: result.keyId, signatureAgent: address.signatureAgent, directoryUrl: address.directoryUrl, refreshAfterSeconds: SIGNING_LIMITS.refreshAfterSeconds },
			{ status: result.created ? 201 : 200, headers: NO_STORE }
		);
	} catch (err) {
		consoleLog(`Agent signing key could not be registered: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.AGENT_SIGNING_LOAD_FAILED }, { status: 503, headers: NO_STORE });
	}
}
