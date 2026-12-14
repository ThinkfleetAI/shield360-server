import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { APIKeyCreateError, generateAPIKey, getAllAPIKeys } from "@/lib/platform/api-keys";
import asaw from "@/utils/asaw";
import getMessage from "@/constants/messages";
import { parseJsonBody } from "@/utils/request-json";

async function GETHandler() {
	const res: any = await getAllAPIKeys();
	return Response.json(res);
}

async function POSTHandler(request: Request) {
	const parsed = await parseJsonBody<{ name?: unknown }>(
		request,
		getMessage().MALFORMED_INPUTS
	);
	if (!parsed.ok) return parsed.response;
	const formData = parsed.data;
	const name = typeof formData.name === "string" ? formData.name : "";

	// SHIELD: a refused creation (an Auditor) is a 403, not a bad request;
	// asaw turns errors into strings, so catch the typed refusal first.
	const [err, res]: any = await asaw(
		generateAPIKey(name).catch((error: unknown) => {
			if (error instanceof APIKeyCreateError) return error;
			throw error;
		})
	);
	if (res instanceof APIKeyCreateError) {
		return Response.json({ error: res.message }, { status: res.status });
	}

	if (err) {
		return Response.json(err, {
			status: 400,
		});
	}

	return Response.json(res);
}

export const GET = withCurrentOrganisationPermission(
	"api_key:read",
	GETHandler
);
export const POST = withAudit(
	withCurrentOrganisationPermission("api_key:create", POSTHandler)
);
