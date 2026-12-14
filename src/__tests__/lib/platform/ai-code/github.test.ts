import { GitHubApiError, GitHubClient, splitRepoKey } from "@/lib/platform/ai-code/github";

function response(status: number, body: unknown, headers: Record<string, string> = {}): Response {
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
		json: async () => body,
	} as unknown as Response;
}

describe("GitHubClient", () => {
	it("lists commits on the branch since a time, with the token, and pages until the batch is short", async () => {
		const calls: string[] = [];
		const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
			calls.push(url);
			expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer ghp_x");
			return response(200, [{ sha: "a", parents: [{ sha: "p" }], commit: { message: "m", author: { email: "e", date: "2026-09-22T00:00:00Z" } }, author: { login: "jo" } }]);
		});
		const client = new GitHubClient("ghp_x", fetchImpl);
		const commits = await client.listCommits("acme", "app", { ref: "main", since: new Date("2026-09-01T00:00:00Z"), max: 10 });
		expect(commits).toEqual([{ sha: "a", parents: ["p"], committedAt: "2026-09-22T00:00:00Z", authorLogin: "jo", authorEmail: "e", authorName: "", message: "m", url: "" }]);
		expect(calls).toHaveLength(1);
		expect(calls[0]).toContain("/repos/acme/app/commits?");
		expect(calls[0]).toContain("sha=main");
		expect(calls[0]).toContain("since=2026-09-01T00%3A00%3A00.000Z");
	});

	it("reads a commit's files with their patches", async () => {
		const fetchImpl = jest.fn(async () => response(200, { sha: "a", files: [{ filename: "src/a.ts", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-x\n+y" }] }));
		const client = new GitHubClient("", fetchImpl);
		const commit = await client.getCommit("acme", "app", "a");
		expect(commit.files[0]).toMatchObject({ filename: "src/a.ts", patch: "@@ -1 +1 @@\n-x\n+y" });
	});

	it("explains a rate limit, a bad token and a missing repository", async () => {
		const limited = new GitHubClient("t", async () => response(403, {}, { "x-ratelimit-remaining": "0" }));
		await expect(limited.getCommit("a", "b", "c")).rejects.toThrow(/rate limit/);
		const unauthorised = new GitHubClient("t", async () => response(401, {}));
		await expect(unauthorised.getCommit("a", "b", "c")).rejects.toThrow(GitHubApiError);
		const missing = new GitHubClient("t", async () => response(404, {}));
		await expect(missing.getCommit("a", "b", "c")).rejects.toThrow(/not found/);
	});
});

describe("splitRepoKey", () => {
	it("splits the canonical key and refuses anything else", () => {
		expect(splitRepoKey("github.com/acme/app")).toEqual({ owner: "acme", repo: "app" });
		expect(splitRepoKey("gitlab.com/acme/app")).toBeNull();
		expect(splitRepoKey(null)).toBeNull();
	});
});
