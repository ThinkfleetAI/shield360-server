import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseConnection } from "@/lib/managed/relay/protocol";
import { connectRelay } from "@/lib/managed/relay/store";
import { managedProviders } from "@/lib/managed/providers";
import { managedCaller, managedFailure } from "@/lib/managed/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: managed relay.
//
// POST /api/managed/relay/connect { connection: "S360C1.…", providerKey? }
//   Connect the organisation's relay to the provider's operator console with
//   the connection string the provider gave: the console's address, this
//   customer's id there, a one-time enrolment code and the console's public
//   key, which is pinned here. A fresh key pair is made for this install. The
//   relay starts switched off; nothing is sent until an admin turns it on.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? (parsed.data as Record<string, unknown>) : null;
	const info = parseConnection(body?.connection);
	if (!info) return Response.json({ err: m.MANAGED_RELAY_CONNECTION_INVALID }, { status: 400 });
	const providers = managedProviders();
	const provider = body?.providerKey === undefined ? providers[0] : providers.find((p) => p.key === body.providerKey);
	if (!provider) return Response.json({ err: m.MANAGED_UNKNOWN_PROVIDER }, { status: 400 });
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	try {
		const status = await connectRelay({ userId: caller.userId, organisationId: caller.organisationId }, info, provider.key);
		return Response.json({ data: status }, { status: 201 });
	} catch (err) {
		return managedFailure(err, "Managed relay could not be connected");
	}
}

// Connecting the relay, like letting a provider in, needs the managed service on the plan.
export const POST = withRouteAccess("managed_service.manage", POSTHandler, { organisationWide: true, feature: "managed_service" });
