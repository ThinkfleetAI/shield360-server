import getMessage from "@/constants/messages";
import { publicOrigin } from "@/lib/sso/settings";

// SHIELD: SAML — helpers the /api/auth/saml routes share.

export const ORGANISATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The SAML sign-in page, with an error code it knows how to explain. */
export function toSignInPage(error: string): Response {
	const url = new URL("/auth/saml", publicOrigin() || "http://localhost");
	url.searchParams.set("error", error);
	return Response.redirect(url.toString(), 303);
}

/** A failed SAML sign-in, in the organisation's audit log. Never the response itself. */
export async function auditSamlFailure(request: Request, organisationId: string, reason: string, email?: string): Promise<void> {
	const { writeAuditEvent } = await import("@/lib/audit/record");
	await writeAuditEvent(
		{ category: "auth", action: "auth.sign-in", outcome: "failed", metadata: { reason: `saml_${reason}`, method: "saml" } },
		{ actorType: "user", actorEmail: email?.slice(0, 256), organisationId },
		request
	);
}

/** One attempt per address per window for the unauthenticated SAML endpoints. */
export async function samlRateLimited(request: Request, bucket: string, limit = 60): Promise<Response | null> {
	const { clientAddress } = await import("@/lib/ratelimit/client-ip");
	const { getLimiter } = await import("@/lib/ratelimit/limiter");
	const address = clientAddress(request.headers) || "unknown";
	const result = await getLimiter().consume(`saml:${bucket}:${address}`, limit, 60_000);
	if (result.allowed) return null;
	return Response.json({ err: getMessage().SAML_RATE_LIMITED }, { status: 429, headers: { "Retry-After": String(Math.ceil(result.resetMs / 1000)) } });
}
