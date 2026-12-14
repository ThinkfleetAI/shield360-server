import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { RELAY_OPT_INS, relayFieldList } from "@/lib/managed/relay/redaction";
import { disconnectRelay, parseRelayChange, relayStatus, updateRelay } from "@/lib/managed/relay/store";
import { managedCaller, managedFailure } from "@/lib/managed/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: managed relay — Settings → Managed service → Relay.
//
// GET    /api/managed/relay
//   Whether the organisation's relay is connected and on, to which console,
//   the key fingerprints, the opt-ins, when it last sent and what came back;
//   and every field that may leave, with the opt-in each needs.
// PUT    /api/managed/relay   { enabled?: boolean, optIns?: ["titles" | "assetNames" | "notes"] }
//   Turn it on (needs a current provider grant and, self-hosted, a licence
//   in force) or off (always, at once), and choose the opt-in fields.
// DELETE /api/managed/relay
//   Disconnect: the console key and this install's key are forgotten.
//
// The organisation is always the caller's current one. A provider's staff
// member can never change it (lib/managed/policy.ts refuses them).

async function GETHandler(request: Request) {
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	try {
		const status = await relayStatus(caller.organisationId);
		return Response.json({ data: { ...status, availableOptIns: RELAY_OPT_INS, fields: relayFieldList() } });
	} catch (err) {
		return managedFailure(err, "Managed relay status could not be read");
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const change = parseRelayChange(parsed.data);
	if (!change) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	try {
		return Response.json({ data: await updateRelay({ userId: caller.userId, organisationId: caller.organisationId }, change) });
	} catch (err) {
		return managedFailure(err, "Managed relay could not be changed");
	}
}

async function DELETEHandler(request: Request) {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	try {
		await disconnectRelay({ userId: caller.userId, organisationId: caller.organisationId });
		return Response.json({ data: { connected: false } });
	} catch (err) {
		return managedFailure(err, "Managed relay could not be disconnected");
	}
}

export const GET = withRouteAccess("managed_service.read", GETHandler, { organisationWide: true });
// Turning it off or disconnecting never needs the plan (a stop must always work): only connecting does.
export const PUT = withRouteAccess("managed_service.manage", PUTHandler, { organisationWide: true });
export const DELETE = withRouteAccess("managed_service.manage", DELETEHandler, { organisationWide: true });
