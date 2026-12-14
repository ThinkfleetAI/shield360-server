import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { listEvidencePackages } from "@/lib/platform/governance/evidence-package/build";
import { evidenceSigner } from "@/lib/platform/governance/evidence-package/signing";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/governance/evidence-package/history
//
// The evidence packages generated for the caller's own environment, newest
// first (ids, framework, period, whether signed and by which key, manifest
// hash, who and when), whether packages are signed right now, and whether the
// caller may generate one. Never a package's contents.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const principal = await currentPrincipal(request);
		const signer = evidenceSigner();
		return Response.json({
			data: {
				packages: await listEvidencePackages(tenantId),
				signing: { enabled: !!signer, keyId: signer?.keyId ?? null },
				canGenerate: !!principal && allows(principal.permissions, "compliance.evidence.export"),
			},
		});
	} catch (err) {
		consoleLog(`Evidence packages could not be listed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
