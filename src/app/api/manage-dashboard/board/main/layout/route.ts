import { getMainDashboard } from "@/lib/platform/manage-dashboard/board";
import { NextRequest } from "next/server";
// SHIELD: dashboard permissions (withRouteAccess also applies the module gate).
import { withRouteAccess } from "@/lib/access/route-access";

async function moduleGatedGET(_: NextRequest) {
	const res = await getMainDashboard(true);
	return Response.json(res);
}

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
export const GET = withRouteAccess("dashboard.read", moduleGatedGET);
