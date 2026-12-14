import { analyseCommitFile } from "./run";
import type { GitHubCommitFile, GitHubPull, GitHubPullsClient } from "./github";
import { lineFingerprint } from "./fingerprint";
import type { ProvenanceRow } from "./ledger";
import { parsePatch } from "./patch";

// The pull request check.
//
// The rework report lives on a page people have to visit. A pull request is
// where a team lead actually forms an opinion about the tooling, and where a
// cost bug is cheapest to fix. So, when the project turns it on, the walk
// looks at each open pull request whose head moved, works out how much of it
// an agent wrote, which agent-written lines it changes, and which expensive
// patterns it adds, and leaves one comment that it keeps up to date, plus a
// commit status. Informational: the status is always "success" with the
// summary in its description, so nothing is blocked by a rule a person did
// not choose.
//
// The token is the scanner connector's. Reading a pull request needs read
// access; the comment and the status need write. When the token cannot
// write, the walk records that and moves on.

export const PR_CHECK_MARKER = "<!-- shield360-ai-code -->";
export const PR_CHECK_CONTEXT = "shield360/ai-code";

export type PullCheck = {
	number: number;
	headSha: string;
	addedLines: number;
	agentLines: number;
	agentShare: number | null;
	sessions: string[];
	vendors: string[];
	/** Agent-written lines this pull request changes (rework inside the PR). */
	aiLinesChanged: number;
	reworkTier: string | null;
	findings: Array<{ file: string; line: number; title: string; severity: string; driver: string; authorKind: string }>;
	fileCount: number;
	truncated: boolean;
};

export type PullState = Record<string, { headSha: string; commentId?: number; at: string }>;

/** One pull request, analysed the way a commit is: its files against its base. */
export function analysePull(options: {
	tenantId: string;
	repoKey: string;
	pull: GitHubPull;
	files: GitHubCommitFile[];
	ledger: ProvenanceRow[];
	shaSeenByHook: boolean;
	windowDays: number;
}): PullCheck {
	const commit = {
		sha: options.pull.headSha,
		parents: [options.pull.baseSha],
		committedAt: options.pull.updatedAt || new Date().toISOString(),
		authorLogin: options.pull.authorLogin,
		authorEmail: "",
		authorName: options.pull.authorLogin,
		message: options.pull.title,
		url: options.pull.url,
		files: [],
	};
	let addedLines = 0;
	let agentLines = 0;
	let aiLinesChanged = 0;
	let reworkTier: string | null = null;
	const sessions = new Set<string>();
	const vendors = new Set<string>();
	const findings: PullCheck["findings"] = [];
	const files = options.files.filter((file) => file.patch);

	for (const file of files) {
		const patch = parsePatch(file.patch);
		for (const line of patch.added) {
			const fp = lineFingerprint(line.text);
			if (!fp) continue;
			addedLines += 1;
			const writers = options.ledger.filter((row) => row.fingerprint === fp);
			if (writers.length) {
				agentLines += 1;
				for (const row of writers) {
					sessions.add(row.session_id);
					if (row.vendor) vendors.add(row.vendor);
				}
			}
		}
		const analysis = analyseCommitFile({
			tenantId: options.tenantId,
			repoKey: options.repoKey,
			commit,
			file,
			ledger: options.ledger,
			shaSeenByHook: options.shaSeenByHook,
			windowDays: options.windowDays,
		});
		if (analysis.reworkRow) {
			aiLinesChanged += Number(analysis.reworkRow.ai_lines_changed) || 0;
			const tier = String(analysis.reworkRow.tier);
			if (!reworkTier || tier === "high" || (tier === "medium" && reworkTier === "low")) reworkTier = tier;
		}
		for (const finding of analysis.findingRows) {
			findings.push({
				file: String(finding.file_path),
				line: Number(finding.line) || 0,
				title: String(finding.title),
				severity: String(finding.severity),
				driver: String(finding.cost_driver),
				authorKind: String(finding.author_kind),
			});
		}
	}

	return {
		number: options.pull.number,
		headSha: options.pull.headSha,
		addedLines,
		agentLines,
		agentShare: addedLines > 0 ? Math.round((agentLines / addedLines) * 1000) / 1000 : null,
		sessions: Array.from(sessions).slice(0, 20),
		vendors: Array.from(vendors),
		aiLinesChanged,
		reworkTier,
		findings: findings.sort((a, b) => severityRank(a.severity) - severityRank(b.severity)).slice(0, 25),
		fileCount: files.length,
		truncated: options.files.length >= 300,
	};
}

const severityRank = (severity: string) => (severity === "high" ? 0 : severity === "medium" ? 1 : 2);

const DRIVER_LABEL: Record<string, string> = {
	db_iops: "database I/O",
	memory: "memory",
	compute: "compute",
	egress: "egress",
	log_ingest: "log ingest",
	storage: "storage",
};

/** The comment body: short, tabular, and the same shape every time so a reader learns it. */
export function renderComment(check: PullCheck, pageUrl?: string): string {
	const lines: string[] = [PR_CHECK_MARKER, "### Shield360 · AI code", ""];
	const share = check.agentShare === null ? "no fingerprinted lines" : `${(check.agentShare * 100).toFixed(0)}% agent-written`;
	lines.push(`**${check.addedLines.toLocaleString()} added lines** across ${check.fileCount} files: ${share}${check.vendors.length ? ` (${check.vendors.join(", ")})` : ""}.`);
	if (check.aiLinesChanged > 0) {
		const how = check.reworkTier === "high" ? "reverts" : check.reworkTier === "medium" ? "fixes" : "changes";
		lines.push(`This pull request ${how} **${check.aiLinesChanged.toLocaleString()} agent-written lines** from earlier sessions.`);
	}
	lines.push("");
	if (check.findings.length) {
		lines.push("| Pattern | Where | Cost driver | Written by |", "|---|---|---|---|");
		for (const f of check.findings) {
			lines.push(`| ${f.severity === "high" ? "🔴" : f.severity === "medium" ? "🟠" : "⚪"} ${f.title} | \`${f.file}:${f.line}\` | ${DRIVER_LABEL[f.driver] || f.driver} | ${f.authorKind === "agent" ? "agent" : "person"} |`);
		}
	} else {
		lines.push("No expensive patterns in the added lines.");
	}
	if (check.truncated) lines.push("", "_Only the first 300 files were read._");
	lines.push("", `<sub>Fingerprints from the coding-agent hooks; patterns are checkable shapes in the text, not runtime measurements.${pageUrl ? ` [Details](${pageUrl})` : ""}</sub>`);
	return lines.join("\n");
}

/** The status description: what fits in 140 characters. */
export function renderStatus(check: PullCheck): string {
	const parts: string[] = [];
	parts.push(check.agentShare === null ? "no fingerprinted lines" : `${(check.agentShare * 100).toFixed(0)}% agent-written`);
	if (check.aiLinesChanged > 0) parts.push(`${check.aiLinesChanged} agent lines changed`);
	const high = check.findings.filter((f) => f.severity === "high").length;
	parts.push(check.findings.length ? `${check.findings.length} cost pattern${check.findings.length === 1 ? "" : "s"}${high ? ` (${high} high)` : ""}` : "no cost patterns");
	return parts.join(" · ").slice(0, 140);
}

/**
 * Checks every open pull request whose head moved since the last walk, and
 * keeps the comment and status current. Returns the state to remember.
 */
export async function checkPulls(options: {
	client: GitHubPullsClient;
	owner: string;
	repo: string;
	tenantId: string;
	repoKey: string;
	windowDays: number;
	minutesPerLine: number;
	previous: PullState;
	seenByHook: (shas: string[]) => Promise<Set<string>>;
	lookup: (fingerprints: string[], before: Date) => Promise<ProvenanceRow[]>;
	pageUrl?: string;
	maxPulls?: number;
}): Promise<{ state: PullState; checked: number; message: string }> {
	const pulls = (await options.client.listOpenPulls(options.owner, options.repo, options.maxPulls ?? 30)).filter((pull) => !pull.draft && pull.headSha);
	const state: PullState = {};
	const open = new Set(pulls.map((pull) => String(pull.number)));
	// Forget pull requests that are no longer open; keep the rest as they were.
	for (const [number, entry] of Object.entries(options.previous)) if (open.has(number)) state[number] = entry;

	const changed = pulls.filter((pull) => options.previous[String(pull.number)]?.headSha !== pull.headSha);
	if (!changed.length) return { state, checked: 0, message: `${pulls.length} open, none moved.` };
	const seen = await options.seenByHook(changed.map((pull) => pull.headSha));

	let checked = 0;
	let writeFailure = "";
	for (const pull of changed) {
		const files = await options.client.pullFiles(options.owner, options.repo, pull.number);
		const fingerprints = new Set<string>();
		for (const file of files) {
			const patch = parsePatch(file.patch);
			for (const line of [...patch.removed, ...patch.added]) {
				const fp = lineFingerprint(line.text);
				if (fp) fingerprints.add(fp);
			}
		}
		const ledger = await options.lookup(Array.from(fingerprints), new Date());
		const check = analysePull({ tenantId: options.tenantId, repoKey: options.repoKey, pull, files, ledger, shaSeenByHook: seen.has(pull.headSha.toLowerCase()), windowDays: options.windowDays });
		const body = renderComment(check, options.pageUrl);
		const entry = { headSha: pull.headSha, commentId: options.previous[String(pull.number)]?.commentId, at: new Date().toISOString() };
		try {
			if (entry.commentId) {
				await options.client.updateComment(options.owner, options.repo, entry.commentId, body);
			} else {
				const ours = (await options.client.listIssueComments(options.owner, options.repo, pull.number)).find((comment) => comment.body.startsWith(PR_CHECK_MARKER));
				if (ours) {
					await options.client.updateComment(options.owner, options.repo, ours.id, body);
					entry.commentId = ours.id;
				} else {
					entry.commentId = await options.client.createComment(options.owner, options.repo, pull.number, body);
				}
			}
			await options.client.setCommitStatus(options.owner, options.repo, pull.headSha, { state: "success", description: renderStatus(check), context: PR_CHECK_CONTEXT, targetUrl: options.pageUrl });
		} catch (error) {
			writeFailure = (error as Error).message;
		}
		state[String(pull.number)] = entry;
		checked += 1;
	}
	const message = writeFailure ? `${checked} checked; could not write to GitHub: ${writeFailure}` : `${checked} of ${pulls.length} open checked.`;
	return { state, checked, message };
}
