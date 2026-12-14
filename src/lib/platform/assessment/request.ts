import { parseResultCode, type AssessmentResult } from "@/lib/platform/assessment/result";

// SHIELD: what the assessment page may send, and where from.
//
// The endpoint is off unless SHIELD360_ASSESSMENT_ORIGINS names the site that
// hosts the page (the hosted deployment sets https://shield360.ai). A
// self-hosted install leaves it unset and the routes answer 404.

type Env = Record<string, string | undefined>;

export type ReportRequest = {
	email: string;
	company: string | null;
	result: AssessmentResult;
	/** Agreed to hear from Shield360 about the result. Separate from the report itself. */
	followUp: boolean;
	/** Asked for one reminder to retake the assessment in 90 days. */
	remind: boolean;
};

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[A-Za-z]{2,}$/;
const MAX_EMAIL = 254;
const MAX_COMPANY = 120;

/** The origins allowed to call, exactly as a browser sends them. */
export function assessmentOrigins(env: Env = process.env): string[] {
	return (env.SHIELD360_ASSESSMENT_ORIGINS || "")
		.split(",")
		.map((o) => o.trim().replace(/\/$/, ""))
		.filter((o) => /^https?:\/\/[^/\s]+$/.test(o));
}

export function assessmentEnabled(env: Env = process.env): boolean {
	return assessmentOrigins(env).length > 0;
}

export function normaliseEmail(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const email = value.trim().toLowerCase();
	if (!email || email.length > MAX_EMAIL || /[\r\n]/.test(email) || !EMAIL.test(email)) return null;
	return email;
}

/**
 * The request, or null when it is malformed. `bot` is true when the hidden
 * field a person never sees was filled in: the caller answers as if it had
 * worked and sends nothing.
 */
export function parseReportRequest(body: unknown): { request: ReportRequest; bot: boolean } | null {
	if (!body || typeof body !== "object" || Array.isArray(body)) return null;
	const input = body as Record<string, unknown>;
	const email = normaliseEmail(input.email);
	const result = parseResultCode(input.result);
	if (!email || !result) return null;
	if (input.company !== undefined && input.company !== null && typeof input.company !== "string") return null;
	const company = typeof input.company === "string" ? input.company.replace(/[\r\n\t]+/g, " ").trim().slice(0, MAX_COMPANY) || null : null;
	const bot = typeof input.website === "string" && input.website.trim() !== "";
	return {
		request: { email, company, result, followUp: input.followUp === true, remind: input.remind === true },
		bot,
	};
}

/** CORS headers for an allowed origin; null for any other. No credentials: nothing here reads a cookie. */
export function assessmentCorsHeaders(request: Pick<Request, "headers">, env: Env = process.env): Record<string, string> | null {
	const origin = request.headers.get("origin");
	if (!origin || !assessmentOrigins(env).includes(origin)) return null;
	return {
		"Access-Control-Allow-Origin": origin,
		"Access-Control-Allow-Methods": "POST, OPTIONS",
		"Access-Control-Allow-Headers": "content-type",
		"Access-Control-Max-Age": "600",
		Vary: "Origin",
	};
}
