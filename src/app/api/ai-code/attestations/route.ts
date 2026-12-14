import { withRouteAccess } from "@/lib/access/route-access";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { getAttestationKey, listAttestations } from "@/lib/platform/ai-code/attestation";
import { windowFrom } from "@/lib/platform/ai-code/queries";
import { aiCodeRequestContext } from "../context";

export const dynamic = "force-dynamic";

// POST /api/ai-code/attestations — the statements issued in a window, and
// the tenant's public key.

async function POSTHandler(request: Request) {
	const context = await aiCodeRequestContext(request);
	if (context.denied) return context.denied;
	try {
		const [rows, key] = await Promise.all([listAttestations(context.tenantId!, windowFrom(context.body)), getAttestationKey(context.tenantId!).catch(() => null)]);
		return Response.json({ data: { rows, keyId: key?.keyId || null, publicKeyPem: key?.publicKeyPem || null } });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("ai_code.read", POSTHandler, { requireDbConfig: true });
