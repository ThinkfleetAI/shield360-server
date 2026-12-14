// SHIELD: NAIC AI system register — the shapes. Kept free of server imports
// so the screens can use them too.
//
// What an insurer records about each AI system or model in the AI inventory
// so it can answer the NAIC AI Risk Evaluation Supplement (Exhibit A's
// inventory columns and Exhibit C's per-model requests), and the company's
// own risk methodology: its materiality threshold and risk criteria, and a
// tiering questionnaire that gives each system an inherent risk tier.
//
// Every profile belongs to an inventory asset by its key (`assetKey`): the
// inventory is the one register. Other governance features read these
// fields by that key.

/** The 13 operation or program areas of Exhibit A, Part One. Labels: NAIC_OPERATION_AREA_LABELS. */
export const OPERATION_AREAS = [
	"marketing",
	"premium_quotes_discounts",
	"underwriting_eligibility",
	"ratemaking",
	"claims",
	"customer_service",
	"utilization_management",
	"fraud_waste_abuse",
	"investment_capital",
	"reserves_valuations",
	"catastrophe_triage",
	"reinsurance",
	"other",
] as const;
export type OperationArea = (typeof OPERATION_AREAS)[number];

/** Exhibit A columns 5–8 and Exhibit C item 3. */
export const MODEL_TYPES = ["glm", "generative", "agentic", "other_ml"] as const;
export type ModelType = (typeof MODEL_TYPES)[number];

/** Generative and agentic AI are what the AI proxy's approved-model list governs. */
export const GENAI_MODEL_TYPES: readonly ModelType[] = ["generative", "agentic"];

/** Exhibit C item 9: Automation, Augmentation or Support, as the Supplement defines them. */
export const DECISION_ROLES = ["automate", "augment", "support"] as const;
export type DecisionRole = (typeof DECISION_ROLES)[number];

/** An AI System is the primary unit; an AI Model is a component of one, or stands alone. */
export const SYSTEM_KINDS = ["system", "model"] as const;
export type SystemKind = (typeof SYSTEM_KINDS)[number];

export const PRODUCTION_STATUSES = ["development", "pilot", "production", "retired"] as const;
export type ProductionStatus = (typeof PRODUCTION_STATUSES)[number];

/** Exhibit C item 5. */
export const DEVELOPMENT_SOURCES = ["internal", "third_party", "mixed"] as const;
export type DevelopmentSource = (typeof DEVELOPMENT_SOURCES)[number];

/** Internally Trained, Externally Trained, or both. */
export const TRAINING_SOURCES = ["internal", "external", "both"] as const;
export type TrainingSource = (typeof TRAINING_SOURCES)[number];

/** The company's risk tiers. */
export const RISK_TIERS = ["high", "moderate", "low"] as const;
export type RiskTier = (typeof RISK_TIERS)[number];

// ---------------------------------------------------------------- tiering questionnaire

export const AUTONOMY_LEVELS = ["none", "bounded", "unbounded"] as const;
export const REVERSIBILITY_LEVELS = ["reversible", "hard", "irreversible"] as const;
export const VOLUME_LEVELS = ["low", "moderate", "high"] as const;
export const DATA_SENSITIVITY_LEVELS = ["none", "consumer", "sensitive"] as const;
export const VENDOR_DEPENDENCE_LEVELS = ["none", "partial", "critical"] as const;

/**
 * The questions the profile does not already answer. Consumer impact,
 * decision role and financial materiality come from the profile itself.
 * Every answer is optional; an unanswered one counts as the lowest and is
 * listed as unanswered.
 */
export type TieringAnswers = {
	/** Whether it acts without a person approving each action. */
	autonomy: (typeof AUTONOMY_LEVELS)[number] | null;
	/** How hard an outcome is to undo. */
	reversibility: (typeof REVERSIBILITY_LEVELS)[number] | null;
	/** How many decisions or transactions it touches. */
	volume: (typeof VOLUME_LEVELS)[number] | null;
	/** Consumer data, or sensitive data (protected classes, medical, financial). */
	dataSensitivity: (typeof DATA_SENSITIVITY_LEVELS)[number] | null;
	vendorDependence: (typeof VENDOR_DEPENDENCE_LEVELS)[number] | null;
	/** The estimated financial exposure, in the materiality threshold's currency; compared with it. */
	financialExposure: number | null;
};

export const EMPTY_ANSWERS: TieringAnswers = {
	autonomy: null,
	reversibility: null,
	volume: null,
	dataSensitivity: null,
	vendorDependence: null,
	financialExposure: null,
};

/** One reason behind a tier: a code (labelled by NAIC_TIER_REASON_LABELS) and the points it adds. */
export type TierReason = { code: string; points: number };

export type TierResult = {
	/** Null until the core questions are answered: consumer impact, decision role, financial materiality. */
	tier: RiskTier | null;
	points: number;
	reasons: TierReason[];
	/** The core questions not answered yet. */
	missing: string[];
	/** Optional questions not answered; each counted as the lowest. */
	unanswered: string[];
	/** Whether the financial impact is material, and how that was decided. */
	material: { value: boolean | null; basis: "threshold" | "recorded" | null };
};

// ---------------------------------------------------------------- the profile

export type SystemProfile = {
	assetKey: string;
	/** Added by hand from the inventory, rather than discovered from telemetry. */
	registered: boolean;
	kind: SystemKind;
	/** The name given when registered by hand; discovered assets keep the inventory's name. */
	name: string;
	description: string;
	/** For a model: the AI System it is part of (an inventory key); null for a stand-alone model. */
	parentKey: string | null;
	operationAreas: OperationArea[];
	linesOfBusiness: string[];
	modelTypes: ModelType[];
	agenticObjectives: string;
	/** Actions it may take without human approval. */
	agenticActions: string;
	decisionRole: DecisionRole | null;
	directConsumerImpact: boolean | null;
	consumerImpactDetail: string;
	materialFinancialImpact: boolean | null;
	financialImpactBasis: string;
	/** How it affects the financial statements, risk assessment or controls (Exhibit C item 12). */
	financialStatementEffect: string;
	version: string;
	/** yyyy-mm-dd */
	implementationDate: string | null;
	productionStatus: ProductionStatus | null;
	development: DevelopmentSource | null;
	/** The vendor's inventory key (`vendor:…`), when the vendor is in the inventory. */
	vendorKey: string | null;
	/** The vendor's name as typed, when it is not. */
	vendorName: string;
	purchased: boolean | null;
	builtForCompany: boolean | null;
	modifiable: boolean | null;
	training: TrainingSource | null;
	limitations: string;
	/** The potential for adverse consumer impact (Exhibit C item 7). */
	modelRisks: string;
	humanInLoop: boolean | null;
	/** How human review is assured and how exceptions or errors are found and resolved. */
	errorHandling: string;
	tiering: TieringAnswers;
	/** An analyst's tier in place of the computed one, with the reason. */
	riskOverride: RiskTier | null;
	riskOverrideReason: string;
	riskOverrideByUserId: string | null;
	riskOverrideAt: string | null;
	/** Risk after controls, with its rationale. */
	residualRisk: RiskTier | null;
	residualRationale: string;
	createdByUserId: string | null;
	updatedByUserId: string | null;
	createdAt: string | null;
	updatedAt: string | null;
};

/** The organisation's materiality threshold and risk criteria. */
export type RiskMethodology = {
	/** The dollar (or other currency) amount above which an impact is material; null when not set. */
	materialityAmount: number | null;
	/** ISO 4217 code. */
	materialityCurrency: string;
	/** Why the threshold is appropriate. */
	materialityBasis: string;
	/** Who set it: a role, committee or board. */
	materialitySetBy: string;
	/** yyyy-mm-dd: when it was set. */
	materialitySetOn: string | null;
	/** The company's own criteria for its risk tiers. */
	riskCriteria: string;
	updatedByUserId: string | null;
	updatedAt: string | null;
};

export const EMPTY_METHODOLOGY: RiskMethodology = {
	materialityAmount: null,
	materialityCurrency: "USD",
	materialityBasis: "",
	materialitySetBy: "",
	materialitySetOn: null,
	riskCriteria: "",
	updatedByUserId: null,
	updatedAt: null,
};

/**
 * What the inventory carries for each asset with a profile, so the list, its
 * filters, the export and the other governance features need not read the
 * profile again. Absent on an asset without one.
 */
export type AiSystemSummary = {
	registered: boolean;
	kind: SystemKind;
	productionStatus: ProductionStatus | null;
	operationAreas: OperationArea[];
	linesOfBusiness: string[];
	modelTypes: ModelType[];
	decisionRole: DecisionRole | null;
	directConsumerImpact: boolean | null;
	materialFinancialImpact: boolean | null;
	parentKey: string | null;
	vendorKey: string | null;
	version: string;
	implementationDate: string | null;
	/** The computed tier before controls. */
	inherentRisk: RiskTier | null;
	/** The override when there is one, else the inherent tier: the tier reported. */
	effectiveRisk: RiskTier | null;
	residualRisk: RiskTier | null;
	overridden: boolean;
};

/** Whether the model types say it is generative or agentic AI. Unknown (no types recorded) counts as generative. */
export function isGenerativeAi(modelTypes: readonly string[] | null | undefined): boolean {
	if (!modelTypes || !modelTypes.length) return true;
	return modelTypes.some((t) => (GENAI_MODEL_TYPES as readonly string[]).includes(t));
}
