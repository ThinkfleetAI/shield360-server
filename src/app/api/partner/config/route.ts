import { withRouteAccess } from "@/lib/access/route-access";
import { getCurrentUser } from "@/lib/session";
import { getCurrentOrganisation } from "@/lib/organisation";
import { parseJsonBody } from "@/utils/request-json";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";

export const dynamic = "force-dynamic";

// SHIELD: MSP partner — white-label configuration and provisioning limits.
//
// GET /api/partner/config — read the partner's config
// PUT /api/partner/config — update it

async function GETHandler() {
	const user = await getCurrentUser();
	if (!user) return Response.json({ err: "Unauthorized" }, { status: 401 });

	const org = await getCurrentOrganisation();
	if (!org) return Response.json({ err: "No organization" }, { status: 400 });

	const { getPartnerConfig } = await import("@/ee/lib/partner/clients");
	const config = await getPartnerConfig(org.id, user.id);
	return Response.json(config ?? {});
}

async function PUTHandler(request: Request) {
	const readOnly = await refuseWhenReadOnly(request);
	if (readOnly) return readOnly;

	const user = await getCurrentUser();
	if (!user) return Response.json({ err: "Unauthorized" }, { status: 401 });

	const org = await getCurrentOrganisation();
	if (!org) return Response.json({ err: "No organization" }, { status: 400 });

	interface PartnerConfigBody {
		brandName?: string | null;
		logoUrl?: string | null;
		primaryColor?: string | null;
		supportEmail?: string | null;
		supportUrl?: string | null;
		maxClients?: number | null;
		maxSeatsPerClient?: number | null;
	}
	const parsed = await parseJsonBody<PartnerConfigBody>(request, "Invalid request body.");
	if (!parsed.ok) return parsed.response;
	const body = parsed.data;

	const stringOrNull = (v: unknown) => v === null || typeof v === "string";
	const intOrNull = (v: unknown) => v === null || (typeof v === "number" && Number.isInteger(v));

	if (body.brandName !== undefined && !stringOrNull(body.brandName)) {
		return Response.json({ err: "brandName must be a string or null." }, { status: 400 });
	}
	if (body.logoUrl !== undefined && !stringOrNull(body.logoUrl)) {
		return Response.json({ err: "logoUrl must be a string or null." }, { status: 400 });
	}
	if (body.primaryColor !== undefined && !stringOrNull(body.primaryColor)) {
		return Response.json({ err: "primaryColor must be a string or null." }, { status: 400 });
	}
	if (body.supportEmail !== undefined && !stringOrNull(body.supportEmail)) {
		return Response.json({ err: "supportEmail must be a string or null." }, { status: 400 });
	}
	if (body.supportUrl !== undefined && !stringOrNull(body.supportUrl)) {
		return Response.json({ err: "supportUrl must be a string or null." }, { status: 400 });
	}
	if (body.maxClients !== undefined && !intOrNull(body.maxClients)) {
		return Response.json({ err: "maxClients must be an integer or null." }, { status: 400 });
	}
	if (body.maxSeatsPerClient !== undefined && !intOrNull(body.maxSeatsPerClient)) {
		return Response.json({ err: "maxSeatsPerClient must be an integer or null." }, { status: 400 });
	}

	const { updatePartnerConfig } = await import("@/ee/lib/partner/clients");
	await updatePartnerConfig(org.id, user.id, body);
	return Response.json({ success: true });
}

export const GET = withRouteAccess("partner.view", GETHandler, { organisationWide: true });
export const PUT = withRouteAccess("partner.settings.manage", PUTHandler, { organisationWide: true });
