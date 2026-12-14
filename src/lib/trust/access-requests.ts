import { isWorkEmail, leadText } from "@/lib/demo/leads";

// SHIELD: trust center — the access-request form, as the server reads it.
//
// Only what is needed to decide a request: a name, a work email, a company, a
// short reason, the request-only policies asked for and the NDA
// acknowledgement. A hidden field people never see catches simple bots, as
// on the demo and toolkit forms; the Bot Check token is read by the route.

export type AccessRequestInput = { name: string; email: string; company: string; reason: string; policies: string[] };

export type AccessRequestParse =
	| { ok: true; value: AccessRequestInput; botCheck: string | null }
	| { ok: false; reason: "invalid" | "work-email" | "nda" | "spam" };

export const ACCESS_REQUEST_LIMITS = { name: 120, email: 254, company: 160, reason: 1000, policies: 20, bodyBytes: 16 * 1024 } as const;

/** The widget's hidden field. */
export const BOT_CHECK_FIELD = "s360-bot-check-response";

/** Checks what the form sent against the policies that may be asked for. Unknown fields are ignored. */
export function parseAccessRequest(body: unknown, requestable: ReadonlySet<string>): AccessRequestParse {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, reason: "invalid" };
	const input = body as Record<string, unknown>;
	if (typeof input.website === "string" && input.website.trim()) return { ok: false, reason: "spam" };

	const name = leadText(input.name, ACCESS_REQUEST_LIMITS.name);
	const email = leadText(input.email, ACCESS_REQUEST_LIMITS.email)?.toLowerCase() ?? null;
	const company = leadText(input.company, ACCESS_REQUEST_LIMITS.company);
	const reason = input.reason === undefined || input.reason === "" ? "" : leadText(input.reason, ACCESS_REQUEST_LIMITS.reason);
	if (!name || !email || !company || reason === null) return { ok: false, reason: "invalid" };

	const raw = input.policies;
	if (!Array.isArray(raw) || raw.length === 0 || raw.length > ACCESS_REQUEST_LIMITS.policies) return { ok: false, reason: "invalid" };
	if (!raw.every((slug) => typeof slug === "string" && requestable.has(slug))) return { ok: false, reason: "invalid" };
	const policies = Array.from(new Set(raw as string[]));

	if (input.nda !== true) return { ok: false, reason: "nda" };
	if (!isWorkEmail(email)) return { ok: false, reason: "work-email" };

	const token = input[BOT_CHECK_FIELD];
	return { ok: true, value: { name, email, company, reason, policies }, botCheck: typeof token === "string" && token ? token : null };
}
