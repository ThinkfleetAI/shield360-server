import getMessage from "@/constants/messages";
import type { SecurityRule } from "@/lib/security/rules/model";
import { MAX_REAL_SAMPLES } from "./queries";
import type { ReplayView } from "./types";

// SHIELD: AI Defense — replay: a rule over the last 24 hours, in words. Pure:
// the service runs the query (queries.ts) and hands the row here.
//
// A block or challenge "would have blocked N attacks and M likely real users";
// an exclusion (disable or allow) "would have let through N requests: M from
// likely real users and K from other clients"; a RASP-only rule counts attack
// attempts RASP saw, since runtime events carry no client to tell users apart.

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
const str = (v: unknown, max = 64) => (typeof v === "string" ? v.slice(0, max) : v === null || v === undefined ? "" : String(v).slice(0, max));

export const relaxes = (rule: SecurityRule) => rule.action.type === "disable" || rule.action.type === "allow";

export function edgeReplay(rule: SecurityRule, row: Record<string, unknown> | undefined, windowHours = 24): ReplayView {
	const m = getMessage();
	const matched = num(row?.matched);
	const attacks = num(row?.attacks);
	const realUsers = num(row?.realUsers);
	const realUserRequests = num(row?.realUserRequests);
	const samples = (Array.isArray(row?.samples) ? row!.samples : []).slice(0, MAX_REAL_SAMPLES).map((s) => {
		const t = Array.isArray(s) ? s : s && typeof s === "object" ? Object.values(s as object) : [];
		// Networks only (Edge reports a /24 unless full addresses are on); never a full address here.
		return { client: str(t[0]) || "—", requests: num(t[1]), country: str(t[2], 2) };
	});
	const sentence = relaxes(rule) ? m.WAF_REPLAY_RELAX(matched, realUsers, realUserRequests, attacks, windowHours) : m.WAF_REPLAY_BLOCK(attacks, realUsers, windowHours, rule.action.type === "challenge");
	return { layer: "edge", windowHours, matched, attacks, realUsers, realUserRequests, realUserSamples: samples, sentence };
}

export function raspReplay(rule: SecurityRule, row: Record<string, unknown> | undefined, windowHours = 24): ReplayView {
	const matched = num(row?.matched);
	return { layer: "rasp", windowHours, matched, attacks: matched, realUsers: 0, realUserRequests: 0, realUserSamples: [], sentence: getMessage().WAF_REPLAY_RASP(matched, windowHours, rule.action.type === "block") };
}

export function unavailableReplay(windowHours = 24): ReplayView {
	return { layer: "edge", windowHours, matched: 0, attacks: 0, realUsers: 0, realUserRequests: 0, realUserSamples: [], sentence: getMessage().WAF_REPLAY_UNAVAILABLE };
}
