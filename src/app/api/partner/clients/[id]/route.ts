import { withRouteAccess } from "@/lib/access/route-access";
import { getCurrentUser } from "@/lib/session";
import { getCurrentOrganisation } from "@/lib/organisation";
import { parseJsonBody } from "@/utils/request-json";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";

export const dynamic = "force-dynamic";

// SHIELD: MSP partner — suspend or reactivate a client organisation.
//
// PATCH /api/partner/clients/:id — { action: "suspend" | "reactivate" }

async function PATCHHandler(
	request: Request,
	{ params }: { params: Promise<{ id: string }> }
) {
	const readOnly = await refuseWhenReadOnly(request);
	if (readOnly) return readOnly;

	const user = await getCurrentUser();
	if (!user) return Response.json({ err: "Unauthorized" }, { status: 401 });

	const org = await getCurrentOrganisation();
	if (!org) return Response.json({ err: "No organization" }, { status: 400 });

	const { id: clientOrgId } = await params;
	if (!clientOrgId) return Response.json({ err: "Missing client ID" }, { status: 400 });

	const parsed = await parseJsonBody<{ action: string }>(request, "Invalid JSON body.");
	if (!parsed.ok) return parsed.response;
	const { action } = parsed.data;
	if (!["suspend", "reactivate"].includes(action)) {
		return Response.json({ err: "action must be 'suspend' or 'reactivate'." }, { status: 400 });
	}

	if (action === "suspend") {
		const { suspendClientOrganisation } = await import("@/ee/lib/partner/clients");
		await suspendClientOrganisation(org.id, clientOrgId, user.id);
	} else {
		const { reactivateClientOrganisation } = await import("@/ee/lib/partner/clients");
		await reactivateClientOrganisation(org.id, clientOrgId, user.id);
	}

	return Response.json({ success: true });
}

export const PATCH = withRouteAccess("partner.manage", PATCHHandler, { organisationWide: true });


// DELETE /api/partner/clients/:id — delete a suspended client org.

async function DELETEHandler(
	_request: Request,
	{ params }: { params: Promise<{ id: string }> }
) {
	const readOnly = await refuseWhenReadOnly(_request);
	if (readOnly) return readOnly;

	const user = await getCurrentUser();
	if (!user) return Response.json({ err: "Unauthorized" }, { status: 401 });

	const org = await getCurrentOrganisation();
	if (!org) return Response.json({ err: "No organization" }, { status: 400 });

	const { id: clientOrgId } = await params;
	if (!clientOrgId) return Response.json({ err: "Missing client ID" }, { status: 400 });

	const { deleteClientOrganisation } = await import("@/ee/lib/partner/clients");
	await deleteClientOrganisation(org.id, clientOrgId, user.id);
	return Response.json({ success: true });
}

export const DELETE = withRouteAccess("partner.manage", DELETEHandler, { organisationWide: true });
