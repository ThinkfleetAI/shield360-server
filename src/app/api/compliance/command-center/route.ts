import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { complianceCommandCenter } from "@/lib/platform/command-center/compliance";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: business command centers — GET /api/compliance/command-center.
//
// The Compliance & Risk workspace's home in one read: readiness by
// framework, who uses AI, whether it behaves, whether it gains access, which
// accounts are used, and what needs attention, for the caller's own database
// config (never one named in the request). Parts the caller's role cannot
// read are left out (risks, the inventory, legal hold names). An Auditor
// reads it all as counts and can change nothing; every change goes through
// its own route, which checks again.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const principal = await currentPrincipal(request);
		const permissions = principal?.permissions ?? new Set<string>();
		const auditor = !!principal?.auditor;
		const may = (key: string) => !auditor && allows(permissions, key);
		const data = await complianceCommandCenter(tenantId, {
			auditor,
			canReadRisks: allows(permissions, "risk.read"),
			canReadInventory: allows(permissions, "inventory.read"),
			canViewHolds: !auditor && allows(permissions, "compliance.legalhold.view"),
			canDecideApps: may("inventory.manage"),
			canManageFindings: may("compliance.findings.manage"),
			canPlaceHold: may("compliance.legalhold.create"),
			canReleaseHold: may("compliance.legalhold.release"),
			canExportEvidence: allows(permissions, "compliance.evidence.export"),
		});
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Compliance command center could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
