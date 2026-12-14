import { BOT_CHECK_ERRORS } from "@/lib/platform/bot-check/types";
import { trustBotCheck } from "./config";

// SHIELD: trust center — the access-request form's Shield360 Bot Check.
//
// The token is checked in process with the trust site's secret, exactly as a
// customer's server checks one through /api/bot-check/siteverify. Only a
// person passes: "human", or "signed_in" (a Shield360 session on this
// deployment's own site). A likely bot, an unknown verdict (the work done
// without the widget) and an agent are refused, whichever mode the site is in.
// Without a configured site the form is off ("unavailable"): it never accepts
// requests unguarded.

export type BotCheckOutcome = "pass" | "fail" | "unavailable";

const PERSON_VERDICTS = new Set(["human", "signed_in"]);

export async function verifyTrustBotCheck(token: string | null, address: string | null, env: Record<string, string | undefined> = process.env): Promise<BotCheckOutcome> {
	const site = trustBotCheck(env);
	if (!site) return "unavailable";
	if (!token) return "fail";
	const { siteverify } = await import("@/lib/platform/bot-check/verify");
	const answer = await siteverify({ secret: site.secret, response: token, ...(address ? { remoteip: address } : {}) }, new Date(), { address });
	// "Could not judge" (a fault, a rate limit) and a secret the server refuses are not the visitor's doing.
	const codes = answer.body["error-codes"];
	if (answer.status === 429 || codes.includes(BOT_CHECK_ERRORS.internal) || codes.includes(BOT_CHECK_ERRORS.invalidSecret)) return "unavailable";
	return answer.body.success && PERSON_VERDICTS.has(answer.body.verdict) ? "pass" : "fail";
}
