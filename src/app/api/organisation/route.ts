import {
	createOrganisation,
	getOrganisationsByUser,
} from "@/lib/organisation";
import asaw from "@/utils/asaw";
import { errorResponse } from "@/helpers/server/response";
import getMessage from "@/constants/messages";
// SHIELD: refused while a self-hosted licence is read-only.
import { withLicensedChange } from "@/lib/licensing/enforcement";
// SHIELD: plans — sign-up throttles in the hosted SaaS (no-op elsewhere).
import { isOrganisationIntent, refuseOrganisationSignup } from "@/lib/billing/signup-limits";

export async function GET() {
	const [err, res] = await asaw(getOrganisationsByUser());
	if (err)
		return errorResponse(err);

	return Response.json(res);
}

async function POSTHandler(request: Request) {
	// SHIELD: malformed JSON is a 400, not an unhandled throw.
	let formData: { name?: unknown; plan?: unknown };
	try {
		formData = await request.json();
	} catch {
		return errorResponse(getMessage().MALFORMED_INPUTS);
	}
	const name = typeof formData?.name === "string" ? formData.name.trim() : "";

	if (!name) {
		return errorResponse("Name is required");
	}

	// SHIELD: plans — "personal" (Just me) or "team" (My team); hosted SaaS only.
	const intent = isOrganisationIntent(formData?.plan) ? formData.plan : "team";
	const refused = await refuseOrganisationSignup({ request, intent });
	if (refused) return refused;

	const [err, res] = await asaw(createOrganisation(name));

	if (err)
		return errorResponse(err);

	return Response.json(res);
}

// SHIELD: licence check only. Not withAudit: its closing-organisation refusal would stop someone whose only organisation is closing from starting a new one; not a permission wrapper: creating a first organisation happens before any membership exists.
export const POST = withLicensedChange(POSTHandler);
