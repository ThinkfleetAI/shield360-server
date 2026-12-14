import getMessage from "@/constants/messages";
import { organisationOfConfig, writeAuditEvent, type AuditOutcome } from "@/lib/audit/record";
import { refuseEnrolmentWhenLicenseReadOnly } from "@/lib/licensing/enforcement";
import { enrollEdge, parseEdgeEnrollInput } from "@/lib/platform/edge/store";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { clientAddress } from "@/lib/ratelimit/client-ip";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/edge/enroll — a Shield360 Edge instance exchanges an
// Edge enrollment token for its own collector token (kind "edge"), shown
// once. No session: the enrollment token is the credential, looked up by its
// hash. Every enrollment, and every refusal of a known token, is audited
// against the token's environment, never with a secret.

const PATH = "/api/edge/enroll";
// An enrollment body is a token, a name, a host name and a version.
const MAX_BODY = 4 * 1024;
// Per client address: enough for a fleet starting behind one NAT, not for
// hammering the token lookup (or the audit log with a known revoked token).
const PER_MINUTE = 30;

async function audit(
	request: Request,
	outcome: AuditOutcome,
	status: number,
	databaseConfigId: string,
	tokenId: string,
	instanceId?: string,
	name?: string
) {
	await writeAuditEvent(
		{
			category: "auth",
			action: "edge.enroll",
			outcome,
			status,
			method: "POST",
			path: PATH,
			targetType: "edge_instance",
			targetId: instanceId,
			metadata: { enrollmentTokenId: tokenId, instanceName: name },
		},
		{
			actorType: "system",
			actorId: instanceId,
			databaseConfigId,
			organisationId: await organisationOfConfig(databaseConfigId).catch(() => undefined),
		},
		request
	);
}

export async function POST(request: Request) {
	const m = getMessage();
	const limit = await getLimiter().consume(`edge-enroll:${clientAddress(request.headers) || "unknown"}`, PER_MINUTE, 60_000);
	if (!limit.allowed) {
		return Response.json(
			{ err: m.EDGE_ENROLL_RATE_LIMITED },
			{ status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } }
		);
	}
	const declared = Number(request.headers.get("content-length") || 0);
	if (declared > MAX_BODY) return Response.json({ err: m.EDGE_ENROLL_MALFORMED }, { status: 413 });
	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY) return Response.json({ err: m.EDGE_ENROLL_MALFORMED }, { status: 413 });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.EDGE_ENROLL_MALFORMED }, { status: 400 });
	}
	const input = parseEdgeEnrollInput(body);
	if (!input) return Response.json({ err: m.EDGE_ENROLL_MALFORMED }, { status: 400 });

	// A self-hosted deployment whose licence has lapsed enrolls nothing new.
	const unlicensed = await refuseEnrolmentWhenLicenseReadOnly();
	if (unlicensed) return unlicensed;

	const result = await enrollEdge(input);
	if (!result.ok) {
		if (result.reason !== "invalid") {
			await audit(request, "denied", 401, result.databaseConfigId, result.tokenId, undefined, input.name);
		}
		const err =
			result.reason === "revoked"
				? m.EDGE_ENROLL_REVOKED_TOKEN
				: result.reason === "expired"
					? m.EDGE_ENROLL_EXPIRED_TOKEN
					: m.EDGE_ENROLL_INVALID_TOKEN;
		return Response.json({ err }, { status: 401 });
	}
	await audit(request, "success", 200, result.databaseConfigId, result.tokenId, result.instanceId, input.name);
	return Response.json({ instanceId: result.instanceId, collectorId: result.collectorId, token: result.token });
}
