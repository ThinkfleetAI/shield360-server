import type { ControlsReport, PeriodId } from "@/lib/platform/governance/controls/types";
import type { AssetAssessmentRow } from "@/lib/platform/governance/impact/types";
import type { AiSystemSummary } from "@/lib/platform/governance/ai-systems/types";
import type { FeedCategory, FeedCounts } from "@/lib/platform/compliance/violations-feed";
import type { DataRetentionSettings } from "@/lib/platform/retention/model";

// SHIELD: compliance per app — the shape of one app's compliance view.
// Kept free of server imports so the screen can use it.

/** The sections the view reads on their own; one that fails is named in `unavailable` and the rest is still shown. */
export const APP_SECTIONS = ["controls", "eu_ai_act", "impact", "models", "evaluations", "guard", "retention", "findings"] as const;
export type AppSection = (typeof APP_SECTIONS)[number];

export type AppInventoryRecord = {
	key: string;
	name: string;
	serviceName: string;
	type: string;
	active: boolean;
	firstSeen: string | null;
	lastSeen: string | null;
	owner: string;
	businessOwner: string;
	purpose: string;
	riskRating: string | null;
	/** What the register shows: a recorded decision until it expires, else the approved list's answer. */
	status: string;
	decisionExpiresAt: string | null;
	decisionExpired: boolean;
	reviewedAt: string | null;
	aiSystem: AiSystemSummary | null;
};

export type AppEuObligation = { id: string; title: string; reason: string };

export type AppEuView = {
	/** The organisation recorded its roles (Compliance → EU AI Act). */
	profileConfigured: boolean;
	classified: boolean;
	riskClass: string;
	systemRole: string;
	annexIiiArea: string | null;
	reviewedAt: string | null;
	/** Articles that apply to the organisation because of this app. */
	obligations: AppEuObligation[];
	/** Articles that cannot be decided yet (the app or the profile is unclassified). */
	undecided: number;
};

export type AppImpactView = {
	inScope: boolean;
	/** assessed, overdue or missing; null when the app is not in scope. */
	coverage: "assessed" | "overdue" | "missing" | null;
	row: AssetAssessmentRow | null;
};

export type AppModelUse = { model: string; provider: string; calls: number; approved: boolean };

export type AppModelsView = {
	policyEnabled: boolean;
	calls: number;
	outsideCalls: number;
	models: AppModelUse[];
};

export type AppEvaluationsView = {
	/** The app's model-calling spans in the period, and how many an evaluation covered. */
	spans: number;
	evaluated: number;
	runs: number;
	flagged: number;
	byType: { evaluation: string; runs: number; flagged: number }[];
};

export type AppGuardView = {
	byCategory: Partial<Record<FeedCategory, FeedCounts>>;
	/** Events that were neither blocked nor masked: warned, sent anyway, or not enforceable. */
	through: number;
	total: number;
};

export type AppRetentionView = {
	/** The environment's setting: applies to every app in it. */
	settings: DataRetentionSettings | null;
	logRetentionDays: number | null;
	traceRetentionDays: number | null;
};

export type AppFindingRow = { id: string; title: string; severity: string; status: string; dueDate: string; overdue: boolean; via: "risk" };
export type AppRiskRow = { id: string; title: string; level: string; status: string; owner: string };

export type AppFindingsView = { risks: AppRiskRow[]; findings: AppFindingRow[] };

export type AppComplianceView = {
	generatedAt: string;
	period: { id: PeriodId; start: string; end: string };
	app: AppInventoryRecord;
	controls: ControlsReport | null;
	euAiAct: AppEuView | null;
	impact: AppImpactView | null;
	models: AppModelsView | null;
	evaluations: AppEvaluationsView | null;
	guard: AppGuardView | null;
	retention: AppRetentionView | null;
	findings: AppFindingsView | null;
	unavailable: AppSection[];
};
