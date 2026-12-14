// The slice of the GitHub REST API the repository walk needs: recent commits
// on a branch, and one commit with its per-file patches. Read-only, and the
// token is the one the scanner connector already holds for the repository.

export type GitHubCommitSummary = {
	sha: string;
	parents: string[];
	committedAt: string;
	authorLogin: string;
	authorEmail: string;
	authorName: string;
	message: string;
	url: string;
};

export type GitHubCommitFile = {
	filename: string;
	previousFilename?: string;
	status: string;
	additions: number;
	deletions: number;
	patch?: string;
};

export type GitHubCommitDetail = GitHubCommitSummary & { files: GitHubCommitFile[] };

export type GitHubFetch = (url: string, init?: RequestInit) => Promise<Response>;

export class GitHubApiError extends Error {
	constructor(
		message: string,
		public readonly status: number
	) {
		super(message);
		this.name = "GitHubApiError";
	}
}

const API = "https://api.github.com";
const PER_PAGE = 100;

type RawCommit = {
	sha: string;
	html_url?: string;
	parents?: Array<{ sha: string }>;
	commit?: {
		message?: string;
		author?: { name?: string; email?: string; date?: string };
		committer?: { date?: string };
	};
	author?: { login?: string } | null;
	files?: Array<{
		filename: string;
		previous_filename?: string;
		status: string;
		additions: number;
		deletions: number;
		patch?: string;
	}>;
};

function summarise(raw: RawCommit): GitHubCommitSummary {
	return {
		sha: raw.sha,
		parents: (raw.parents || []).map((parent) => parent.sha),
		committedAt: raw.commit?.committer?.date || raw.commit?.author?.date || "",
		authorLogin: raw.author?.login || "",
		authorEmail: raw.commit?.author?.email || "",
		authorName: raw.commit?.author?.name || "",
		message: raw.commit?.message || "",
		url: raw.html_url || "",
	};
}

export class GitHubClient {
	constructor(
		private readonly token: string,
		private readonly fetchImpl: GitHubFetch = (url, init) => fetch(url, init)
	) {}

	private async get<T>(path: string): Promise<T> {
		return this.request<T>("GET", path);
	}

	/** The raw response, for callers that read the status itself (204 and 404 as answers, not errors). */
	protected async send(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<Response> {
		const headers: Record<string, string> = {
			Accept: "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
			"User-Agent": "shield360-ai-code",
		};
		if (this.token) headers.Authorization = `Bearer ${this.token}`;
		if (body !== undefined) headers["Content-Type"] = "application/json";
		return this.fetchImpl(`${API}${path}`, { method, headers, redirect: "manual", ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
	}

	/**
	 * A read whose status is the answer: 200 with its body, 204, 403 (the
	 * token lacks a permission, or the feature is not on the plan) and 404
	 * (absent) come back to the caller. A bad token, a rate limit and a server
	 * error throw, as every other read does.
	 */
	async probe<T = unknown>(path: string): Promise<{ status: number; body: T | null }> {
		const response = await this.send("GET", path);
		const rateLimited = response.status === 429 || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
		if (response.status === 401) throw new GitHubApiError("GitHub rejected the token.", 401);
		if (rateLimited) throw new GitHubApiError("GitHub rate limit reached; the read will resume on the next run.", response.status);
		if (response.status >= 500) throw new GitHubApiError(`GitHub returned ${response.status}.`, response.status);
		if (response.status === 200) return { status: 200, body: (await response.json()) as T };
		return { status: response.status, body: null };
	}

	protected async request<T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<T> {
		const response = await this.send(method, path, body);
		if (!response.ok) {
			const remaining = response.headers.get("x-ratelimit-remaining");
			const detail =
				response.status === 403 && remaining === "0"
					? "GitHub rate limit reached; the walk will resume on the next run."
					: response.status === 404
						? "Repository not found, or the token cannot read it."
						: response.status === 401
							? "GitHub rejected the token."
							: response.status === 403 && method !== "GET"
								? "The token cannot write to this repository (pull request comments and statuses need write access)."
								: `GitHub returned ${response.status}.`;
			throw new GitHubApiError(detail, response.status);
		}
		return (await response.json()) as T;
	}

	/** Commits on `ref` (or the default branch) newer than `since`, newest first, up to `max`. */
	async listCommits(
		owner: string,
		repo: string,
		options: { ref?: string; since?: Date; max?: number }
	): Promise<GitHubCommitSummary[]> {
		const max = Math.max(1, options.max ?? 200);
		const out: GitHubCommitSummary[] = [];
		for (let page = 1; out.length < max; page += 1) {
			const params = new URLSearchParams({ per_page: String(Math.min(PER_PAGE, max - out.length)), page: String(page) });
			if (options.ref) params.set("sha", options.ref);
			if (options.since) params.set("since", options.since.toISOString());
			const batch = await this.get<RawCommit[]>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?${params}`);
			out.push(...batch.map(summarise));
			if (batch.length < PER_PAGE) break;
		}
		return out.slice(0, max);
	}

	async getCommit(owner: string, repo: string, sha: string): Promise<GitHubCommitDetail> {
		const raw = await this.get<RawCommit>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(sha)}`);
		return {
			...summarise(raw),
			files: (raw.files || []).map((file) => ({
				filename: file.filename,
				previousFilename: file.previous_filename,
				status: file.status,
				additions: file.additions,
				deletions: file.deletions,
				patch: file.patch,
			})),
		};
	}
}

export type GitHubPull = {
	number: number;
	title: string;
	url: string;
	headSha: string;
	baseSha: string;
	authorLogin: string;
	updatedAt: string;
	draft: boolean;
};

export type GitHubComment = { id: number; body: string; userLogin: string };

// Pull requests: what the check reads and where it writes.
export class GitHubPullsClient extends GitHubClient {
	async listOpenPulls(owner: string, repo: string, max = 50): Promise<GitHubPull[]> {
		const raw = await this.getPage<RawPull[]>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=open&sort=updated&direction=desc&per_page=${Math.min(100, max)}`);
		return raw.slice(0, max).map((pull) => ({
			number: pull.number,
			title: pull.title || "",
			url: pull.html_url || "",
			headSha: pull.head?.sha || "",
			baseSha: pull.base?.sha || "",
			authorLogin: pull.user?.login || "",
			updatedAt: pull.updated_at || "",
			draft: Boolean(pull.draft),
		}));
	}

	/** The files a pull request changes against its base, with patches, up to 300. */
	async pullFiles(owner: string, repo: string, number: number): Promise<GitHubCommitFile[]> {
		const out: GitHubCommitFile[] = [];
		for (let page = 1; page <= 3; page += 1) {
			const raw = await this.getPage<RawFile[]>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}/files?per_page=100&page=${page}`);
			out.push(...raw.map((file) => ({ filename: file.filename, previousFilename: file.previous_filename, status: file.status, additions: file.additions, deletions: file.deletions, patch: file.patch })));
			if (raw.length < 100) break;
		}
		return out;
	}

	async listIssueComments(owner: string, repo: string, number: number): Promise<GitHubComment[]> {
		const raw = await this.getPage<{ id: number; body?: string; user?: { login?: string } }[]>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}/comments?per_page=100`);
		return raw.map((comment) => ({ id: comment.id, body: comment.body || "", userLogin: comment.user?.login || "" }));
	}

	async createComment(owner: string, repo: string, number: number, body: string): Promise<number> {
		const created = await this.getPage<{ id: number }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}/comments`, "POST", { body });
		return created.id;
	}

	async updateComment(owner: string, repo: string, commentId: number, body: string): Promise<void> {
		await this.getPage(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/comments/${commentId}`, "PATCH", { body });
	}

	/** A commit status on the head: informational, never blocking, unless the caller says so. */
	async setCommitStatus(owner: string, repo: string, sha: string, status: { state: "success" | "failure" | "pending" | "error"; description: string; targetUrl?: string; context?: string }): Promise<void> {
		await this.getPage(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/statuses/${encodeURIComponent(sha)}`, "POST", {
			state: status.state,
			description: status.description.slice(0, 140),
			context: status.context || "shield360/ai-code",
			...(status.targetUrl ? { target_url: status.targetUrl } : {}),
		});
	}

	private getPage<T>(path: string, method: "GET" | "POST" | "PATCH" = "GET", body?: unknown): Promise<T> {
		return this.request<T>(method, path, body);
	}
}

type RawPull = {
	number: number;
	title?: string;
	html_url?: string;
	head?: { sha?: string };
	base?: { sha?: string };
	user?: { login?: string };
	updated_at?: string;
	draft?: boolean;
};

type RawFile = { filename: string; previous_filename?: string; status: string; additions: number; deletions: number; patch?: string };

/** `github.com/owner/repo` → { owner, repo }, or null. */
export function splitRepoKey(repoKey: string | null | undefined): { owner: string; repo: string } | null {
	const match = String(repoKey || "").match(/^github\.com\/([^/]+)\/([^/]+)$/i);
	return match ? { owner: match[1], repo: match[2] } : null;
}
