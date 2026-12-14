import { withRouteAccess } from "@/lib/access/route-access";
import { dataQueryContract } from "@/lib/platform/data-gateway/contract";

// SHIELD: agent data gateway — the data.query contract.
//
// GET /api/data-gateway/contract — the contract version this gateway speaks,
// the data classes, reason codes and the JSON Schemas of a v1 request, receipt
// and result (lib/platform/data-gateway/contract.ts). The same for every
// environment and tenant: it names no table, agent or value.

async function GETHandler() {
	return Response.json({ data: dataQueryContract() }, { headers: { "Cache-Control": "private, max-age=300" } });
}

export const GET = withRouteAccess("data_gateway.read", GETHandler);
