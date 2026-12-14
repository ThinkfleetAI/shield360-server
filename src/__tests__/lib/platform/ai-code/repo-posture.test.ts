/**
 * @jest-environment node
 *
 * SHIELD: developer standards — reading a repository's posture from GitHub.
 * Every facet is read on its own; one the token cannot read is null and
 * named, never guessed; the token is sent as a header and never kept.
 */
import { GitHubApiError, GitHubClient } from "@/lib/platform/ai-code/github";
import { mergeProtection, readRepoPosture } from "@/lib/platform/ai-code/repo-posture";

const NOW = new Date("2026-10-01T00:00:00.000Z");
const TOKEN = "test-token-value";

function response(status: number, body: unknown = null, headers: Record<string, string> = {}): Response {
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
		json: async () => body,
	} as unknown as Response;
}

type Routes = Record<string, Response | (() => Response)>;

/** Answers by path (query included); anything unrouted is a 404. */
function github(routes: Routes) {
	const calls: string[] = [];
	const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
		const path = url.replace("https://api.github.com", "");
		calls.push(path);
		expect(init?.method).toBe("GET");
		expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
		const route = routes[path];
		return route ? (typeof route === "function" ? route() : route) : response(404);
	});
	return { client: new GitHubClient(TOKEN, fetchImpl), calls };
}

const REPO = "/repos/acme/app";
const repoBody = (patch: Record<string, unknown> = {}) => ({
	default_branch: "main",
	archived: false,
	visibility: "private",
	security_and_analysis: {
		secret_scanning: { status: "enabled" },
		secret_scanning_push_protection: { status: "enabled" },
		dependabot_security_updates: { status: "disabled" },
	},
	...patch,
});

const wellRun: Routes = {
	[REPO]: response(200, repoBody()),
	[`${REPO}/branches/main`]: response(200, { protected: true }),
	[`${REPO}/branches/main/protection`]: response(200, {
		required_pull_request_reviews: { required_approving_review_count: 2, dismiss_stale_reviews: true, require_code_owner_reviews: true },
		required_status_checks: { contexts: ["ci/test", "ci/lint"] },
		enforce_admins: { enabled: true },
		allow_force_pushes: { enabled: false },
		allow_deletions: { enabled: false },
	}),
	[`${REPO}/rules/branches/main`]: response(200, []),
	[`${REPO}/codeowners/errors?ref=main`]: response(200, { errors: [] }),
	[`${REPO}/vulnerability-alerts`]: response(204),
	[`${REPO}/dependabot/alerts?state=open&severity=critical,high&per_page=100`]: response(200, [{}, {}, {}]),
	[`${REPO}/code-scanning/analyses?ref=refs%2Fheads%2Fmain&per_page=20`]: response(200, [
		{ created_at: "2026-09-29T10:00:00Z", tool: { name: "CodeQL" } },
		{ created_at: "2026-09-30T10:00:00Z", tool: { name: "Semgrep" } },
	]),
};

describe("readRepoPosture", () => {
	it("reads every facet of a well-run repository from its default branch", async () => {
		const { client, calls } = github(wellRun);
		const posture = await readRepoPosture(client, "acme", "app", NOW);
		expect(posture).toEqual({
			schemaVersion: 1,
			repoKey: "github.com/acme/app",
			branch: "main",
			readAt: NOW.toISOString(),
			archived: false,
			visibility: "private",
			protection: {
				protected: true,
				sources: ["classic"],
				requiredApprovals: 2,
				dismissStaleReviews: true,
				codeOwnerReviews: true,
				requiredStatusChecks: 2,
				enforceAdmins: true,
				forcePushBlocked: true,
				deletionBlocked: true,
			},
			codeowners: { present: true, errors: 0 },
			secretScanning: { enabled: true, pushProtection: true },
			dependencyAlerts: { enabled: true, securityUpdates: false, openCriticalHigh: 3 },
			codeScanning: { analyses: 2, lastAnalysisAt: "2026-09-30T10:00:00.000Z", tools: ["CodeQL", "Semgrep"] },
			unreadable: {},
		});
		// Read-only, and only the repository's own endpoints.
		for (const path of calls) expect(path.startsWith(REPO)).toBe(true);
		expect(JSON.stringify(posture)).not.toContain(TOKEN);
	});

	it("reads an unprotected repository with nothing switched on as answers, not as unreadable", async () => {
		const { client } = github({
			[REPO]: response(200, repoBody({ security_and_analysis: { secret_scanning: { status: "disabled" } } })),
			[`${REPO}/branches/main`]: response(200, { protected: false }),
			[`${REPO}/branches/main/protection`]: response(404),
			[`${REPO}/rules/branches/main`]: response(200, []),
		});
		const posture = await readRepoPosture(client, "acme", "app", NOW);
		expect(posture.protection).toMatchObject({ protected: false, sources: [], requiredApprovals: 0, forcePushBlocked: false, deletionBlocked: false });
		expect(posture.codeowners).toEqual({ present: false, errors: 0 });
		expect(posture.secretScanning).toEqual({ enabled: false, pushProtection: null });
		expect(posture.dependencyAlerts).toEqual({ enabled: false, securityUpdates: null, openCriticalHigh: null });
		expect(posture.codeScanning).toEqual({ analyses: 0, lastAnalysisAt: null, tools: [] });
		expect(posture.unreadable).toEqual({});
	});

	it("takes reviews and force-push rules from rulesets when the token cannot read classic protection", async () => {
		const { client } = github({
			...wellRun,
			[`${REPO}/branches/main/protection`]: response(403),
			[`${REPO}/rules/branches/main`]: response(200, [
				{ type: "pull_request", parameters: { required_approving_review_count: 1, dismiss_stale_reviews_on_push: false, require_code_owner_review: true } },
				{ type: "non_fast_forward" },
				{ type: "creation" },
			]),
		});
		const posture = await readRepoPosture(client, "acme", "app", NOW);
		expect(posture.protection).toEqual({
			protected: true,
			sources: ["ruleset"],
			requiredApprovals: 1,
			dismissStaleReviews: null,
			codeOwnerReviews: true,
			requiredStatusChecks: null,
			enforceAdmins: null,
			forcePushBlocked: true,
			deletionBlocked: null,
		});
		expect(posture.unreadable.protection).toBeUndefined();
	});

	it("names every facet the token cannot read, and keeps the rest", async () => {
		const { client } = github({
			[REPO]: response(200, repoBody({ security_and_analysis: undefined })),
			[`${REPO}/branches/main`]: response(403),
			[`${REPO}/branches/main/protection`]: response(403),
			[`${REPO}/rules/branches/main`]: response(403),
			[`${REPO}/codeowners/errors?ref=main`]: response(200, { errors: [{ line: 3 }] }),
			[`${REPO}/vulnerability-alerts`]: response(403),
			[`${REPO}/code-scanning/analyses?ref=refs%2Fheads%2Fmain&per_page=20`]: response(403),
		});
		const posture = await readRepoPosture(client, "acme", "app", NOW);
		expect(posture.unreadable).toEqual({
			protection: "forbidden",
			secret_scanning: "forbidden",
			dependency_alerts: "forbidden",
			code_scanning: "forbidden",
		});
		expect(posture.protection).toBeNull();
		expect(posture.secretScanning).toBeNull();
		expect(posture.dependencyAlerts).toBeNull();
		expect(posture.codeScanning).toBeNull();
		expect(posture.codeowners).toEqual({ present: true, errors: 1 });
	});

	it("throws when the repository itself cannot be read, a token is rejected or the rate limit is reached", async () => {
		await expect(readRepoPosture(github({}).client, "acme", "app", NOW)).rejects.toThrow(/not found/);
		await expect(readRepoPosture(github({ [REPO]: response(401) }).client, "acme", "app", NOW)).rejects.toThrow(GitHubApiError);
		const limited = github({ ...wellRun, [`${REPO}/vulnerability-alerts`]: response(403, null, { "x-ratelimit-remaining": "0" }) });
		await expect(readRepoPosture(limited.client, "acme", "app", NOW)).rejects.toThrow(/rate limit/);
	});

	it("encodes owner, repository and branch into the path", async () => {
		const { client, calls } = github({ "/repos/acme/app": response(200, repoBody({ default_branch: "release/1.0" })) });
		await readRepoPosture(client, "acme", "app", NOW);
		expect(calls).toContain("/repos/acme/app/branches/release%2F1.0/protection");
		expect(calls).toContain("/repos/acme/app/code-scanning/analyses?ref=refs%2Fheads%2Frelease%2F1.0&per_page=20");
	});
});

describe("mergeProtection", () => {
	it("does not read an unknown classic rule as zero reviews", () => {
		// The branch is protected (by a classic rule the token cannot read) and no ruleset applies.
		const { protection } = mergeProtection({ status: 403, body: null }, [], true);
		expect(protection).toMatchObject({ protected: true, requiredApprovals: null, forcePushBlocked: null, deletionBlocked: null });
	});

	it("takes the stricter side when both a classic rule and a ruleset apply", () => {
		const { protection } = mergeProtection(
			{ status: 200, body: { required_pull_request_reviews: { required_approving_review_count: 1 }, allow_force_pushes: { enabled: true } } },
			[{ type: "pull_request", parameters: { required_approving_review_count: 2 } }, { type: "non_fast_forward" }, { type: "deletion" }],
			true
		);
		expect(protection).toMatchObject({ sources: ["classic", "ruleset"], requiredApprovals: 2, forcePushBlocked: true, deletionBlocked: true });
	});

	it("is unreadable only when nothing about the branch could be read", () => {
		expect(mergeProtection({ status: 403, body: null }, null, null)).toEqual({ protection: null, unreadable: true });
	});
});

describe("GitHubClient.probe", () => {
	it("returns 204, 403 and 404 as answers and throws on a server error", async () => {
		const at = (status: number) => new GitHubClient(TOKEN, async () => response(status));
		await expect(at(204).probe("/x")).resolves.toEqual({ status: 204, body: null });
		await expect(at(403).probe("/x")).resolves.toEqual({ status: 403, body: null });
		await expect(at(404).probe("/x")).resolves.toEqual({ status: 404, body: null });
		await expect(at(502).probe("/x")).rejects.toThrow(GitHubApiError);
		await expect(at(429).probe("/x")).rejects.toThrow(/rate limit/);
	});
});
