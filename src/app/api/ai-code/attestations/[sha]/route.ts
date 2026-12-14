import { withRouteAccess } from "@/lib/access/route-access";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { getAttestationKey, readAttestation } from "@/lib/platform/ai-code/attestation";
import { aiCodeRequestContext } from "../../context";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/ai-code/attestations/<sha>?repoKey=github.com/owner/repo
//
// The signed statement for a commit: the canonical payload, its signature,
// and the public key it verifies against. An auditor needs nothing else.

async function GETHandler(request: Request, context: { params: { sha: string } }) {
	const ctx = await aiCodeRequestContext(request);
	if (ctx.denied) return ctx.denied;
	const url = new URL(request.url);
	const repoKey = url.searchParams.get("repoKey") || undefined;
	try {
		const row = await readAttestation(ctx.tenantId!, context.params.sha, repoKey);
		if (!row) return Response.json({ err: "No attestation for that commit." }, { status: 404 });
		const key = await getAttestationKey(ctx.tenantId!);
		return Response.json({
			data: {
				attestation: JSON.parse(row.payload),
				payload: row.payload,
				signature: row.signature,
				signatureAlgorithm: "Ed25519",
				keyId: row.key_id,
				publicKeyPem: row.key_id === key.keyId ? key.publicKeyPem : null,
			},
		});
	} catch (err) {
		return collectorReadError(err);
	}
}

export const GET = withResolvedParams(withRouteAccess("ai_code.read", GETHandler, { requireDbConfig: true }));
