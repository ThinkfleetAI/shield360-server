import prisma from "@/lib/prisma";
import { withRouteAccess } from "@/lib/access/route-access";
import { callerConnector } from "@/lib/platform/end-customers/base316/route";
import { withCustomerCaller } from "@/lib/platform/end-customers/route";
import type { UsagePushLogRow } from "@/lib/platform/end-customers/shared";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/costs/customers/base316/pushes?connectorId= — the latest
// usage pushes of a Base316 connector to the caller's environment.

async function GETHandler(request: Request) {
	const connectorId = new URL(request.url).searchParams.get("connectorId");
	return withCustomerCaller(request, async (caller) => {
		const row = await callerConnector(caller, connectorId);
		const rows = await prisma.endCustomerUsagePush.findMany({
			where: { connectorId: row.id, databaseConfigId: caller.databaseConfigId },
			orderBy: [{ periodStart: "desc" }, { customerId: "asc" }],
			take: 200,
			select: { id: true, customerId: true, externalRef: true, periodStart: true, periodEnd: true, unit: true, quantity: true, status: true, error: true, createdAt: true },
		});
		return rows.map(
			(r): UsagePushLogRow => ({ ...r, periodStart: r.periodStart.toISOString(), periodEnd: r.periodEnd.toISOString(), createdAt: r.createdAt.toISOString() })
		);
	});
}

export const GET = withRouteAccess("costs.read", GETHandler);
