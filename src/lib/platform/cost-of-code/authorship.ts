import { ledgerPathMatches } from "@/lib/platform/ai-code/ledger";
import { AI_CODE_ATTESTATIONS_TABLE } from "@/lib/platform/ai-code/tables";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { connectorDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { scannerRepoKey } from "@/lib/platform/connectors/scanner/target";
import { costOfCodeQuerySettings, mapLimited, MAX_CONCURRENT_STATEMENTS, type ReadOptions } from "./limits";
import type {
	AuthorshipBucket,
	AuthorshipBucketStats,
	AuthorshipReport,
	CodePath,
	ReleaseAttribution,
	ReleaseCommit,
	VersionComparison,
} from "./types";

// Cost of code joined to the AI-code ledger.
//
// Runtime spans now carry the build (vcs.ref.head.revision,
// vcs.repository.url.full) and the calling file (code.file.path). The ledger
// keeps one signed attestation per walked commit: lines added, lines an agent
// wrote, per file. Two joins come out of that, and both say what they are:
//
// 1. Release → commits. The latest and previous build of a service each name
//    a commit. When both commits are in the same connected repository's
//    ledger, the commits walked between them are the release, each with its
//    agent share. This assumes the walked branch is linear (the walk skips
//    merge commits), which holds for squash and rebase merges.
//
// 2. Calling file → authorship. A path's code.file.path is matched to one
//    ledger file (exact, or a unique suffix either way for container and
//    monorepo layouts). The file's agent share is agent-written over all
//    fingerprinted lines added to it in walked commits. That is file level:
//    the ledger stores line fingerprints, not line numbers, so the authorship
//    of the calling line itself would need the file's content at the running
//    revision. It is not estimated here.
//
// Every statement is fixed text with bound parameters; the tenant predicate
// is the validated tenant id, as in the other AI-code reads.

export const AUTHORSHIP_THRESHOLDS = {
	agentAtLeast: 0.7,
	humanAtMost: 0.3,
	/** Fewer fingerprinted lines than this and the file's share is not used. */
	minAddedLines: 10,
	/** Commits listed per release. */
	maxReleaseCommits: 50,
	/** Releases attributed per request. */
	maxReleases: 20,
};

type Params = Record<string, unknown>;

async function rows(tenantId: string, query: string, params: Params, read: ReadOptions = {}): Promise<Record<string, unknown>[]> {
	const { data, err } = await connectorDataCollector(
		{
			query,
			query_params: params,
			format: "JSONEachRow",
			clickhouse_settings: read.settings ?? costOfCodeQuerySettings(),
			...(read.signal ? { abort_signal: read.signal } : {}),
		},
		"query",
		tenantId
	);
	if (err) {
		if (isMissingTable(err)) return [];
		throw new Error(typeof err === "string" ? err : "The AI code query failed.");
	}
	return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
}

const num = (value: unknown): number => (Number.isFinite(Number(value)) ? Number(value) : 0);
const str = (value: unknown): string => (value === null || value === undefined ? "" : String(value));
const share = (agent: number, added: number): number | null => (added > 0 ? agent / added : null);
const REVISION = /^[0-9a-f]{7,64}$/;

/** The project repository a build names, or "" (no URL, or not GitHub). */
export function repoKeyFor(repositoryUrl: string): string {
	return scannerRepoKey(repositoryUrl) || "";
}

export function commitUrl(repoKey: string, sha: string): string {
	return `https://${repoKey}/commit/${encodeURIComponent(sha)}`;
}

type LedgerCommit = { repoKey: string; sha: string; committedMs: number; addedLines: number; agentLines: number };

function toCommit(row: Record<string, unknown>): LedgerCommit {
	return {
		repoKey: str(row.repo_key),
		sha: str(row.commit_sha).toLowerCase(),
		committedMs: num(row.committed_ms),
		addedLines: num(row.added_lines),
		agentLines: num(row.agent_lines),
	};
}

/** Ledger commits whose SHA starts with any of the revisions (a build may carry a short SHA). */
export async function commitsForRevisions(tenantId: string, repoKeys: string[], revisions: string[], read: ReadOptions = {}): Promise<LedgerCommit[]> {
	const revs = Array.from(new Set(revisions.map((r) => r.toLowerCase()).filter((r) => REVISION.test(r))));
	if (!revs.length || !repoKeys.length) return [];
	const data = await rows(
		tenantId,
		`SELECT repo_key, lower(commit_sha) AS commit_sha, toUnixTimestamp64Milli(committed_at) AS committed_ms, added_lines, agent_lines
		FROM ${AI_CODE_ATTESTATIONS_TABLE} FINAL
		WHERE ${tenantPredicate(tenantId)}
			AND has({repos:Array(String)}, repo_key)
			AND arrayExists(r -> startsWith(lower(commit_sha), r), {revisions:Array(String)})
		LIMIT 1000`,
		{ repos: repoKeys, revisions: revs },
		read
	);
	return data.map(toCommit);
}

/** Walked commits after `fromMs` up to and including `toMs`, newest first. */
export async function commitsBetween(
	tenantId: string,
	repoKey: string,
	fromMs: number,
	toMs: number,
	limit: number,
	read: ReadOptions = {}
): Promise<LedgerCommit[]> {
	const data = await rows(
		tenantId,
		`SELECT repo_key, lower(commit_sha) AS commit_sha, toUnixTimestamp64Milli(committed_at) AS committed_ms, added_lines, agent_lines
		FROM ${AI_CODE_ATTESTATIONS_TABLE} FINAL
		WHERE ${tenantPredicate(tenantId)}
			AND repo_key = {repo:String}
			AND committed_at > fromUnixTimestamp64Milli({from:Int64})
			AND committed_at <= fromUnixTimestamp64Milli({to:Int64})
		ORDER BY committed_at DESC
		LIMIT {limit:UInt32}`,
		{ repo: repoKey, from: Math.floor(fromMs), to: Math.floor(toMs), limit: Math.max(1, Math.floor(limit)) },
		read
	);
	return data.map(toCommit);
}

export type LedgerFile = { repoKey: string; path: string; addedLines: number; agentLines: number };

/** Per ledger file: fingerprinted lines added in walked commits and how many an agent wrote. */
export async function ledgerFiles(tenantId: string, repoKeys: string[], basenames: string[], read: ReadOptions = {}): Promise<LedgerFile[]> {
	const names = Array.from(new Set(basenames.filter(Boolean))).slice(0, 5000);
	if (!names.length || !repoKeys.length) return [];
	const data = await rows(
		tenantId,
		`SELECT repo_key, f.1 AS path, sum(f.2) AS added_lines, sum(f.3) AS agent_lines
		FROM ${AI_CODE_ATTESTATIONS_TABLE} FINAL
		ARRAY JOIN JSONExtract(payload, 'files', 'Array(Tuple(path String, addedLines UInt32, agentLines UInt32))') AS f
		WHERE ${tenantPredicate(tenantId)}
			AND has({repos:Array(String)}, repo_key)
			AND has({names:Array(String)}, basename(f.1))
		GROUP BY repo_key, path
		LIMIT 20000`,
		{ repos: repoKeys, names },
		read
	);
	return data.map((row) => ({ repoKey: str(row.repo_key), path: str(row.path), addedLines: num(row.added_lines), agentLines: num(row.agent_lines) }));
}

const basename = (path: string) => path.replace(/\\/g, "/").split("/").pop() || "";

/**
 * The one ledger file a runtime path is: exact, or a unique suffix match
 * either way (`/app/src/x.py` ↔ `src/x.py`; `src/x.py` ↔ `services/api/src/x.py`).
 * Ambiguous or no match gives null rather than a guess.
 */
export function matchLedgerFile(codeFile: string, candidates: LedgerFile[]): LedgerFile | null {
	const runtime = codeFile.replace(/\\/g, "/");
	const exact = candidates.filter((f) => f.path === runtime.replace(/^\/+/, ""));
	if (exact.length === 1) return exact[0];
	const matches = candidates.filter((f) => ledgerPathMatches(runtime, f.path) || ledgerPathMatches(f.path, runtime));
	return matches.length === 1 ? matches[0] : null;
}

export function bucketFor(agentShare: number | null, addedLines: number): AuthorshipBucket {
	if (agentShare === null || addedLines < AUTHORSHIP_THRESHOLDS.minAddedLines) return "unknown";
	if (agentShare >= AUTHORSHIP_THRESHOLDS.agentAtLeast) return "agent";
	if (agentShare <= AUTHORSHIP_THRESHOLDS.humanAtMost) return "human";
	return "mixed";
}

const BUCKETS: AuthorshipBucket[] = ["agent", "mixed", "human", "unknown"];

export function emptyAuthorship(status: AuthorshipReport["status"]): AuthorshipReport {
	return {
		status,
		buckets: [],
		matchedFiles: 0,
		unmatchedFiles: 0,
		agentAtLeast: AUTHORSHIP_THRESHOLDS.agentAtLeast,
		humanAtMost: AUTHORSHIP_THRESHOLDS.humanAtMost,
		files: [],
	};
}

/** Pure: code paths and ledger files → cost by authorship of the calling file. */
export function authorshipFromFiles(paths: CodePath[], projectRepoKeys: string[], files: LedgerFile[]): AuthorshipReport {
	const withFile = paths.filter((p) => p.codeFile);
	if (!withFile.length) return emptyAuthorship("no_file_paths");
	const project = new Set(projectRepoKeys);
	const stats = new Map<AuthorshipBucket, AuthorshipBucketStats>(
		BUCKETS.map((bucket) => [bucket, { bucket, paths: 0, calls: 0, requests: 0, cost: 0, costPerCall: 0 }])
	);
	const fileRows = new Map<string, AuthorshipReport["files"][number]>();
	const unmatched = new Set<string>();
	for (const path of withFile) {
		const named = repoKeyFor(path.repository);
		const repos = named && project.has(named) ? [named] : named ? [] : projectRepoKeys;
		const match = matchLedgerFile(
			path.codeFile,
			files.filter((f) => repos.includes(f.repoKey))
		);
		const agentShare = match ? share(match.agentLines, match.addedLines) : null;
		const bucket = match ? bucketFor(agentShare, match.addedLines) : "unknown";
		if (!match) unmatched.add(path.codeFile);
		const s = stats.get(bucket)!;
		s.paths += 1;
		s.calls += path.calls;
		s.requests += path.traces;
		s.cost += path.cost;
		if (match) {
			const key = `${match.repoKey}|${match.path}`;
			const row = fileRows.get(key) ?? {
				file: path.codeFile,
				repoKey: match.repoKey,
				repoPath: match.path,
				addedLines: match.addedLines,
				agentLines: match.agentLines,
				agentShare: agentShare ?? 0,
				bucket,
				cost: 0,
			};
			row.cost += path.cost;
			fileRows.set(key, row);
		}
	}
	const buckets = BUCKETS.map((b) => stats.get(b)!)
		.filter((s) => s.paths > 0)
		.map((s) => ({ ...s, costPerCall: s.calls > 0 ? s.cost / s.calls : 0 }));
	return {
		...emptyAuthorship(fileRows.size ? "available" : "no_matches"),
		buckets,
		matchedFiles: fileRows.size,
		unmatchedFiles: unmatched.size,
		files: Array.from(fileRows.values()).sort((a, b) => b.cost - a.cost).slice(0, 50),
	};
}

function emptyRelease(status: ReleaseAttribution["status"], c: VersionComparison, repoKey = ""): ReleaseAttribution {
	return {
		status,
		repoKey,
		fromRevision: c.previous?.revision || "",
		toRevision: c.latest.revision,
		commits: [],
		truncated: false,
		addedLines: 0,
		agentLines: 0,
		agentShare: null,
	};
}

function findCommit(commits: LedgerCommit[], repoKeys: string[], revision: string): LedgerCommit | null {
	const found = commits.filter((c) => repoKeys.includes(c.repoKey) && c.sha.startsWith(revision));
	return found.length === 1 ? found[0] : null;
}

/** Pure: which repository and commits a comparison's two builds resolve to, before the range read. */
export function resolveRelease(
	c: VersionComparison,
	projectRepoKeys: string[],
	known: LedgerCommit[]
): { status: ReleaseAttribution["status"]; repoKey: string; from?: LedgerCommit; to?: LedgerCommit } {
	const toRev = c.latest.revision;
	const fromRev = c.previous?.revision || "";
	if (!toRev || !fromRev) return { status: "no_revision", repoKey: "" };
	const named = repoKeyFor(c.latest.repository) || repoKeyFor(c.previous?.repository || "");
	if (named && !projectRepoKeys.includes(named)) return { status: "repository_not_in_project", repoKey: named };
	const repos = named ? [named] : projectRepoKeys;
	const to = findCommit(known, repos, toRev);
	const from = to ? findCommit(known, [to.repoKey], fromRev) : null;
	if (!to || !from) return { status: "commits_not_walked", repoKey: named || to?.repoKey || "" };
	return { status: "attributed", repoKey: to.repoKey, from, to };
}

function releaseCommit(repoKey: string, c: LedgerCommit): ReleaseCommit {
	return {
		sha: c.sha,
		committedAt: new Date(c.committedMs).toISOString(),
		addedLines: c.addedLines,
		agentLines: c.agentLines,
		agentShare: share(c.agentLines, c.addedLines),
		url: commitUrl(repoKey, c.sha),
	};
}

/**
 * Attaches the release (commits and agent share) to each comparison, and the
 * authorship split to the report. `canReadAiCode` false keeps AI-code data
 * out of the response for callers whose role does not include it.
 */
export async function attributeToLedger(input: {
	tenantId: string;
	canReadAiCode: boolean;
	projectRepoKeys: string[];
	comparisons: VersionComparison[];
	paths: CodePath[];
	/** Settings and cancellation; defaults to the Cost of code limits. */
	read?: ReadOptions;
}): Promise<{ comparisons: VersionComparison[]; authorship: AuthorshipReport }> {
	const { tenantId, canReadAiCode, projectRepoKeys } = input;
	const read: ReadOptions = { settings: input.read?.settings ?? costOfCodeQuerySettings(), signal: input.read?.signal };
	if (!canReadAiCode) {
		return {
			comparisons: input.comparisons.map((c) => ({ ...c, release: c.previous ? emptyRelease("no_access", c) : null })),
			authorship: emptyAuthorship("no_access"),
		};
	}
	if (!projectRepoKeys.length) {
		return {
			comparisons: input.comparisons.map((c) => ({ ...c, release: c.previous ? emptyRelease("repository_not_in_project", c, repoKeyFor(c.latest.repository)) : null })),
			authorship: input.paths.some((p) => p.codeFile) ? emptyAuthorship("no_repositories") : emptyAuthorship("no_file_paths"),
		};
	}

	const withPrevious = input.comparisons.filter((c) => c.previous).slice(0, AUTHORSHIP_THRESHOLDS.maxReleases);
	const revisions = withPrevious.flatMap((c) => [c.latest.revision, c.previous!.revision]).filter(Boolean);
	const [known, files] = await Promise.all([
		commitsForRevisions(tenantId, projectRepoKeys, revisions, read),
		ledgerFiles(tenantId, projectRepoKeys, input.paths.map((p) => basename(p.codeFile)), read),
	]);

	const attributed = new Set(withPrevious);
	// One commit-range read per release, at most two at a time.
	const comparisons = await mapLimited(
		input.comparisons,
		MAX_CONCURRENT_STATEMENTS,
		async (c): Promise<VersionComparison> => {
			if (!c.previous || !attributed.has(c)) return c;
			const resolved = resolveRelease(c, projectRepoKeys, known);
			if (resolved.status !== "attributed" || !resolved.from || !resolved.to) {
				return { ...c, release: emptyRelease(resolved.status, c, resolved.repoKey) };
			}
			const limit = AUTHORSHIP_THRESHOLDS.maxReleaseCommits;
			const range =
				resolved.to.committedMs > resolved.from.committedMs
					? await commitsBetween(tenantId, resolved.repoKey, resolved.from.committedMs, resolved.to.committedMs, limit + 1, read)
					: [];
			const listed = range.slice(0, limit);
			const addedLines = listed.reduce((sum, x) => sum + x.addedLines, 0);
			const agentLines = listed.reduce((sum, x) => sum + x.agentLines, 0);
			return {
				...c,
				release: {
					status: "attributed",
					repoKey: resolved.repoKey,
					fromRevision: resolved.from.sha,
					toRevision: resolved.to.sha,
					commits: listed.map((x) => releaseCommit(resolved.repoKey, x)),
					truncated: range.length > limit,
					addedLines,
					agentLines,
					agentShare: share(agentLines, addedLines),
				},
			};
		},
		read.signal
	);
	return { comparisons, authorship: authorshipFromFiles(input.paths, projectRepoKeys, files) };
}
