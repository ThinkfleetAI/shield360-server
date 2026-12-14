import { directoryResponse } from "@/lib/platform/agent-signing/directory";
import { publishedKeys, signerTenant } from "@/lib/platform/agent-signing/store";
import { DIRECTORY_MEDIA_TYPE, SIGNER_NAME, SIGNING_LIMITS } from "@/lib/platform/agent-signing/types";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent request signing — the public key directory.
//
// Served only on a signer host: GET https://<name>.<signer domain>
// /.well-known/http-message-signatures-directory is rewritten here by the
// middleware (middleware/check-agent-signer-host.ts), which answers 404 for
// this path on every other host. Public: a JWKS of the environment's
// published keys, each with the Signature the agent made over the directory
// host (Cloudflare uses only keys that carry one). Never a private key, a
// label or anything else about the environment. Unknown names are a 404.

const PER_MINUTE = Number(process.env.SHIELD360_AGENT_SIGNING_DIRECTORY_PER_MINUTE) || 600;

const notFound = () => new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });

async function GETRoute(_request: Request, { params }: { params: { name: string } }) {
	const { name } = params;
	if (typeof name !== "string" || !SIGNER_NAME.test(name)) return notFound();
	const limit = await getLimiter().consume(`agent-signing:directory:${name}`, PER_MINUTE, 60_000);
	if (!limit.allowed) return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
	try {
		const tenantId = await signerTenant(name);
		if (!tenantId) return notFound();
		const dir = directoryResponse(await publishedKeys(tenantId));
		const headers: Record<string, string> = {
			"Content-Type": DIRECTORY_MEDIA_TYPE,
			"Cache-Control": `public, max-age=${SIGNING_LIMITS.directoryMaxAgeSeconds}`,
			"X-Content-Type-Options": "nosniff",
		};
		if (dir.signatureInput && dir.signature) {
			headers["Signature-Input"] = dir.signatureInput;
			headers.Signature = dir.signature;
		}
		return new Response(dir.body, { status: 200, headers });
	} catch (err) {
		consoleLog(`Agent key directory could not be served: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return new Response("Service Unavailable", { status: 503, headers: { "Cache-Control": "no-store" } });
	}
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
