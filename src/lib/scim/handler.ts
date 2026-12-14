import getMessage from "@/constants/messages";
import { scimError } from "@/lib/scim/protocol";
import type { Outcome } from "@/lib/scim/users";
import type { ScimCaller } from "@/lib/scim/tokens";
import { publicOrigin } from "@/lib/sso/settings";

// SHIELD: SCIM — what every /api/scim/v2 request goes through.
//
//   1. a per-address limit, before the token is even looked at, so guessing
//      tokens is slow;
//   2. the bearer token, which names the organisation (nothing the caller
//      sends can name another one);
//   3. a per-token limit;
//   4. for writes: malformed JSON is a 400, a closing organisation is
//      read-only, and every write — successful or refused — is audited with
//      the token's id, never the token.

const ADDRESS_LIMIT = 600;
const TOKEN_LIMIT = 1200;
const WINDOW_MS = 60_000;

export type ScimContext = { caller: ScimCaller; baseUrl: string; url: URL };

export function scimBaseUrl(): string {
	return `${publicOrigin()}/api/scim/v2`;
}

async function limited(key: string, limit: number): Promise<Response | null> {
	const { getLimiter } = await import("@/lib/ratelimit/limiter");
	const result = await getLimiter().consume(key, limit, WINDOW_MS);
	if (result.allowed) return null;
	return scimError(429, getMessage().SCIM_RATE_LIMITED, "tooMany", { "Retry-After": String(Math.ceil(result.resetMs / 1000)) });
}

async function authenticate(request: Request): Promise<{ caller: ScimCaller } | { refused: Response }> {
	const { clientAddress } = await import("@/lib/ratelimit/client-ip");
	const address = clientAddress(request.headers) || "unknown";
	const byAddress = await limited(`scim:addr:${address}`, ADDRESS_LIMIT);
	if (byAddress) return { refused: byAddress };
	const { authenticateScim } = await import("@/lib/scim/tokens");
	const caller = await authenticateScim(request);
	if (!caller) return { refused: scimError(401, getMessage().SCIM_UNAUTHORIZED, undefined, { "WWW-Authenticate": 'Bearer realm="SCIM"' }) };
	const byToken = await limited(`scim:token:${caller.tokenId}`, TOKEN_LIMIT);
	if (byToken) return { refused: byToken };
	return { caller };
}

/** A read: authenticated and rate limited. */
export function scimRead<P>(handler: (ctx: ScimContext, params: P) => Promise<Response>) {
	return async (request: Request, context: { params: P }) => {
		const auth = await authenticate(request);
		if ("refused" in auth) return auth.refused;
		return handler({ caller: auth.caller, baseUrl: scimBaseUrl(), url: new URL(request.url) }, context?.params);
	};
}

async function audit(request: Request, caller: ScimCaller, method: string, outcome: Outcome | { status: number; action: string }) {
	const { writeAuditEvent, outcomeOf } = await import("@/lib/audit/record");
	const status = "response" in outcome ? outcome.response.status : outcome.status;
	const event = "response" in outcome ? outcome.audit : undefined;
	await writeAuditEvent(
		{
			category: "change",
			action: event?.action || ("action" in outcome ? outcome.action : "scim.request"),
			outcome: outcomeOf(status),
			targetType: event?.targetType,
			targetId: event?.targetId,
			method,
			path: new URL(request.url).pathname,
			status,
			metadata: { ...(event?.metadata || {}), via: "scim", scimTokenId: caller.tokenId },
		},
		{ actorType: "system", actorId: caller.tokenId, actorEmail: `SCIM token …${caller.hint}`, organisationId: caller.organisationId },
		request
	);
}

/** A write: as a read, plus safe JSON parsing, the read-only check and an audit record. */
export function scimWrite<P>(action: string, handler: (ctx: ScimContext, body: unknown, params: P) => Promise<Outcome>, options: { body?: boolean } = {}) {
	return async (request: Request, context: { params: P }) => {
		const auth = await authenticate(request);
		if ("refused" in auth) return auth.refused;
		const { caller } = auth;
		const m = getMessage();
		const method = request.method.toUpperCase();

		const { isOrganisationReadOnly } = await import("@/lib/offboarding/lifecycle");
		if (await isOrganisationReadOnly(caller.organisationId)) {
			await audit(request, caller, method, { status: 403, action });
			return scimError(403, m.SCIM_READ_ONLY);
		}

		let body: unknown = undefined;
		if (options.body !== false) {
			try {
				body = await request.json();
			} catch {
				await audit(request, caller, method, { status: 400, action });
				return scimError(400, m.SCIM_MALFORMED, "invalidSyntax");
			}
		}
		let outcome: Outcome;
		try {
			outcome = await handler({ caller, baseUrl: scimBaseUrl(), url: new URL(request.url) }, body, context?.params);
		} catch (error) {
			console.error("SCIM request failed:", error instanceof Error ? error.message : "unknown error");
			outcome = { response: scimError(500, m.SCIM_FAILED) };
		}
		await audit(request, caller, method, outcome.audit ? outcome : { status: outcome.response.status, action });
		return outcome.response;
	};
}
