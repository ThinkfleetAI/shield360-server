// SHIELD: trust center — what Shield360's public trust page (/trust) can show.
//
// The configuration file the page is built from: the compliance items and
// their default status, the policy documents and whether each is approved,
// and the subprocessors. Platform administrators change a compliance status
// or a policy's publication in Settings → Super admin → Trust center; a row
// they saved (trust_compliance_statuses, trust_policy_states) wins over the
// default here. Pure and client-safe: the page, the admin screen, the routes
// and the tests all read it.
//
// Honesty rules, kept by the defaults and by parse functions below:
// - Shield360 holds no certification today, so no item defaults to
//   "achieved", and "achieved" cannot be saved without a note naming the
//   report (auditor and date).
// - No policy is approved by default. One whose text still carries the draft
//   banner is never published, whatever was saved (policyVisibility).

export const COMPLIANCE_STATUSES = ["not_started", "planned", "readiness", "audit_in_progress", "achieved"] as const;
export type ComplianceStatus = (typeof COMPLIANCE_STATUSES)[number];

export const COMPLIANCE_KEYS = ["soc2_type1", "soc2_type2", "iso_27001", "iso_42001", "hipaa"] as const;
export type ComplianceKey = (typeof COMPLIANCE_KEYS)[number];

export type ComplianceItem = { key: ComplianceKey; defaultStatus: ComplianceStatus };

export const COMPLIANCE_ITEMS: readonly ComplianceItem[] = Object.freeze([
	{ key: "soc2_type1", defaultStatus: "planned" },
	{ key: "soc2_type2", defaultStatus: "planned" },
	{ key: "iso_27001", defaultStatus: "planned" },
	// The ISO/IEC 42001 readiness work (Statement of Applicability, all 38 Annex A controls) is under way.
	{ key: "iso_42001", defaultStatus: "readiness" },
	{ key: "hipaa", defaultStatus: "not_started" },
]);

export const POLICY_ACCESS = ["public", "request"] as const;
export type PolicyAccess = (typeof POLICY_ACCESS)[number];

export type TrustPolicy = {
	slug: string;
	/** Its Markdown file in docs/trust/policies. */
	file: string;
	/** Approved for publication by Shield360. False for every draft. */
	approved: boolean;
	/** How it is shown once approved: readable by anyone, or on request (with the NDA terms). */
	defaultAccess: PolicyAccess;
};

export const TRUST_POLICIES: readonly TrustPolicy[] = Object.freeze([
	{ slug: "information-security", file: "information-security.md", approved: false, defaultAccess: "public" },
	{ slug: "access-control", file: "access-control.md", approved: false, defaultAccess: "request" },
	{ slug: "acceptable-use", file: "acceptable-use.md", approved: false, defaultAccess: "public" },
	{ slug: "asset-management", file: "asset-management.md", approved: false, defaultAccess: "request" },
	{ slug: "cryptography", file: "cryptography.md", approved: false, defaultAccess: "request" },
	{ slug: "secure-development", file: "secure-development.md", approved: false, defaultAccess: "request" },
	{ slug: "change-management", file: "change-management.md", approved: false, defaultAccess: "request" },
	{ slug: "incident-response", file: "incident-response.md", approved: false, defaultAccess: "request" },
	{ slug: "business-continuity", file: "business-continuity.md", approved: false, defaultAccess: "request" },
	{ slug: "vendor-management", file: "vendor-management.md", approved: false, defaultAccess: "public" },
	{ slug: "data-retention", file: "data-retention.md", approved: false, defaultAccess: "public" },
	{ slug: "data-classification", file: "data-classification.md", approved: false, defaultAccess: "request" },
	{ slug: "vulnerability-management", file: "vulnerability-management.md", approved: false, defaultAccess: "public" },
	{ slug: "logging-monitoring", file: "logging-monitoring.md", approved: false, defaultAccess: "request" },
	{ slug: "ai-governance", file: "ai-governance.md", approved: false, defaultAccess: "public" },
]);

/** The banner every draft starts with. A text that still has it is never published. */
export const DRAFT_BANNER = "DRAFT — not yet approved by Shield360";

export const isDraftText = (text: string | undefined): boolean => !text || text.includes(DRAFT_BANNER);

export const findPolicy = (slug: unknown): TrustPolicy | null =>
	typeof slug === "string" ? TRUST_POLICIES.find((p) => p.slug === slug) ?? null : null;

/** What a platform administrator saved for a policy, if anything. */
export type PolicyStateRow = { approved: boolean; access: string };

/** How the trust page shows a policy: not yet ("coming soon"), readable, or on request. */
export type PolicyVisibility = "coming_soon" | "public" | "request";

export function policyVisibility(policy: TrustPolicy, saved: PolicyStateRow | null | undefined, text: string | undefined): PolicyVisibility {
	const approved = saved ? saved.approved : policy.approved;
	if (!approved || isDraftText(text)) return "coming_soon";
	const access = saved && (POLICY_ACCESS as readonly string[]).includes(saved.access) ? (saved.access as PolicyAccess) : policy.defaultAccess;
	return access;
}

/**
 * Subprocessors: the third parties that process customer data for the hosted
 * service, each checked against the code and the production deployment
 * (the evidence is noted beside each). Names, purposes and data are messages
 * (TRUST_SUBPROCESSORS in constants/messages/en.ts).
 */
export const SUBPROCESSOR_IDS = ["aws", "aws_ses", "clickhouse_cloud", "anthropic", "base316", "github"] as const;
export type SubprocessorId = (typeof SUBPROCESSOR_IDS)[number];

export const SUBPROCESSORS: readonly { id: SubprocessorId; website: string }[] = Object.freeze([
	// deploy/k8s/shield360-prod/app.yaml: the image in ECR (us-east-2), EKS service-account roles, EXPORT_S3_BUCKET.
	{ id: "aws", website: "https://aws.amazon.com" },
	// deploy/k8s/shield360-prod/app.yaml: ALERTS_EMAIL_TRANSPORT "ses", ALERTS_SES_REGION us-east-2; lib/alerts/email/transport.ts.
	{ id: "aws_ses", website: "https://aws.amazon.com/ses/" },
	// deploy/k8s/shield360-prod/app.yaml: INIT_DB_HOST *.us-east-2.aws.clickhouse.cloud.
	{ id: "clickhouse_cloud", website: "https://clickhouse.com/cloud" },
	// lib/platform/chat/litellm.ts: SHIELD360_PLATFORM_ANTHROPIC_API_KEY, the cloud's AI assistant and AI features.
	{ id: "anthropic", website: "https://www.anthropic.com" },
	// deploy/k8s/shield360-prod/app.yaml: BASE316_AUTH_URL; lib/base316: sign-in, accounts, plans and billing.
	{ id: "base316", website: "https://base316.com" },
	// .github/workflows: source code and the build that produces the image.
	{ id: "github", website: "https://github.com" },
]);

// ------------------------------------------------------------ admin input

const LIMITS = { note: 280 } as const;

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
	typeof value === "string" && (list as readonly string[]).includes(value);

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** One line, no control characters, trimmed; null when too long or not text. */
function line(value: unknown, max: number): string | null {
	if (value === undefined || value === null) return "";
	if (typeof value !== "string") return null;
	const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
	return cleaned.length <= max ? cleaned : null;
}

export type ComplianceUpdate = { key: ComplianceKey; status: ComplianceStatus; note: string };

export function parseComplianceUpdate(body: unknown): { ok: true; value: ComplianceUpdate } | { ok: false; reason: "invalid" | "note-required" } {
	if (!isObject(body) || !oneOf(COMPLIANCE_KEYS, body.key) || !oneOf(COMPLIANCE_STATUSES, body.status)) return { ok: false, reason: "invalid" };
	const note = line(body.note, LIMITS.note);
	if (note === null) return { ok: false, reason: "invalid" };
	// A claim of an achieved certification or report names it.
	if (body.status === "achieved" && !note) return { ok: false, reason: "note-required" };
	return { ok: true, value: { key: body.key, status: body.status, note } };
}

export type PolicyUpdate = { slug: string; approved: boolean; access: PolicyAccess };

export function parsePolicyUpdate(body: unknown): PolicyUpdate | null {
	if (!isObject(body) || !findPolicy(body.slug) || typeof body.approved !== "boolean" || !oneOf(POLICY_ACCESS, body.access)) return null;
	return { slug: body.slug as string, approved: body.approved, access: body.access };
}

export const ACCESS_REQUEST_STATUSES = ["pending", "approved", "declined"] as const;
export type AccessRequestStatus = (typeof ACCESS_REQUEST_STATUSES)[number];

export function parseAccessRequestReview(body: unknown): AccessRequestStatus | null {
	return isObject(body) && oneOf(ACCESS_REQUEST_STATUSES, body.status) ? body.status : null;
}

/** An access request's id as stored (a cuid). */
export const isAccessRequestId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9]{20,40}$/.test(value);
