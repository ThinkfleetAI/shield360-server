// SHIELD: EU AI Act (Regulation (EU) 2024/1689) — the shapes.
//
// What an organisation records so the Regulation's obligations can be
// evidenced in one environment (database config): its roles (provider,
// deployer, importer, distributor, general-purpose AI model provider), each AI
// system's classification and Art. 50 transparency checklist, the Art. 73
// serious incident register and the Art. 4 AI literacy records.
//
// Source: the Regulation as published in the Official Journal, OJ L,
// 2024/1689, 12.7.2024, ELI http://data.europa.eu/eli/reg/2024/1689/oj
// (https://eur-lex.europa.eu/eli/reg/2024/1689/oj). Article numbers, titles,
// deadlines and lists here were checked against that text.
//
// Kept free of server imports so the screens can use it too. Evidence, not
// legal advice or a conformity assessment.

export const EU_AI_ACT_SOURCE = {
	title: "Regulation (EU) 2024/1689 of the European Parliament and of the Council of 13 June 2024 laying down harmonised rules on artificial intelligence (Artificial Intelligence Act)",
	citation: "OJ L, 2024/1689, 12.7.2024",
	eli: "http://data.europa.eu/eli/reg/2024/1689/oj",
	url: "https://eur-lex.europa.eu/eli/reg/2024/1689/oj",
	checkedOn: "2026-10-14",
} as const;

// ---------------------------------------------------------------- roles

/** The operator roles of Art. 3(3)–(7) an organisation can hold; a GPAI model provider is a provider of Art. 3(3) for a model. */
export const EU_ROLES = ["provider", "deployer", "importer", "distributor", "gpai_provider"] as const;
export type EuRole = (typeof EU_ROLES)[number];

export type EuProfile = {
	/** False until someone saved the profile: nothing is derived from an empty one. */
	configured: boolean;
	roles: EuRole[];
	/** A body governed by public law, or a private entity providing public services (Art. 27(1), 49(3)). */
	publicBody: boolean;
	/** The provider is established outside the Union (Art. 22, 54). */
	outsideEu: boolean;
	/** A general-purpose AI model the organisation provides has systemic risk (Art. 51, 55). */
	gpaiSystemicRisk: boolean;
	updatedAt: string | null;
};

export const emptyEuProfile = (): EuProfile => ({ configured: false, roles: [], publicBody: false, outsideEu: false, gpaiSystemicRisk: false, updatedAt: null });

// ---------------------------------------------------------------- systems

/** Art. 5 prohibited, Art. 6 high-risk, Art. 50 limited (transparency), or minimal; unclassified until someone decides. */
export const RISK_CLASSES = ["unclassified", "prohibited", "high_risk", "limited", "minimal"] as const;
export type RiskClass = (typeof RISK_CLASSES)[number];

export const SYSTEM_ROLES = ["provider", "deployer", "both"] as const;
export type SystemRole = (typeof SYSTEM_ROLES)[number];

/** Annex III, points 1 to 8, in order. */
export const ANNEX_III_AREAS = [
	"biometrics",
	"critical_infrastructure",
	"education",
	"employment",
	"essential_services",
	"law_enforcement",
	"migration",
	"justice_democracy",
] as const;
export type AnnexIiiArea = (typeof ANNEX_III_AREAS)[number];

/**
 * Art. 50's checklist, as trigger → measure pairs: when the trigger is true
 * the measure must be too. `provider` measures are 50(1) and 50(2); `deployer`
 * measures are 50(3) and 50(4).
 */
export const TRANSPARENCY_ITEMS = [
	{ trigger: "interacts", measure: "informed", paragraph: "50(1)", role: "provider" },
	{ trigger: "synthetic", measure: "marked", paragraph: "50(2)", role: "provider" },
	{ trigger: "emotion_biometric", measure: "exposed_informed", paragraph: "50(3)", role: "deployer" },
	{ trigger: "deepfake", measure: "deepfake_disclosed", paragraph: "50(4)", role: "deployer" },
	{ trigger: "public_text", measure: "text_disclosed", paragraph: "50(4)", role: "deployer" },
] as const;
export const TRANSPARENCY_KEYS = TRANSPARENCY_ITEMS.flatMap((i) => [i.trigger, i.measure]);
export type TransparencyKey = (typeof TRANSPARENCY_ITEMS)[number]["trigger"] | (typeof TRANSPARENCY_ITEMS)[number]["measure"];
export type Transparency = Partial<Record<TransparencyKey, boolean>>;

/**
 * Annex IV, points 1(a)–(h), 2(a)–(h) and 3 to 9: the technical documentation
 * of Art. 11(1). Shield360 observes some of them (oversight, testing,
 * cybersecurity, monitoring, risk management, post-market evaluation); for
 * every item a reference to where the document is kept (a link or a note,
 * "not applicable" included) satisfies it.
 */
export const ANNEX_IV_ITEMS = ["1a", "1b", "1c", "1d", "1e", "1f", "1g", "1h", "2a", "2b", "2c", "2d", "2e", "2f", "2g", "2h", "3", "4", "5", "6", "7", "8", "9"] as const;
export type AnnexIvItem = (typeof ANNEX_IV_ITEMS)[number];
/**
 * The items Shield360's own records evidence: SHIELD: the data requirements
 * (the dataset registry: every dataset linked to the system approved and
 * complete), the assessment of human
 * oversight (an approved impact assessment), validation and testing
 * (evaluations and red-team runs), cybersecurity measures (prompt-injection
 * detection) and the risk management system (an approved impact assessment
 * with the risk register). The rest are documents only the organisation holds.
 */
export const ANNEX_IV_OBSERVABLE: readonly AnnexIvItem[] = ["2d", "2e", "2g", "2h", "5"];

export type EuSystem = {
	assetKey: string;
	assetName: string;
	assetType: string;
	/** Seen in the inventory and in scope (an application, an agent, or a high-risk tool in use). */
	inInventory: boolean;
	/** The inventory's purpose (or use case) for the asset, when one was written. */
	purpose: string;
	/** The inventory has a risk rating for the asset. */
	riskRated: boolean;
	riskClass: RiskClass;
	systemRole: SystemRole;
	annexIiiArea: AnnexIiiArea | null;
	annexI: boolean;
	creditOrInsurance: boolean;
	rationale: string;
	transparency: Transparency;
	euDatabaseId: string;
	docRefs: Partial<Record<AnnexIvItem, string>>;
	reviewedAt: string | null;
	updatedAt: string | null;
};

export const SYSTEM_LIMITS = { rationale: 2000, euDatabaseId: 120, docRef: 1000 } as const;

/** The system's role includes providing it, or deploying it. */
export const provides = (s: Pick<EuSystem, "systemRole">) => s.systemRole === "provider" || s.systemRole === "both";
export const deploys = (s: Pick<EuSystem, "systemRole">) => s.systemRole === "deployer" || s.systemRole === "both";

/** An Annex III system (any point but 2, critical infrastructure, where several Articles exclude it). */
export const annexIiiOutsidePoint2 = (s: Pick<EuSystem, "annexIiiArea">) => !!s.annexIiiArea && s.annexIiiArea !== "critical_infrastructure";

/** An Annex III system the provider concluded is not high-risk (Art. 6(3)): it must be documented (6(4)) and registered (49(2)). */
export const derogated = (s: Pick<EuSystem, "annexIiiArea" | "riskClass">) => !!s.annexIiiArea && s.riskClass !== "high_risk" && s.riskClass !== "unclassified" && s.riskClass !== "prohibited";

// ---------------------------------------------------------------- Art. 5 screening (AI intake)

/** Art. 5(1)(a)–(h), in order. */
export const PROHIBITED_PRACTICES = [
	"manipulation",
	"exploiting_vulnerabilities",
	"social_scoring",
	"crime_prediction",
	"facial_scraping",
	"emotion_workplace_education",
	"biometric_categorisation",
	"realtime_remote_biometric_id",
] as const;
export type ProhibitedPractice = (typeof PROHIBITED_PRACTICES)[number];

/** A request's answers: true means the intended use would involve the practice. */
export type ProhibitedScreening = { answers: Record<ProhibitedPractice, boolean>; flagged: ProhibitedPractice[] };

/** The stored screening, kept to its shape; null when it is missing or malformed (a request from before screening). */
export function storedScreening(value: unknown): ProhibitedScreening | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const answers = (value as { answers?: unknown }).answers;
	if (!answers || typeof answers !== "object") return null;
	const out = {} as Record<ProhibitedPractice, boolean>;
	for (const p of PROHIBITED_PRACTICES) {
		const v = (answers as Record<string, unknown>)[p];
		if (typeof v !== "boolean") return null;
		out[p] = v;
	}
	return { answers: out, flagged: PROHIBITED_PRACTICES.filter((p) => out[p]) };
}

// ---------------------------------------------------------------- Art. 73 serious incidents

/** Art. 3(49)(a)–(d), with (a) split into death and serious harm to health, as Art. 73(4) treats death apart. */
export const INCIDENT_CATEGORIES = ["death", "health", "critical_infrastructure", "fundamental_rights", "property_environment"] as const;
export type IncidentCategory = (typeof INCIDENT_CATEGORIES)[number];

export const INCIDENT_STATUSES = ["open", "reported_initial", "reported", "closed", "not_serious"] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

/** Reported (an initial report counts, Art. 73(5)), closed, or found not to be a serious incident: no deadline runs. */
export const DEADLINE_STOPPED: readonly IncidentStatus[] = ["reported_initial", "reported", "closed", "not_serious"];

export const REPORTER_ROLES = ["provider", "deployer"] as const;
export type ReporterRole = (typeof REPORTER_ROLES)[number];

/**
 * The reporting periods of Art. 73, in days after awareness:
 * 73(3) widespread infringement or Art. 3(49)(b) critical infrastructure: 2;
 * 73(4) death of a person: 10; 73(2) any other serious incident: 15.
 */
export const INCIDENT_DEADLINE_DAYS = { widespreadOrCriticalInfrastructure: 2, death: 10, general: 15 } as const;

export type Incident = {
	id: string;
	assetKey: string;
	assetName: string;
	title: string;
	summary: string;
	category: IncidentCategory;
	widespread: boolean;
	reporterRole: ReporterRole;
	awareAt: string;
	deadlineAt: string;
	/** The Art. 73 paragraph the deadline comes from: "73(2)", "73(3)" or "73(4)". */
	deadlineBasis: string;
	deadlineDays: number;
	status: IncidentStatus;
	providerInformedAt: string | null;
	initialReportAt: string | null;
	reportSentAt: string | null;
	authority: string;
	reference: string;
	correctiveAction: string;
	/** Open past its deadline with no report sent. */
	overdue: boolean;
	/** The first report was sent after the deadline. */
	late: boolean;
	createdByUserId: string | null;
	createdAt: string;
	updatedAt: string;
};

export const INCIDENT_LIMITS = { title: 200, summary: 4000, authority: 200, reference: 200, correctiveAction: 4000, list: 1000 } as const;

// ---------------------------------------------------------------- Art. 4 AI literacy

export const LITERACY_KINDS = ["training", "acknowledgement"] as const;
export type LiteracyKind = (typeof LITERACY_KINDS)[number];

/** A record without an expiry counts for this long after completion. */
export const LITERACY_VALIDITY_DAYS = 365;
/** Share of the organisation's members with a current record the Art. 4 check asks for. */
export const LITERACY_TARGET_PERCENT = 90;
export const LITERACY_LIMITS = { course: 200, evidenceRef: 1000, csvRows: 2000, csvBytes: 512 * 1024, list: 5000 } as const;

export type LiteracyRecord = {
	id: string;
	userId: string;
	/** The member's name or email, for display; empty when they are no longer a member. */
	memberName: string;
	kind: LiteracyKind;
	course: string;
	completedAt: string;
	expiresAt: string | null;
	evidenceRef: string;
	/** Not lapsed as of now. */
	current: boolean;
	createdAt: string;
};

export type LiteracyCoverage = { members: number; covered: number; percent: number; targetPercent: number };

// ---------------------------------------------------------------- Art. 27 FRIA (on the impact assessment)

/** Charter rights a use most often touches; a fundamental rights impact assessment names those it may affect. */
export const FUNDAMENTAL_RIGHTS = [
	"human_dignity",
	"non_discrimination",
	"privacy_data_protection",
	"freedom_of_expression",
	"rights_of_the_child",
	"workers_rights",
	"social_security_assistance",
	"consumer_protection",
	"effective_remedy",
	"presumption_of_innocence",
	"asylum_non_refoulement",
	"good_administration",
] as const;
export type FundamentalRight = (typeof FUNDAMENTAL_RIGHTS)[number];

// ---------------------------------------------------------------- obligations and status

/** An obligation's status on the EU AI Act page: the control status, with met split by whether anything was observed. */
export const OBLIGATION_STATUSES = ["met", "attested", "partial", "gap", "no_evidence", "not_applicable"] as const;
export type ObligationStatus = (typeof OBLIGATION_STATUSES)[number];

export type DerivedApplicability = { applicable: boolean | null; reason: string };

const has = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);
export const isEuRole = (v: unknown): v is EuRole => has(EU_ROLES, v);
export const isRiskClass = (v: unknown): v is RiskClass => has(RISK_CLASSES, v);
export const isSystemRole = (v: unknown): v is SystemRole => has(SYSTEM_ROLES, v);
export const isAnnexIiiArea = (v: unknown): v is AnnexIiiArea => has(ANNEX_III_AREAS, v);
export const isIncidentCategory = (v: unknown): v is IncidentCategory => has(INCIDENT_CATEGORIES, v);
export const isIncidentStatus = (v: unknown): v is IncidentStatus => has(INCIDENT_STATUSES, v);
export const isReporterRole = (v: unknown): v is ReporterRole => has(REPORTER_ROLES, v);
export const isLiteracyKind = (v: unknown): v is LiteracyKind => has(LITERACY_KINDS, v);
export const isAnnexIvItem = (v: unknown): v is AnnexIvItem => has(ANNEX_IV_ITEMS, v);
export const isFundamentalRight = (v: unknown): v is FundamentalRight => has(FUNDAMENTAL_RIGHTS, v);

/** Record ids are cuids; anything else is refused before a query is made. */
const ID = /^[a-z0-9]{20,40}$/;
export const isRecordId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

export const EU_AI_ACT_PAGE = "/compliance/eu-ai-act";
export const euTabHref = (tab: string) => `${EU_AI_ACT_PAGE}?tab=${encodeURIComponent(tab)}`;
