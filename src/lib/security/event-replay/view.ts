import type getMessage from "@/constants/messages";
import { AI_CHECK_MESSAGE_KEYS, AI_ENFORCED_ACTIONS, type ReplayStep, type SecurityEventDetail, type SecurityEventReplay, type SessionRequest } from "@/lib/security/event-replay/shared";

// SHIELD: security event replay — the event and its steps in words, for the
// page and its player. Pure and client-safe.

type Messages = ReturnType<typeof getMessage>;

export type PlayerTone = "neutral" | "warn" | "stop" | "ok";
export type WordedStep = { id: string; at: string; label: string; title: string; detail?: string; tone: PlayerTone; current?: boolean };

const ENFORCED = new Set<string>(AI_ENFORCED_ACTIONS);

export const isEnforced = (event: SecurityEventDetail): boolean =>
	event.waf ? event.waf.row.decision === "blocked" : event.rasp ? event.rasp.decision === "blocked" : ENFORCED.has(event.ai?.action ?? "");

export function attackLabel(event: SecurityEventDetail, m: Messages): string {
	// SHIELD: security event page — an Edge event is named by the Edge rule that matched (WAF, AI attack agent, rate limit, ...).
	if (event.waf) return m.EDGE_REPORT_RULE_LABELS[event.waf.row.rule] || event.waf.row.rule || m.EDGE_REPORT_CATEGORY_LABELS[event.waf.row.category] || "";
	if (event.rasp) return m.RASP_ATTACK_LABELS[event.rasp.attack] || event.rasp.attack;
	const kind = event.ai?.kind ?? "";
	return m.AI_SECURITY_KIND_LABELS[kind] || kind;
}

export function checkLabel(check: string, m: Messages): string {
	return m.AI_SECURITY_CHECK_LABELS[AI_CHECK_MESSAGE_KEYS[check] || ""] || check;
}

/** Where the event happened, as "GET /users/:id". */
export const whereOf = (event: SecurityEventDetail): string =>
	event.waf
		? [event.waf.row.method, `${event.waf.row.serverAddress}${event.waf.row.path ? ` ${event.waf.row.path}` : ""}`.trim() || event.waf.row.route].filter(Boolean).join(" ")
		: [event.rasp?.method, event.rasp?.route].filter(Boolean).join(" ");

/** The event in one plain sentence. */
export function eventSummary(event: SecurityEventDetail, m: Messages): string {
	const app = event.app || m.COMMAND_VIEW_NO_APP;
	if (event.waf) return m.SECURITY_EVENT_SUMMARY_WAF(attackLabel(event, m), event.waf.row.decision, app, whereOf(event));
	if (event.rasp) return m.SECURITY_EVENT_SUMMARY_RASP(attackLabel(event, m), event.rasp.decision, app, whereOf(event));
	const action = m.AI_SECURITY_ACTION_LABELS[event.ai?.action ?? ""] || event.ai?.action || "";
	return m.SECURITY_EVENT_SUMMARY_AI(attackLabel(event, m), action, app, isEnforced(event));
}

function toneOf(step: ReplayStep, enforced: boolean): PlayerTone {
	if (step.kind === "outcome") return enforced ? "ok" : "stop";
	if (step.kind === "check") return "warn";
	if (step.kind === "edge_event") return step.decision === "blocked" ? "ok" : "warn";
	if (step.error || (step.status ?? 0) >= 500) return "stop";
	return "neutral";
}

/** This request's steps in words. */
export function requestPlayerSteps(replay: Pick<SecurityEventReplay, "event" | "request">, m: Messages): WordedStep[] {
	const { event } = replay;
	const enforced = isEnforced(event);
	return replay.request.steps.map((step) => {
		let title = step.name;
		let detail: string | undefined;
		switch (step.kind) {
			case "edge_request":
				title = m.SECURITY_EVENT_STEP_EDGE_REQUEST(step.method || "", step.path || "");
				detail = step.route || undefined;
				break;
			case "edge_event":
				title = m.SECURITY_EVENT_STEP_EDGE_EVENT(m.EDGE_REPORT_RULE_LABELS[step.rule || ""] || step.rule || "", step.decision || "");
				break;
			case "edge_response":
				title = m.SECURITY_EVENT_STEP_EDGE_RESPONSE(step.decision === "answered", step.status || 0);
				break;
			case "span":
				title = m.SECURITY_EVENT_STEP_SPAN(step.service || "", step.name);
				detail = [step.status ? String(step.status) : "", step.durationMs !== undefined ? m.SECURITY_EVENT_DURATION(step.durationMs) : "", step.error ? m.SECURITY_EVENT_STEP_ERROR : ""]
					.filter(Boolean)
					.join(" · ") || undefined;
				break;
			case "check":
				title = event.rasp ? m.SECURITY_EVENT_STEP_CHECK(attackLabel(event, m), step.rule || "") : `${checkLabel(event.ai?.check ?? "", m)}: ${attackLabel(event, m)}`;
				detail = event.rasp ? [event.rasp.sink, event.rasp.inputKey].filter(Boolean).join(" ← ") || undefined : undefined;
				break;
			case "outcome":
				title = event.waf
					? m.SECURITY_EVENT_STEP_OUTCOME_WAF[event.waf.row.decision] || event.waf.row.decision
					: event.rasp
					? m.SECURITY_EVENT_STEP_OUTCOME[event.rasp.decision] || event.rasp.decision
					: m.SECURITY_EVENT_STEP_OUTCOME_AI(m.AI_SECURITY_ACTION_LABELS[event.ai?.action ?? ""] || event.ai?.action || "");
				break;
		}
		return { id: step.id, at: step.at, label: m.SECURITY_EVENT_LAYER_LABELS[step.layer] || step.layer, title, detail, tone: toneOf(step, enforced), current: step.current };
	});
}

function sessionTone(r: SessionRequest): PlayerTone {
	if (r.decisions.includes("blocked") || (r.answered && r.rules.length)) return "ok";
	if (r.rules.length) return "warn";
	if (r.status >= 500) return "stop";
	return "neutral";
}

/** The client's requests in words, one step each. */
export function sessionPlayerSteps(requests: SessionRequest[], m: Messages): WordedStep[] {
	return requests.map((r, i) => {
		const status = r.answered ? m.SECURITY_EVENT_SESSION_STATUS.answered : r.rules.length ? m.SECURITY_EVENT_SESSION_STATUS.flagged : m.SECURITY_EVENT_SESSION_STATUS.forwarded;
		const rules = Array.from(new Set(r.rules)).map((rule) => m.EDGE_REPORT_RULE_LABELS[rule] || rule);
		return {
			id: `session-${i}-${r.traceId}`,
			at: r.at,
			label: r.current ? m.SECURITY_EVENT_SESSION_CURRENT : m.SECURITY_EVENT_LAYER_LABELS.edge,
			title: [r.method, r.path || r.route].filter(Boolean).join(" ") || r.route,
			detail: [status, r.status ? String(r.status) : "", ...rules].filter(Boolean).join(" · "),
			tone: sessionTone(r),
			current: r.current,
		};
	});
}
