// SHIELD: AI intake — stored rows as the screens, exports and evidence read
// them, the list's filters and its counts. Pure.

import { RISK_RATINGS, type RiskRating } from "@/lib/platform/governance/inventory/types";
// SHIELD: EU AI Act Art. 5 screening.
import { storedScreening } from "@/lib/platform/governance/eu-ai-act/types";
import type { IntakeFilters } from "./input";
import {
	AWAITING_REVIEW,
	INTAKE_LIMITS,
	isIntakeAssetType,
	isIntakeDataCategory,
	isIntakeStatus,
	type IntakeEffect,
	type IntakeEvent,
	type IntakeEventAction,
	type IntakeSummary,
	type IntakeView,
} from "./types";

const DAY_MS = 86_400_000;

export type IntakeRow = {
	id: string;
	requesterUserId: string;
	assetType: string;
	assetKey: string | null;
	name: string;
	vendor: string;
	purpose: string;
	useCase: string;
	dataCategories: string[];
	users: string;
	justification: string;
	requestedDays: number;
	status: string;
	infoQuestion: string;
	infoAnswer: string;
	riskRating: string | null;
	owner: string;
	conditions: string;
	decisionExpiresAt: Date | null;
	rejectionReason: string;
	reviewerUserId: string | null;
	decidedAt: Date | null;
	effects: unknown;
	riskId: string | null;
	/** SHIELD: EU AI Act Art. 5 — the screening, when the request was screened. */
	prohibitedScreening?: unknown;
	createdAt: Date;
	updatedAt: Date;
};

export type IntakeEventRow = { id: string; action: string; fromStatus: string | null; toStatus: string; changed: string[]; actorUserId: string | null; createdAt: Date };

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

const EFFECT_KINDS = ["inventory", "approved_models", "risk"];
const EFFECT_OUTCOMES = ["applied", "unchanged", "skipped", "failed"];

/** The stored effects, keeping only well-formed entries. */
export function readEffects(raw: unknown): IntakeEffect[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((e): e is IntakeEffect => !!e && typeof e === "object" && EFFECT_KINDS.includes((e as IntakeEffect).kind) && EFFECT_OUTCOMES.includes((e as IntakeEffect).outcome))
		.map((e) => ({ kind: e.kind, outcome: e.outcome, code: typeof e.code === "string" ? e.code.slice(0, 64) : "" }));
}

/** Waiting for a reviewer since longer than the review target. */
export function reviewOverdue(status: string, since: Date, now: Date): boolean {
	return (AWAITING_REVIEW as readonly string[]).includes(status) && now.getTime() - since.getTime() > INTAKE_LIMITS.reviewTargetDays * DAY_MS;
}

export function toIntakeView(row: IntakeRow, now = new Date()): IntakeView {
	const status = isIntakeStatus(row.status) ? row.status : "submitted";
	const expires = row.decisionExpiresAt;
	const screening = storedScreening(row.prohibitedScreening);
	return {
		id: row.id,
		requesterUserId: row.requesterUserId,
		assetType: isIntakeAssetType(row.assetType) ? row.assetType : "tool",
		assetKey: row.assetKey,
		name: row.name,
		vendor: row.vendor,
		purpose: row.purpose,
		useCase: row.useCase,
		dataCategories: row.dataCategories.filter(isIntakeDataCategory),
		users: row.users,
		justification: row.justification,
		requestedDays: row.requestedDays,
		status,
		infoQuestion: row.infoQuestion,
		infoAnswer: row.infoAnswer,
		riskRating: (RISK_RATINGS as readonly string[]).includes(row.riskRating ?? "") ? (row.riskRating as RiskRating) : null,
		owner: row.owner,
		conditions: row.conditions,
		decisionExpiresAt: iso(expires),
		rejectionReason: row.rejectionReason,
		reviewerUserId: row.reviewerUserId,
		decidedAt: iso(row.decidedAt),
		effects: readEffects(row.effects),
		riskId: row.riskId,
		...(screening ? { prohibitedScreening: screening } : {}),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		expired: status === "approved" && !!expires && expires.getTime() <= now.getTime(),
		// Measured from submission: a question asked and answered does not restart the clock.
		reviewOverdue: reviewOverdue(status, row.createdAt, now),
	};
}

export function toIntakeEvent(row: IntakeEventRow): IntakeEvent {
	return {
		id: row.id,
		action: row.action as IntakeEventAction,
		fromStatus: isIntakeStatus(row.fromStatus) ? row.fromStatus : null,
		toStatus: isIntakeStatus(row.toStatus) ? row.toStatus : "submitted",
		changed: row.changed,
		actorUserId: row.actorUserId,
		at: row.createdAt.toISOString(),
	};
}

export function summariseIntake(requests: IntakeView[], now = new Date()): IntakeSummary {
	const soon = now.getTime() + INTAKE_LIMITS.expiringWithinDays * DAY_MS;
	const count = (status: string) => requests.filter((r) => r.status === status).length;
	return {
		total: requests.length,
		awaitingReview: requests.filter((r) => (AWAITING_REVIEW as readonly string[]).includes(r.status)).length,
		moreInfo: count("more_info"),
		approved: count("approved"),
		rejected: count("rejected"),
		withdrawn: count("withdrawn"),
		reviewOverdue: requests.filter((r) => r.reviewOverdue).length,
		expiringSoon: requests.filter((r) => {
			if (r.status !== "approved" || !r.decisionExpiresAt || r.expired) return false;
			return Date.parse(r.decisionExpiresAt) <= soon;
		}).length,
	};
}

export function filterIntake(requests: IntakeView[], filters: IntakeFilters, userId: string | null): IntakeView[] {
	const q = filters.q?.toLowerCase();
	return requests.filter((r) => {
		if (filters.status === "open" ? !["submitted", "in_review", "more_info"].includes(r.status) : filters.status && r.status !== filters.status) return false;
		if (filters.mine && r.requesterUserId !== userId) return false;
		if (filters.type && r.assetType !== filters.type) return false;
		if (q && !r.name.toLowerCase().includes(q) && !r.vendor.toLowerCase().includes(q) && !(r.assetKey ?? "").toLowerCase().includes(q)) return false;
		return true;
	});
}
