import prisma from "@/lib/prisma";
import { withLease } from "@/lib/scheduler/lease";
import { connectorDataCollector } from "@/lib/platform/common";
import { TENANT_COLUMN } from "@/lib/platform/collector/tenant";
import { resolveSourceSecret } from "@/lib/platform/connectors/datasource/http/secret";
import { parseObject } from "@/lib/platform/connectors/pull/secrets";
import { scannerRefFromTarget, scannerRepoKey } from "@/lib/platform/connectors/scanner/target";
import { resolveCodingAgentsClickHouseDbConfigId } from "@/lib/platform/coding-agents/source";
import { tracesTableRef } from "@/lib/platform/traces/clickhouse-read";
import { classifyAuthor, classifyRework, commitTitle, type AuthorKind } from "./classify";
import { findCostPatterns } from "./cost-rules";
import { authorCandidates, effortWindow, measuredEditorSeconds, shareMinutes } from "./effort";
import { lineFingerprint } from "./fingerprint";
import { GitHubPullsClient, splitRepoKey, type GitHubCommitDetail, type GitHubFetch } from "./github";
import { checkPulls } from "./pr-check";
import { attestationRow, buildAttestation, getAttestationKey, writeAttestations, type AttestationFile, type AttestationKey } from "./attestation";
import { commitsSeenByHooks, ledgerPathMatches, lookupProvenance, syncProvenance, type ProvenanceRow } from "./ledger";
import { parsePatch } from "./patch";
import { readAiCodeSettings } from "./settings";
// SHIELD: developer standards — repository posture, read with the same token.
import { postureDue, refreshRepoPosture } from "./repo-posture-store";
import { AI_CODE_FINDINGS_TABLE, AI_CODE_REWORK_TABLE } from "./tables";

// The repository walk.
//
// For every scanner connector that points at a GitHub repository, this
// brings the provenance ledger up to date from the edit spans, then reads the
// commits since the last walk. Each commit's patch is fingerprinted the same
// way the hook fingerprints an agent's edit, and the two are matched:
//
//   removed lines that match the ledger   = agent-written lines someone changed
//   added lines that match the ledger     = lines an agent wrote in this commit
//
// From those two counts, and the commit message, come the author (agent or
// person) and the rework tier. The cost rules run over the added lines at the
// same time, tagged with the same author, so the report can say how often an
// agent, versus a person, adds an expensive pattern.

export type AiCodeWalkOutcome = {
	ok: boolean;
	connectorId: string;
	repoKey: string | null;
	message: string;
	commitsWalked: number;
	reworkRows: number;
	findingRows: number;
	ledgerRows: number;
	/** The newest commit walked, which the next run starts after. */
	lastWalkedAt?: string;
};

export type AiCodeWalkState = {
	at?: string;
	ok?: boolean;
	message?: string;
	repoKey?: string;
	lastWalkedAt?: string;
	ledgerWatermark?: string;
	commitsWalked?: number;
	reworkRows?: number;
	findingRows?: number;
	ledgerRows?: number;
	/** Per pull request number: the head last checked and the comment that carries the check. */
	pulls?: Record<string, { headSha: string; commentId?: number; at: string }>;
	pullsChecked?: number;
	pullsMessage?: string;
};

const METADATA_KEY = "aiCode";
const DEFAULT_LOOKBACK_DAYS = 30;
const LEDGER_LOOKBACK_DAYS = 90;
const MAX_COMMITS_PER_RUN = 150;
const MAX_FILES_PER_COMMIT = 200;
const WALK_INTERVAL_MS = 6 * 3600 * 1000;
const LEASE_TTL_MS = 10 * 60 * 1000;

type ConnectorRow = {
	id: string;
	type: string;
	name: string;
	projectId: string | null;
	environment: string;
	settings: string;
	secretRef: string | null;
	metadata: string;
	status: string;
};

export function readWalkState(metadata: string | null | undefined): AiCodeWalkState {
	const parsed = parseObject(metadata);
	return parseObject(parsed[METADATA_KEY]) as AiCodeWalkState;
}

async function writeWalkState(connectorId: string, state: AiCodeWalkState) {
	const latest = await prisma.connectorInstance.findUnique({ where: { id: connectorId }, select: { metadata: true } });
	const metadata = parseObject(latest?.metadata);
	await prisma.connectorInstance.update({
		where: { id: connectorId },
		data: { metadata: JSON.stringify({ ...metadata, [METADATA_KEY]: { ...readWalkState(latest?.metadata), ...state } }) },
	});
}

function chTime(value: Date): string {
	return value.toISOString().slice(0, 23).replace("T", " ");
}

function repoTarget(row: ConnectorRow): { repoKey: string; slug: string; owner: string; repo: string; ref?: string } | null {
	const settings = parseObject(row.settings);
	const target = String(settings.target || "");
	const repoKey = scannerRepoKey(target);
	const parts = splitRepoKey(repoKey);
	if (!repoKey || !parts) return null;
	const ref = typeof settings.ref === "string" && settings.ref.trim() ? settings.ref.trim() : scannerRefFromTarget(target);
	return { repoKey, slug: `${parts.owner}/${parts.repo}`, owner: parts.owner, repo: parts.repo, ref };
}

type FileAnalysis = {
	reworkRow: Record<string, unknown> | null;
	findingRows: Array<Record<string, unknown>>;
};

/** Fingerprints every line of a patch: the removed side and the added side. */
function fingerprintPatch(patch: ReturnType<typeof parsePatch>) {
	const removed = patch.removed.map((line) => ({ ...line, fingerprint: lineFingerprint(line.text) })).filter((line) => line.fingerprint);
	const added = patch.added.map((line) => ({ ...line, fingerprint: lineFingerprint(line.text) })).filter((line) => line.fingerprint);
	return { removed, added };
}

export function analyseCommitFile(options: {
	tenantId: string;
	repoKey: string;
	commit: GitHubCommitDetail;
	file: { filename: string; previousFilename?: string; patch?: string };
	ledger: ProvenanceRow[];
	shaSeenByHook: boolean;
	windowDays: number;
}): FileAnalysis {
	const patch = parsePatch(options.file.patch);
	const { removed, added } = fingerprintPatch(patch);
	const committedAt = new Date(options.commit.committedAt);

	const oldPath = options.file.previousFilename || options.file.filename;
	const rowsFor = (fingerprint: string, path: string) =>
		options.ledger.filter((row) => row.fingerprint === fingerprint && ledgerPathMatches(row.file_path, path));

	// Which agent-written lines this commit changed, and who wrote them.
	const changedAi = new Map<string, ProvenanceRow[]>();
	for (const line of removed) {
		const rows = rowsFor(line.fingerprint!, oldPath);
		if (rows.length) changedAi.set(line.fingerprint!, rows);
	}
	// Which added lines an agent wrote (so the commit itself is agent work).
	const addedBy = new Map<string, ProvenanceRow[]>();
	for (const line of added) {
		const rows = rowsFor(line.fingerprint!, options.file.filename);
		if (rows.length) addedBy.set(line.fingerprint!, rows);
	}

	const authorKind: AuthorKind = classifyAuthor({
		shaSeenByHook: options.shaSeenByHook,
		addedMatched: addedBy.size,
		addedFingerprinted: added.length,
	});

	// The cost rules run over every added line, tagged with who wrote it.
	const findingRows = findCostPatterns(options.file.filename, patch.hunks).map((finding) => {
		const fingerprint = lineFingerprint(finding.excerpt);
		const writers = fingerprint ? addedBy.get(fingerprint) || [] : [];
		return {
			[TENANT_COLUMN]: options.tenantId,
			repo_key: options.repoKey,
			commit_sha: options.commit.sha,
			file_path: options.file.filename,
			line: finding.line,
			rule_id: finding.ruleId,
			cost_driver: finding.driver,
			severity: finding.severity,
			title: finding.title,
			author_kind: writers.length ? "agent" : authorKind,
			session_id: writers[0]?.session_id || "",
			edit_trace_id: writers[0]?.trace_id || "",
			edit_span_id: writers[0]?.span_id || "",
			excerpt: finding.excerpt,
			committed_at: chTime(committedAt),
		};
	});

	if (!changedAi.size) return { reworkRow: null, findingRows };

	const provenance = Array.from(changedAi.values()).flat();
	// A session changing its own lines is the agent iterating, not rework.
	const ownSessions = new Set(Array.from(addedBy.values()).flat().map((row) => row.session_id));
	const foreign = provenance.filter((row) => !ownSessions.has(row.session_id));
	if (!foreign.length) return { reworkRow: null, findingRows };

	const firstWritten = foreign.reduce<Date | null>((earliest, row) => {
		const at = new Date(row.written_at.replace(" ", "T") + "Z");
		if (Number.isNaN(at.getTime())) return earliest;
		return !earliest || at < earliest ? at : earliest;
	}, null);
	const hoursSince = firstWritten ? (committedAt.getTime() - firstWritten.getTime()) / 3600000 : Number.NaN;
	const verdict = classifyRework({ message: options.commit.message, hoursSinceAiWrite: hoursSince, windowDays: options.windowDays });
	if (!verdict) return { reworkRow: null, findingRows };

	const unique = (values: string[]) => Array.from(new Set(values.filter(Boolean))).slice(0, 20);
	return {
		findingRows,
		reworkRow: {
			[TENANT_COLUMN]: options.tenantId,
			repo_key: options.repoKey,
			commit_sha: options.commit.sha,
			file_path: options.file.filename,
			committed_at: chTime(committedAt),
			author_kind: authorKind,
			author_login: options.commit.authorLogin,
			author_email: options.commit.authorEmail,
			tier: verdict.tier,
			signal: verdict.signal,
			commit_title: commitTitle(options.commit.message),
			commit_url: options.commit.url,
			ai_lines_changed: changedAi.size,
			human_lines_added: authorKind === "human" ? added.length - addedBy.size : 0,
			agent_lines_added: addedBy.size,
			session_ids: unique(foreign.map((row) => row.session_id)),
			vendors: unique(foreign.map((row) => row.vendor)),
			ai_authors: unique(foreign.map((row) => row.user_name)),
			ai_models: unique(foreign.map((row) => row.model)),
			ai_permission_modes: unique(foreign.map((row) => row.permission_mode)),
			first_ai_written_at: chTime(firstWritten || committedAt),
			hours_since_ai_write: Math.round(hoursSince * 100) / 100,
			edit_trace_id: foreign[0].trace_id || "",
			edit_span_id: foreign[0].span_id || "",
			measured_minutes: 0,
			measured_user: "",
		},
	};
}

/** What a commit's attestation states: per file, fingerprinted added lines and how many an agent wrote. */
export function attestCommit(
	repoKey: string,
	commit: GitHubCommitDetail,
	parsed: Array<{ file: { filename: string }; patch: ReturnType<typeof parsePatch> }>,
	ledger: ProvenanceRow[]
) {
	const byFingerprint = new Map<string, ProvenanceRow[]>();
	for (const row of ledger) byFingerprint.set(row.fingerprint, [...(byFingerprint.get(row.fingerprint) || []), row]);
	const sessions = new Set<string>();
	const vendors = new Set<string>();
	const models = new Set<string>();
	const files: AttestationFile[] = [];
	for (const { file, patch } of parsed) {
		let addedLines = 0;
		let agentLines = 0;
		for (const line of patch.added) {
			const fp = lineFingerprint(line.text);
			if (!fp) continue;
			addedLines += 1;
			const writers = (byFingerprint.get(fp) || []).filter((row) => ledgerPathMatches(row.file_path, file.filename));
			if (!writers.length) continue;
			agentLines += 1;
			for (const row of writers) {
				sessions.add(row.session_id);
				if (row.vendor) vendors.add(row.vendor);
				if (row.model) models.add(row.model);
			}
		}
		if (addedLines > 0) files.push({ path: file.filename, addedLines, agentLines });
	}
	return {
		repoKey,
		sha: commit.sha,
		committedAt: commit.committedAt,
		author: commit.authorLogin || commit.authorEmail || "",
		files,
		sessions: Array.from(sessions),
		vendors: Array.from(vendors),
		models: Array.from(models),
	};
}

async function insertRows(tenantId: string, table: string, rows: Array<Record<string, unknown>>) {
	if (!rows.length) return;
	const { err } = await connectorDataCollector({ table, values: rows, format: "JSONEachRow" }, "insert", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : `Could not write ${table}.`);
}

/** Walks one connector's repository. */
export async function walkConnector(
	row: ConnectorRow,
	options: { fetchImpl?: GitHubFetch; now?: Date; maxCommits?: number } = {}
): Promise<AiCodeWalkOutcome> {
	const now = options.now ?? new Date();
	const target = repoTarget(row);
	const base = { connectorId: row.id, repoKey: target?.repoKey ?? null, commitsWalked: 0, reworkRows: 0, findingRows: 0, ledgerRows: 0 };
	if (!target) return { ...base, ok: false, message: "The connector does not point at a GitHub repository." };
	if (!row.projectId) return { ...base, ok: false, message: "The connector has no project." };

	const tenantId = await resolveCodingAgentsClickHouseDbConfigId({ environment: row.environment, projectId: row.projectId });
	if (!tenantId) return { ...base, ok: false, message: "No ClickHouse data source is configured for this project and environment." };

	const state = readWalkState(row.metadata);
	const settings = await readAiCodeSettings(tenantId, row.projectId);
	const tracesTable = await tracesTableRef(tenantId);

	// 1. The ledger, from the edit spans.
	const ledgerSince = state.ledgerWatermark ? new Date(state.ledgerWatermark) : new Date(now.getTime() - LEDGER_LOOKBACK_DAYS * 86400000);
	const ledger = await syncProvenance({ tenantId, tracesTable, repoKey: target.repoKey, repoSlug: target.slug, since: ledgerSince });
	if (ledger.watermark) await writeWalkState(row.id, { ledgerWatermark: ledger.watermark.toISOString() });

	// 2. The commits since the last walk.
	const secret = await resolveSourceSecret(row.secretRef, undefined, row.projectId, { clickHouseVault: false }).catch(() => ({ credentials: {} as Record<string, string> }));
	const token = secret.credentials.githubToken || secret.credentials.token || "";
	const client = new GitHubPullsClient(token, options.fetchImpl);
	const since = state.lastWalkedAt ? new Date(state.lastWalkedAt) : new Date(now.getTime() - Math.min(settings.windowDays, DEFAULT_LOOKBACK_DAYS) * 86400000);
	const commits = (await client.listCommits(target.owner, target.repo, { ref: target.ref, since, max: options.maxCommits ?? MAX_COMMITS_PER_RUN })).filter(
		(commit) => commit.parents.length <= 1 && commit.sha
	);
	const seenByHook = await commitsSeenByHooks({ tenantId, tracesTable, shas: commits.map((commit) => commit.sha) });

	let reworkRows: Array<Record<string, unknown>> = [];
	let findingRows: Array<Record<string, unknown>> = [];
	let attestationRows: Array<Record<string, unknown>> = [];
	// The signing key is made on first use; without it (a database that
	// refuses) commits still walk, they just carry no statement.
	const signingKey: AttestationKey | null = commits.length ? await getAttestationKey(tenantId).catch(() => null) : null;
	let newest: Date | null = state.lastWalkedAt ? new Date(state.lastWalkedAt) : null;
	// Each author's previous commit in this walk, which bounds the effort
	// window of their next one.
	const previousByAuthor = new Map<string, Date>();

	// Oldest first, so a failure part-way leaves a watermark that resumes cleanly.
	for (const summary of [...commits].reverse()) {
		const commit = await client.getCommit(target.owner, target.repo, summary.sha);
		const files = commit.files.filter((file) => file.patch).slice(0, MAX_FILES_PER_COMMIT);
		const fingerprints = new Set<string>();
		const parsed = files.map((file) => {
			const patch = parsePatch(file.patch);
			for (const line of [...patch.removed, ...patch.added]) {
				const fp = lineFingerprint(line.text);
				if (fp) fingerprints.add(fp);
			}
			return { file, patch };
		});
		const committedAt = new Date(commit.committedAt);
		const ledgerRows = await lookupProvenance({ tenantId, repoKey: target.repoKey, fingerprints: Array.from(fingerprints), before: committedAt });
		if (signingKey) {
			attestationRows.push(attestationRow(tenantId, signingKey, buildAttestation({ ...attestCommit(target.repoKey, commit, parsed, ledgerRows), ledgerWindowDays: settings.windowDays, keyId: signingKey.keyId })));
		}
		const commitRework: Array<Record<string, unknown>> = [];
		for (const { file } of parsed) {
			const analysis = analyseCommitFile({
				tenantId,
				repoKey: target.repoKey,
				commit,
				file,
				ledger: ledgerRows,
				shaSeenByHook: seenByHook.has(commit.sha.toLowerCase()),
				windowDays: settings.windowDays,
			});
			if (analysis.reworkRow) commitRework.push(analysis.reworkRow);
			findingRows.push(...analysis.findingRows);
		}
		// Measured effort: the author's editor and terminal time since their
		// previous commit, shared across this commit's rework rows. Only for
		// a person; an agent's commit has no effort to measure.
		const authorKey = (commit.authorEmail || commit.authorLogin || "").toLowerCase();
		const humanRework = commitRework.filter((row) => row.author_kind === "human");
		if (humanRework.length && authorKey && !Number.isNaN(committedAt.getTime())) {
			const window = effortWindow(committedAt, previousByAuthor.get(authorKey) || null);
			const measured = await measuredEditorSeconds({ tenantId, candidates: authorCandidates(commit.authorEmail, commit.authorLogin), from: window.from, to: window.to }).catch(() => null);
			if (measured && measured.seconds > 0) {
				const minutes = shareMinutes(humanRework as Array<{ ai_lines_changed: number }>, measured.seconds / 60);
				humanRework.forEach((row, index) => {
					row.measured_minutes = minutes[index];
					row.measured_user = measured.userName;
				});
			}
		}
		if (authorKey && !Number.isNaN(committedAt.getTime())) previousByAuthor.set(authorKey, committedAt);
		reworkRows.push(...commitRework);
		if (reworkRows.length >= 500 || findingRows.length >= 2000 || attestationRows.length >= 200) {
			await insertRows(tenantId, AI_CODE_REWORK_TABLE, reworkRows);
			await insertRows(tenantId, AI_CODE_FINDINGS_TABLE, findingRows);
			await writeAttestations(tenantId, attestationRows);
			base.reworkRows += reworkRows.length;
			base.findingRows += findingRows.length;
			reworkRows = [];
			findingRows = [];
			attestationRows = [];
		}
		if (!Number.isNaN(committedAt.getTime()) && (!newest || committedAt > newest)) newest = committedAt;
		base.commitsWalked += 1;
	}
	await insertRows(tenantId, AI_CODE_REWORK_TABLE, reworkRows);
	await insertRows(tenantId, AI_CODE_FINDINGS_TABLE, findingRows);
	await writeAttestations(tenantId, attestationRows);
	base.reworkRows += reworkRows.length;
	base.findingRows += findingRows.length;
	base.ledgerRows = ledger.rows;

	// 3. Open pull requests, when the project asked for it: a comment and a
	// status on each whose head moved since it was last checked.
	if (settings.prChecks) {
		const pulls = await checkPulls({
			client,
			owner: target.owner,
			repo: target.repo,
			tenantId,
			repoKey: target.repoKey,
			windowDays: settings.windowDays,
			minutesPerLine: settings.minutesPerLine,
			previous: state.pulls || {},
			seenByHook: (shas) => commitsSeenByHooks({ tenantId, tracesTable, shas }),
			lookup: (fingerprints, before) => lookupProvenance({ tenantId, repoKey: target.repoKey, fingerprints, before }),
		}).catch((error) => ({ state: state.pulls || {}, checked: 0, message: (error as Error).message.slice(0, 300) }));
		await writeWalkState(row.id, { pulls: pulls.state, pullsChecked: pulls.checked, pullsMessage: pulls.message });
	}

	// 4. SHIELD: developer standards — the repository's settings (branch
	// protection, reviews, CODEOWNERS, secret scanning, Dependabot, code
	// scanning), at most once a day. A failed read is kept, never thrown.
	if (postureDue(row.metadata, now)) await refreshRepoPosture(row, client, target.owner, target.repo, now);

	const message = commits.length
		? `Walked ${base.commitsWalked} commits; ${base.reworkRows} rework events and ${base.findingRows} cost findings.`
		: "No new commits since the last walk.";
	return { ...base, ok: true, message, ...(newest ? { lastWalkedAt: newest.toISOString() } : {}) };
}

/** Runs one connector under a lease and records the outcome on it. */
export async function walkConnectorNow(row: ConnectorRow, options: { fetchImpl?: GitHubFetch } = {}): Promise<AiCodeWalkOutcome> {
	const leased = await withLease(`ai-code:${row.id}`, LEASE_TTL_MS, async () => {
		let outcome: AiCodeWalkOutcome;
		try {
			outcome = await walkConnector(row, options);
		} catch (error) {
			outcome = {
				ok: false,
				connectorId: row.id,
				repoKey: repoTarget(row)?.repoKey ?? null,
				message: (error as Error).message.slice(0, 500),
				commitsWalked: 0,
				reworkRows: 0,
				findingRows: 0,
				ledgerRows: 0,
			};
		}
		await writeWalkState(row.id, {
			at: new Date().toISOString(),
			ok: outcome.ok,
			message: outcome.message,
			repoKey: outcome.repoKey ?? undefined,
			commitsWalked: outcome.commitsWalked,
			reworkRows: outcome.reworkRows,
			findingRows: outcome.findingRows,
			ledgerRows: outcome.ledgerRows,
			...(outcome.lastWalkedAt ? { lastWalkedAt: outcome.lastWalkedAt } : {}),
		});
		return outcome;
	});
	if (!leased.ran) {
		return { ok: false, connectorId: row.id, repoKey: repoTarget(row)?.repoKey ?? null, message: "A walk of this repository is already running.", commitsWalked: 0, reworkRows: 0, findingRows: 0, ledgerRows: 0 };
	}
	return leased.result;
}

/** The scanner connectors of a project and environment that point at GitHub. */
export async function repoConnectorsFor(projectId: string, environment: string): Promise<ConnectorRow[]> {
	const rows = await prisma.connectorInstance.findMany({
		where: { projectId, environment, category: "scanner", status: { not: "disabled" } },
		orderBy: [{ createdAt: "asc" }],
	});
	return rows.filter((row) => repoTarget(row) !== null);
}

/** A person pressed "Run now": every repository of the current project and environment. */
export async function walkProjectNow(projectId: string, environment: string): Promise<AiCodeWalkOutcome[]> {
	const rows = await repoConnectorsFor(projectId, environment);
	const outcomes: AiCodeWalkOutcome[] = [];
	for (const row of rows) outcomes.push(await walkConnectorNow(row));
	return outcomes;
}

/** The scheduled run: every repository whose last walk is old enough. */
export async function walkDueRepositories(now = new Date()): Promise<{ ran: string[]; skipped: number }> {
	const rows = await prisma.connectorInstance.findMany({ where: { category: "scanner", status: { not: "disabled" } } });
	const ran: string[] = [];
	let skipped = 0;
	// SHIELD: product modules — AI-code provenance is Developer's.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("developer");
	for (const row of rows) {
		if (!repoTarget(row)) continue;
		if (!(await gate.allows(row.organisationId))) {
			skipped += 1;
			continue;
		}
		const state = readWalkState(row.metadata);
		const last = state.at ? new Date(state.at).getTime() : 0;
		if (now.getTime() - last < WALK_INTERVAL_MS) {
			skipped += 1;
			continue;
		}
		await walkConnectorNow(row);
		ran.push(row.id);
	}
	return { ran, skipped };
}
