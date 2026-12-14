import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { readCapturePolicy } from "@/lib/platform/capture/store";
import { getGuardFingerprintKey } from "@/lib/platform/collector/policy";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { matchFindingCredential } from "@/lib/platform/connectors/inspection/credential-reveal";
import { parseRevealTarget } from "@/lib/platform/connectors/inspection/reveal";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: credential findings — POST /api/inspection/findings/credential
// { subjectId, field, start, matchHash }: whether the credential behind one
// finding in the current environment can be viewed, and why not when it
// cannot. Never the value: that takes a reason, at
// /api/inspection/findings/credential/reveal. Requires "View captured
// credentials" (compliance.reveal.credentials), as the reveal does.
//
// state: "stored" (in the credential store; `token` is its kind and
// fingerprint token), "not_kept" (the environment does not store
// credentials), "not_captured" (no stored credential matches), "gone" (the
// text no longer holds what was found).

const NO_STORE = { "Cache-Control": "no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const target = parseRevealTarget(parsed.data);
	if (!target) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });

	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403, headers: NO_STORE });

	try {
		const { settings } = await readCapturePolicy(tenantId);
		const outcome = await matchFindingCredential(tenantId, target, settings, getGuardFingerprintKey);
		if (outcome.ok) return Response.json({ data: { state: "stored", token: outcome.match.token } }, { headers: NO_STORE });
		if (outcome.reason === "not_found") return Response.json({ err: m.SENSITIVE_REVEAL_NOT_FOUND }, { status: 404, headers: NO_STORE });
		if (outcome.reason === "not_credential") return Response.json({ err: m.SENSITIVE_REVEAL_NOT_REVEALABLE }, { status: 409, headers: NO_STORE });
		return Response.json({ data: { state: outcome.reason } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Finding credential status failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.FINDING_CREDENTIAL_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const POST = withRouteAccess("compliance.reveal.credentials", POSTHandler, { requireDbConfig: true });
