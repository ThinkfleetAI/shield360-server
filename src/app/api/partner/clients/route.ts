import { withRouteAccess } from "@/lib/access/route-access";
import { getCurrentUser } from "@/lib/session";
import { getCurrentOrganisation } from "@/lib/organisation";
import { parseJsonBody } from "@/utils/request-json";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";

export const dynamic = "force-dynamic";

// SHIELD: MSP partner — client organisation management.
//
// GET  /api/partner/clients — list all client organisations
// POST /api/partner/clients — { name } — provision a new client

async function GETHandler() {
	const user = await getCurrentUser();
	if (!user) return Response.json({ err: "Unauthorized" }, { status: 401 });

	const org = await getCurrentOrganisation();
	if (!org) return Response.json({ err: "No organization" }, { status: 400 });

	const { listClientOrganisations } = await import("@/ee/lib/partner/clients");
	const clients = await listClientOrganisations(org.id, user.id);
	return Response.json(clients);
}

async function POSTHandler(request: Request) {
	const readOnly = await refuseWhenReadOnly(request);
	if (readOnly) return readOnly;

	const user = await getCurrentUser();
	if (!user) return Response.json({ err: "Unauthorized" }, { status: 401 });

	const org = await getCurrentOrganisation();
	if (!org) return Response.json({ err: "No organization" }, { status: 400 });

	const parsed = await parseJsonBody<{ name: string }>(request, "Invalid JSON body.");
	if (!parsed.ok) return parsed.response;
	if (typeof parsed.data.name !== "string" || !parsed.data.name.trim()) {
		return Response.json({ err: "A name is required." }, { status: 400 });
	}

	const { provisionClientOrganisation } = await import("@/ee/lib/partner/clients");
	const client = await provisionClientOrganisation(org.id, user.id, parsed.data.name);
	return Response.json(client, { status: 201 });
}

export const GET = withRouteAccess("partner.view", GETHandler, { organisationWide: true });
export const POST = withRouteAccess("partner.manage", POSTHandler, { organisationWide: true });
