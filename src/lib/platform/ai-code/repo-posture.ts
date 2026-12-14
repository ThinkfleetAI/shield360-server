import type { GitHubClient } from "./github";

// SHIELD: developer standards — repository posture.
//
// What a repository's own settings say about how changes reach its default
// branch: whether the branch is protected, whether a change needs a review,
// whether code has owners, and whether GitHub's secret scanning, Dependabot
// alerts and code scanning are on. Read with the token the scanner connector
// already holds, through read-only GETs; Shield360 does not scan the code
// itself.
//
// Every facet is read on its own. A facet the token cannot read (a
// fine-grained token without Administration: read, a feature not on the plan)
// is null and named in `unreadable`; it is never guessed. The checks in
// governance/controls turn an unreadable facet into "no evidence", not "met".
//
// Permissions a fine-grained token needs for a full read (all read-only):
//   Metadata, Contents                 repository, branch, rulesets, CODEOWNERS
//   Administration                     classic branch protection, Dependabot alerts setting
//   Dependabot alerts                  open critical and high alerts
//   Code scanning alerts               code-scanning analyses
// A classic token needs `repo` (and `security_events` for code scanning).

export const POSTURE_FACETS = ["repository", "protection", "codeowners", "secret_scanning", "dependency_alerts", "code_scanning"] as const;
export type PostureFacet = (typeof POSTURE_FACETS)[number];

/** Why a facet could not be read: the token lacks a permission or the plan lacks the feature (403), or anything else. */
export type UnreadableReason = "forbidden" | "error";

export type BranchProtectionPosture = {
	/** Protected by a classic rule, a ruleset, or both. */
	protected: boolean;
	sources: Array<"classic" | "ruleset">;
	/** Approving reviews a pull request needs before it merges; null when it could not be read. */
	requiredApprovals: number | null;
	dismissStaleReviews: boolean | null;
	codeOwnerReviews: boolean | null;
	requiredStatusChecks: number | null;
	/** Whether administrators are held to the rule (classic only; rulesets name bypass actors instead). */
	enforceAdmins: boolean | null;
	forcePushBlocked: boolean | null;
	deletionBlocked: boolean | null;
};

export type RepoPosture = {
	schemaVersion: 1;
	repoKey: string;
	/** The branch that was read: the repository's default branch. */
	branch: string;
	readAt: string;
	archived: boolean;
	visibility: string;
	protection: BranchProtectionPosture | null;
	codeowners: { present: boolean; errors: number } | null;
	secretScanning: { enabled: boolean; pushProtection: boolean | null } | null;
	dependencyAlerts: { enabled: boolean; securityUpdates: boolean | null; openCriticalHigh: number | null } | null;
	codeScanning: { analyses: number; lastAnalysisAt: string | null; tools: string[] } | null;
	unreadable: Partial<Record<PostureFacet, UnreadableReason>>;
};

type ProbeClient = Pick<GitHubClient, "probe">;

type RawRepo = {
	default_branch?: string;
	archived?: boolean;
	visibility?: string;
	private?: boolean;
	security_and_analysis?: Record<string, { status?: string } | undefined> | null;
};

type RawClassicProtection = {
	required_pull_request_reviews?: { required_approving_review_count?: number; dismiss_stale_reviews?: boolean; require_code_owner_reviews?: boolean } | null;
	required_status_checks?: { contexts?: string[]; checks?: unknown[] } | null;
	enforce_admins?: { enabled?: boolean } | null;
	allow_force_pushes?: { enabled?: boolean } | null;
	allow_deletions?: { enabled?: boolean } | null;
};

type RawRule = { type?: string; parameters?: Record<string, unknown> };

const enc = encodeURIComponent;
const statusOn = (value: { status?: string } | undefined) => (value?.status ? value.status === "enabled" : null);
/** Two sides of a count: the larger when both were read; when one side is unknown, only a positive other side is certain. */
const countOf = (a: number | null, b: number | null) => (a === null ? (b ? b : null) : b === null ? (a ? a : null) : Math.max(a, b));
/** Ruleset rule types that restrict how a branch changes; a ruleset that only restricts creation does not protect it. */
const PROTECTIVE_RULES = new Set(["pull_request", "required_status_checks", "non_fast_forward", "deletion", "update", "required_signatures", "required_linear_history", "merge_queue", "code_scanning"]);
/** True if any side says true; false only when every side was read and says false; otherwise unknown. */
const anyTrue = (...values: Array<boolean | null>) => (values.some((v) => v === true) ? true : values.every((v) => v === false) ? false : null);

/** Branch protection from the classic rule (when readable) and the rulesets that apply to the branch. */
export function mergeProtection(
	classic: { status: number; body: RawClassicProtection | null },
	rules: RawRule[] | null,
	branchProtected: boolean | null
): { protection: BranchProtectionPosture | null; unreadable: boolean } {
	const classicOn = classic.status === 200 && classic.body ? classic.body : null;
	// 404: the branch has no classic rule. 403: the token cannot read it (needs Administration).
	const classicKnown = classic.status === 200 || classic.status === 404;
	const ruleset = (rules || []).filter((r) => PROTECTIVE_RULES.has(String(r.type)));
	const ruleOf = (type: string) => ruleset.find((r) => r.type === type);
	const pr = ruleset.filter((r) => r.type === "pull_request");
	const checks = ruleOf("required_status_checks");

	const sources: BranchProtectionPosture["sources"] = [];
	if (classicOn) sources.push("classic");
	if (ruleset.length) sources.push("ruleset");
	const isProtected = sources.length > 0 || branchProtected === true;
	if (!classicKnown && rules === null && branchProtected === null) return { protection: null, unreadable: true };

	const classicReviews = classicOn?.required_pull_request_reviews ?? null;
	const classicApprovals = classicKnown ? (classicReviews ? Number(classicReviews.required_approving_review_count ?? 0) : 0) : null;
	const ruleApprovals = pr.length ? Math.max(...pr.map((r) => Number(r.parameters?.required_approving_review_count ?? 0))) : rules === null ? null : 0;
	const classicChecks = classicKnown ? (classicOn?.required_status_checks ? Math.max(classicOn.required_status_checks.contexts?.length ?? 0, classicOn.required_status_checks.checks?.length ?? 0) : 0) : null;
	const ruleChecks = checks ? (Array.isArray(checks.parameters?.required_status_checks) ? (checks.parameters!.required_status_checks as unknown[]).length : 0) : rules === null ? null : 0;
	const fromClassic = (on: boolean | undefined) => (classicKnown ? (classicOn ? !!on : false) : null);
	const fromRules = (present: boolean) => (rules === null ? null : present);

	return {
		protection: {
			protected: isProtected,
			sources,
			requiredApprovals: countOf(classicApprovals, ruleApprovals),
			dismissStaleReviews: anyTrue(fromClassic(classicReviews?.dismiss_stale_reviews), fromRules(pr.some((r) => r.parameters?.dismiss_stale_reviews_on_push === true))),
			codeOwnerReviews: anyTrue(fromClassic(classicReviews?.require_code_owner_reviews), fromRules(pr.some((r) => r.parameters?.require_code_owner_review === true))),
			requiredStatusChecks: countOf(classicChecks, ruleChecks),
			enforceAdmins: classicKnown ? !!classicOn?.enforce_admins?.enabled : null,
			// A classic rule blocks force pushes and deletions unless it allows them; no rule allows both.
			forcePushBlocked: anyTrue(classicKnown ? (classicOn ? classicOn.allow_force_pushes?.enabled !== true : false) : null, fromRules(!!ruleOf("non_fast_forward"))),
			deletionBlocked: anyTrue(classicKnown ? (classicOn ? classicOn.allow_deletions?.enabled !== true : false) : null, fromRules(!!ruleOf("deletion"))),
		},
		unreadable: !classicKnown && rules === null,
	};
}

/**
 * Reads a repository's posture. Throws only when the repository itself
 * cannot be read (a bad token, a missing repository, a rate limit); every
 * other facet that cannot be read is null and named in `unreadable`.
 */
export async function readRepoPosture(client: ProbeClient, owner: string, repo: string, now = new Date()): Promise<RepoPosture> {
	const base = `/repos/${enc(owner)}/${enc(repo)}`;
	const unreadable: RepoPosture["unreadable"] = {};
	const repository = await client.probe<RawRepo>(base);
	if (repository.status !== 200 || !repository.body) {
		throw new Error(repository.status === 404 ? "Repository not found, or the token cannot read it." : `GitHub returned ${repository.status} for the repository.`);
	}
	const raw = repository.body;
	const branch = raw.default_branch || "main";
	const branchPath = `${base}/branches/${enc(branch)}`;
	const reason = (status: number): UnreadableReason => (status === 403 ? "forbidden" : "error");

	const [branchInfo, classic, rules, codeowners, vulnerabilityAlerts, dependabotAlerts, analyses] = await Promise.all([
		client.probe<{ protected?: boolean }>(branchPath),
		client.probe<RawClassicProtection>(`${branchPath}/protection`),
		client.probe<RawRule[]>(`${base}/rules/branches/${enc(branch)}`),
		client.probe<{ errors?: unknown[] }>(`${base}/codeowners/errors?ref=${enc(branch)}`),
		client.probe(`${base}/vulnerability-alerts`),
		client.probe<unknown[]>(`${base}/dependabot/alerts?state=open&severity=critical,high&per_page=100`),
		client.probe<Array<{ created_at?: string; tool?: { name?: string } }>>(`${base}/code-scanning/analyses?ref=${enc(`refs/heads/${branch}`)}&per_page=20`),
	]);

	// Branch protection: classic rule and rulesets together.
	const merged = mergeProtection(
		classic,
		rules.status === 200 && Array.isArray(rules.body) ? rules.body : null,
		branchInfo.status === 200 && typeof branchInfo.body?.protected === "boolean" ? branchInfo.body.protected : null
	);
	if (merged.unreadable) unreadable.protection = reason(classic.status);

	// CODEOWNERS: 200 lists its syntax errors; 404 means there is no file.
	let codeownersPosture: RepoPosture["codeowners"] = null;
	if (codeowners.status === 200) codeownersPosture = { present: true, errors: Array.isArray(codeowners.body?.errors) ? codeowners.body!.errors!.length : 0 };
	else if (codeowners.status === 404) codeownersPosture = { present: false, errors: 0 };
	else unreadable.codeowners = reason(codeowners.status);

	// Secret scanning: only shown to tokens that may see the repository's security settings.
	const security = raw.security_and_analysis || null;
	const secretOn = statusOn(security?.secret_scanning);
	const secretScanning = secretOn === null ? null : { enabled: secretOn, pushProtection: statusOn(security?.secret_scanning_push_protection) };
	if (!secretScanning) unreadable.secret_scanning = security ? "error" : "forbidden";

	// Dependabot alerts: 204 on, 404 off.
	let dependencyAlerts: RepoPosture["dependencyAlerts"] = null;
	if (vulnerabilityAlerts.status === 204 || vulnerabilityAlerts.status === 404) {
		dependencyAlerts = {
			enabled: vulnerabilityAlerts.status === 204,
			securityUpdates: statusOn(security?.dependabot_security_updates),
			openCriticalHigh: dependabotAlerts.status === 200 && Array.isArray(dependabotAlerts.body) ? dependabotAlerts.body.length : null,
		};
	} else unreadable.dependency_alerts = reason(vulnerabilityAlerts.status);

	// Code scanning: any tool's analyses (CodeQL, or SARIF uploaded by Semgrep, Snyk and others). 404: none yet.
	let codeScanning: RepoPosture["codeScanning"] = null;
	if (analyses.status === 200 && Array.isArray(analyses.body)) {
		const times = analyses.body.map((a) => Date.parse(a.created_at || "")).filter(Number.isFinite);
		codeScanning = {
			analyses: analyses.body.length,
			lastAnalysisAt: times.length ? new Date(Math.max(...times)).toISOString() : null,
			tools: Array.from(new Set(analyses.body.map((a) => a.tool?.name || "").filter(Boolean))).sort(),
		};
	} else if (analyses.status === 404) codeScanning = { analyses: 0, lastAnalysisAt: null, tools: [] };
	else unreadable.code_scanning = reason(analyses.status);

	return {
		schemaVersion: 1,
		repoKey: `github.com/${owner}/${repo}`,
		branch,
		readAt: now.toISOString(),
		archived: !!raw.archived,
		visibility: raw.visibility || (raw.private === false ? "public" : raw.private ? "private" : "unknown"),
		protection: merged.protection,
		codeowners: codeownersPosture,
		secretScanning,
		dependencyAlerts,
		codeScanning,
		unreadable,
	};
}
