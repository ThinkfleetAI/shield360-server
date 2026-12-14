import type { RiskCandidate } from "./rules";
import type { RiskStatus } from "./types";

// What a run of the risk scan does with what the rules found, decided before
// anything is written so the decisions are tested on their own:
//
// - a finding with no risk yet creates one, open;
// - an open risk, or one being treated, gets fresh evidence and likelihood
//   (impact, owner, treatment and status are what people set, and stay);
// - a closed risk stays closed unless the evidence was observed after it was
//   closed, when it reopens with that evidence;
// - an accepted risk is not touched while its acceptance stands. When the
//   acceptance runs out it reopens and an alert is raised (lapsedAcceptances),
//   and from then on it is refreshed like any open risk.

export type StoredRisk = {
	id: string;
	autoKey: string | null;
	status: RiskStatus;
	closedAt: Date | null;
	acceptanceExpiresAt: Date | null;
};

export type RiskPlan = {
	create: RiskCandidate[];
	refresh: { id: string; candidate: RiskCandidate }[];
	reopen: { id: string; candidate: RiskCandidate }[];
	/** Left alone: accepted, or closed with nothing new since. */
	unchanged: number;
};

export function planAutoRisks(existing: StoredRisk[], candidates: RiskCandidate[]): RiskPlan {
	const byKey = new Map(existing.filter((r) => r.autoKey).map((r) => [r.autoKey as string, r]));
	const plan: RiskPlan = { create: [], refresh: [], reopen: [], unchanged: 0 };
	for (const candidate of candidates) {
		const risk = byKey.get(candidate.autoKey);
		if (!risk) {
			plan.create.push(candidate);
			continue;
		}
		if (risk.status === "open" || risk.status === "treating") {
			plan.refresh.push({ id: risk.id, candidate });
			continue;
		}
		if (risk.status === "closed") {
			const seen = candidate.evidenceLastAt?.getTime() ?? -Infinity;
			if (risk.closedAt && seen > risk.closedAt.getTime()) plan.reopen.push({ id: risk.id, candidate });
			else plan.unchanged += 1;
			continue;
		}
		// Accepted: lapsedAcceptances reopens it once the acceptance runs out.
		plan.unchanged += 1;
	}
	return plan;
}

/** Accepted risks whose acceptance has run out (an accepted risk without an expiry is treated as run out). */
export function lapsedAcceptances<T extends Pick<StoredRisk, "status" | "acceptanceExpiresAt">>(risks: T[], now: Date): T[] {
	return risks.filter((r) => r.status === "accepted" && (!r.acceptanceExpiresAt || r.acceptanceExpiresAt.getTime() <= now.getTime()));
}
