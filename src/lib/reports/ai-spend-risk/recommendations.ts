import getMessage from "@/constants/messages";
import type { AiSpendRiskData } from "./types";

// SHIELD: the AI spend & risk report's findings and recommendations: fixed
// rules over the report's own figures, so the same data always gives the same
// list in the same order, and every recommendation names the figure behind
// it. No model writes these.

export type Priority = "high" | "medium" | "low";

export type Recommendation = {
	id: string;
	priority: Priority;
	/** What was found, with its figure. */
	finding: string;
	/** What to do about it. */
	action: string;
};

const RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 };

/** The previous period's total may rise this much before it is a finding. */
export const SPEND_RISE_SHARE = 0.25;
/** The bill may differ from the estimate by this share, and by at least VARIANCE_MIN, before it is a finding. */
export const VARIANCE_SHARE = 0.1;
export const VARIANCE_MIN = 25;

export function recommend(data: AiSpendRiskData, money: (v: number) => string): Recommendation[] {
	const m = getMessage();
	const out: Recommendation[] = [];
	const add = (id: string, priority: Priority, finding: string, action: string) => out.push({ id, priority, finding, action });
	const { spend, reconciliation, seats, tools, accounts, dataProtection, injection, budgets, coverage } = data;

	if (coverage && coverage.machines.enrolled + coverage.browsers.enrolled + coverage.proxies.enrolled === 0) {
		add("no_coverage", "high", m.AI_SPEND_RISK_REC_NO_COVERAGE, m.AI_SPEND_RISK_REC_NO_COVERAGE_ACTION);
	}
	if (accounts && accounts.personal + accounts.otherOrg > 0) {
		add("personal_accounts", "high", m.AI_SPEND_RISK_REC_PERSONAL(accounts.riskPeople, accounts.riskMachines), m.AI_SPEND_RISK_REC_PERSONAL_ACTION);
	}
	if (tools && tools.rejectedInUse > 0) {
		add("rejected_in_use", "high", m.AI_SPEND_RISK_REC_REJECTED(tools.rejectedInUse), m.AI_SPEND_RISK_REC_REJECTED_ACTION);
	}
	if (coverage && coverage.guardOn === false) {
		add("guard_off", "high", m.AI_SPEND_RISK_REC_GUARD_OFF, m.AI_SPEND_RISK_REC_GUARD_OFF_ACTION);
	}
	if (dataProtection && dataProtection.events > 0) {
		add(
			"data_protection",
			dataProtection.warnedSent > 0 || dataProtection.blocked > 0 ? "high" : "medium",
			m.AI_SPEND_RISK_REC_DATA(dataProtection.events, dataProtection.blocked, dataProtection.redacted, dataProtection.warned + dataProtection.warnedSent),
			m.AI_SPEND_RISK_REC_DATA_ACTION
		);
	}
	if (injection && injection.events > 0) {
		add(
			"prompt_injection",
			injection.unenforced > 0 ? "high" : "medium",
			m.AI_SPEND_RISK_REC_INJECTION(injection.events, injection.blocked, injection.unenforced),
			m.AI_SPEND_RISK_REC_INJECTION_ACTION
		);
	}
	const over = (budgets || []).filter((b) => b.status === "over").length;
	const atRisk = (budgets || []).filter((b) => b.status === "at_risk").length;
	if (over + atRisk > 0) add("budgets", over > 0 ? "high" : "medium", m.AI_SPEND_RISK_REC_BUDGETS(over, atRisk), m.AI_SPEND_RISK_REC_BUDGETS_ACTION);
	if (tools && tools.notApproved > 0) {
		add("unapproved_tools", "medium", m.AI_SPEND_RISK_REC_UNAPPROVED(tools.notApproved), m.AI_SPEND_RISK_REC_UNAPPROVED_ACTION);
	}
	if (tools && tools.shadow.length > 0) {
		const value = tools.shadow.reduce((sum, s) => sum + s.value, 0);
		add("shadow_ai", "medium", m.AI_SPEND_RISK_REC_SHADOW(tools.shadow.length, value > 0 ? money(value) : ""), m.AI_SPEND_RISK_REC_SHADOW_ACTION);
	}
	if (seats && seats.idleSeats > 0) {
		add("idle_seats", "medium", m.AI_SPEND_RISK_REC_IDLE(seats.idleSeats, seats.idleMonthlyCost > 0 ? money(seats.idleMonthlyCost) : ""), m.AI_SPEND_RISK_REC_IDLE_ACTION);
	}
	if (seats && seats.unassignedSeatCost > 0) {
		add("unassigned_seats", "medium", m.AI_SPEND_RISK_REC_UNASSIGNED(money(seats.unassignedSeatCost)), m.AI_SPEND_RISK_REC_UNASSIGNED_ACTION);
	}
	if (spend && spend.previousTotal && spend.previousTotal > 0 && spend.total / spend.previousTotal - 1 >= SPEND_RISE_SHARE) {
		add("spend_rise", "medium", m.AI_SPEND_RISK_REC_RISE(Math.round((spend.total / spend.previousTotal - 1) * 100)), m.AI_SPEND_RISK_REC_RISE_ACTION);
	}
	if (reconciliation && !reconciliation.connected) {
		add("vendors_not_connected", "medium", m.AI_SPEND_RISK_REC_NOT_CONNECTED, m.AI_SPEND_RISK_REC_NOT_CONNECTED_ACTION);
	}
	if (reconciliation?.connected) {
		const { variance, variancePct } = reconciliation.api;
		if (variancePct !== null && Math.abs(variancePct) >= VARIANCE_SHARE && Math.abs(variance) >= VARIANCE_MIN) {
			add("variance", "medium", m.AI_SPEND_RISK_REC_VARIANCE(Math.round(variancePct * 100), money(Math.abs(variance))), m.AI_SPEND_RISK_REC_VARIANCE_ACTION);
		}
	}
	if (coverage && coverage.silent + coverage.stale > 0) {
		add("silent_collectors", "medium", m.AI_SPEND_RISK_REC_SILENT(coverage.silent, coverage.stale), m.AI_SPEND_RISK_REC_SILENT_ACTION);
	}
	if (budgets && budgets.length === 0 && spend && spend.total > 0) {
		add("no_budgets", "low", m.AI_SPEND_RISK_REC_NO_BUDGETS, m.AI_SPEND_RISK_REC_NO_BUDGETS_ACTION);
	}
	if (spend && spend.unpricedResponses > 0) {
		add("unpriced", "low", m.AI_SPEND_RISK_REC_UNPRICED(spend.unpricedResponses), m.AI_SPEND_RISK_REC_UNPRICED_ACTION);
	}

	// Stable: priority first, then the order the rules are written in.
	return out.map((r, i) => ({ r, i })).sort((a, b) => RANK[a.r.priority] - RANK[b.r.priority] || a.i - b.i).map(({ r }) => r);
}
