import getMessage from "@/constants/messages";
import { organisationOfConfig } from "@/lib/audit/record";
import { hostCaller, json, readBody } from "@/lib/platform/host-agent/http";
import { parseHeartbeat } from "@/lib/platform/host-agent/model";
import { getHostSettings, heartbeatReply, hostOf, recordHeartbeat } from "@/lib/platform/host-agent/store";
import { crumbSecretFor } from "@/lib/platform/edge/honeypots-store";
import { learnHostOutbound, outboundProfilesFor, parseOutbound } from "@/lib/platform/host-agent/outbound";
import { servedDirsFor } from "@/lib/security/uploads/store";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/host-agent/heartbeat — a host agent says what it can see
// on its machine (sensor coverage, listening ports, decoys, the actions in
// force), with its own collector token (kind "host"), and reads back the
// organization's response settings, its fingerprint and the environment's
// crumb secret (shared with Edge, so its decoys and Edge's crumbs are one
// trail). Names and numbers only.

const MAX_BODY = 128 * 1024;

export async function POST(request: Request) {
	const m = getMessage();
	const caller = await hostCaller(request);
	if (caller instanceof Response) return caller;
	const read = await readBody(request, MAX_BODY);
	if (!read.ok) return json({ err: m.HA_MALFORMED }, read.status);
	const beat = parseHeartbeat(read.body);
	if (!beat) return json({ err: m.HA_MALFORMED }, 400);
	const host = await hostOf(caller);
	await recordHeartbeat(host, beat);
	const organisationId = await organisationOfConfig(caller.databaseConfigId);
	if (!organisationId) return json({ err: m.HA_NOT_HOST }, 403);
	// Without the secret (it could not be read or made) the host keeps minting with its own key.
	const secret = await crumbSecretFor(caller.databaseConfigId).catch(() => null);
	// Outbound destinations teach the behavior engine; its profiles go back (none: the host keeps its own baseline).
	await learnHostOutbound(host, organisationId, parseOutbound((read.body as Record<string, unknown>).outbound));
	const outboundProfiles = await outboundProfilesFor(host).catch(() => undefined);
	// The environment's servedDirs (Uploads settings); none: the host searches the usual web roots.
	const servedDirs = await servedDirsFor(caller.databaseConfigId).catch(() => []);
	return json({ ...heartbeatReply(host, await getHostSettings(organisationId), secret, servedDirs), ...(outboundProfiles ? { outboundProfiles } : {}) });
}
