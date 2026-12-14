import prisma from "@/lib/prisma";
import { GitHubApiError, GitHubClient, splitRepoKey, type GitHubFetch } from "@/lib/platform/ai-code/github";
import { resolveSourceSecret } from "@/lib/platform/connectors/datasource/http/secret";
import { parseObject } from "@/lib/platform/connectors/pull/secrets";
import { scannerRefFromTarget, scannerRepoKey } from "@/lib/platform/connectors/scanner/target";
import { resolveCodingAgentsClickHouseDbConfigId } from "@/lib/platform/coding-agents/source";
import { withLease } from "@/lib/scheduler/lease";
import { consoleLog } from "@/utils/log";
import { dependencyScan, type DependencyPackage } from "./dependency-scan";
import { isLockfilePath, MAX_LOCKFILE_BYTES, parseLockfile } from "./lockfiles";
import { matchPackages, type OsvClient, type VulnCacheStore } from "./osv";
import { CODE_SCAN_LIMITS } from "./scan-input";
import { saveCodeScan } from "./scans";
import { prismaVulnCache } from "./vuln-cache";

// SHIELD: code security — repository dependency scanning.
//
// For a GitHub repository the AI-code feature already reads (a scanner
// connector with its read-only token), and only once someone turns it on for
// that repository (settings.dependencyScan, off by default), this lists the
// branch's tree, fetches ONLY the lock and manifest files lockfiles.ts reads
// (by blob, at most MAX_FILES files of at most MAX_LOCKFILE_BYTES, nothing
// under node_modules, vendor and the like), parses them in process and
// matches the packages against OSV. Nothing is cloned, no other file is read,
// and the files themselves are not kept: only the package names, versions
// and the lock file each came from, as a "repository" code scan target
// (app = owner/repo, target name = owner/repo@branch).
//
// Daily, with the runtime match: when the branch head has not moved since the
// last scan, the stored package list is matched again without reading
// GitHub, so a new advisory appears without a new commit.

export const MAX_FILES = 40;
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const LEASE_TTL_MS = 10 * 60 * 1000;
const METADATA_KEY = "codeDependencies";
export const REPOSITORY_UPLOADER = "repository-scan";

export type RepoConnectorRow = {
	id: string;
	projectId: string | null;
	environment: string;
	settings: string;
	secretRef: string | null;
	metadata: string;
};

export type RepoScanState = {
	at?: string;
	ok?: boolean;
	message?: string;
	commit?: string;
	branch?: string;
	files?: number;
	packages?: number;
	vulnerabilities?: number;
	scanId?: string;
};

export type RepoScanOutcome = RepoScanState & { connectorId: string; repoKey: string | null };

export function dependencyScanEnabled(settings: string | null | undefined): boolean {
	return parseObject(settings).dependencyScan === true;
}

export function readRepoScanState(metadata: string | null | undefined): RepoScanState {
	return parseObject(parseObject(metadata)[METADATA_KEY]) as RepoScanState;
}

async function writeRepoScanState(connectorId: string, state: RepoScanState) {
	const latest = await prisma.connectorInstance.findUnique({ where: { id: connectorId }, select: { metadata: true } });
	const metadata = parseObject(latest?.metadata);
	await prisma.connectorInstance.update({ where: { id: connectorId }, data: { metadata: JSON.stringify({ ...metadata, [METADATA_KEY]: state }) } });
}

export function repoOf(row: Pick<RepoConnectorRow, "settings">): { repoKey: string; slug: string; owner: string; repo: string; ref?: string } | null {
	const settings = parseObject(row.settings);
	const target = String(settings.target || "");
	const repoKey = scannerRepoKey(target);
	const parts = splitRepoKey(repoKey);
	if (!repoKey || !parts) return null;
	const ref = typeof settings.ref === "string" && settings.ref.trim() ? settings.ref.trim() : scannerRefFromTarget(target);
	return { repoKey, slug: `${parts.owner}/${parts.repo}`, owner: parts.owner, repo: parts.repo, ref };
}

/** The code scan target a repository's dependency scan is stored under. */
export function repositoryTarget(slug: string, branch: string) {
	return { app: slug, targetType: "repository" as const, targetName: `${slug}@${branch}`.slice(0, 255) };
}

type TreeEntry = { path?: string; type?: string; sha?: string; size?: number };

/** The read-only GitHub calls this needs: the default branch, a branch head, the tree, and blobs. */
export class GitHubDependencyReader {
	private readonly client: GitHubClient;
	constructor(token: string, fetchImpl?: GitHubFetch) {
		this.client = new GitHubClient(token, fetchImpl);
	}

	private repoPath(owner: string, repo: string) {
		return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
	}

	private async read<T>(path: string): Promise<T> {
		const { status, body } = await this.client.probe<T>(path);
		if (status !== 200 || body === null) {
			throw new GitHubApiError(status === 404 ? "Repository or branch not found, or the token cannot read it." : `GitHub returned ${status}.`, status);
		}
		return body;
	}

	async defaultBranch(owner: string, repo: string): Promise<string> {
		const body = await this.read<{ default_branch?: string }>(this.repoPath(owner, repo));
		return body.default_branch || "main";
	}

	async branchHead(owner: string, repo: string, branch: string): Promise<string> {
		const body = await this.read<{ commit?: { sha?: string } }>(`${this.repoPath(owner, repo)}/branches/${encodeURIComponent(branch)}`);
		const sha = body.commit?.sha || "";
		if (!/^[0-9a-f]{40}$/.test(sha)) throw new GitHubApiError("GitHub did not name the branch's head commit.", 500);
		return sha;
	}

	/** The lock and manifest files of a commit's tree, smallest first, within the caps. */
	async lockfiles(owner: string, repo: string, sha: string): Promise<{ files: Array<{ path: string; sha: string; size: number }>; truncated: boolean }> {
		const body = await this.read<{ tree?: TreeEntry[]; truncated?: boolean }>(`${this.repoPath(owner, repo)}/git/trees/${sha}?recursive=1`);
		const candidates = (Array.isArray(body.tree) ? body.tree : [])
			.filter((e) => e.type === "blob" && typeof e.path === "string" && typeof e.sha === "string" && /^[0-9a-f]{40}$/.test(e.sha) && isLockfilePath(e.path))
			.map((e) => ({ path: e.path as string, sha: e.sha as string, size: Number(e.size) || 0 }))
			.filter((e) => e.size > 0 && e.size <= MAX_LOCKFILE_BYTES)
			.sort((a, b) => a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path));
		const files: Array<{ path: string; sha: string; size: number }> = [];
		let total = 0;
		for (const f of candidates) {
			if (files.length >= MAX_FILES || total + f.size > MAX_TOTAL_BYTES) break;
			files.push(f);
			total += f.size;
		}
		return { files, truncated: body.truncated === true || files.length < candidates.length };
	}

	/** One file's text, by blob. */
	async blobText(owner: string, repo: string, sha: string): Promise<string> {
		const body = await this.read<{ content?: string; encoding?: string; size?: number }>(`${this.repoPath(owner, repo)}/git/blobs/${sha}`);
		if (body.encoding !== "base64" || typeof body.content !== "string" || (body.size ?? 0) > MAX_LOCKFILE_BYTES) return "";
		return Buffer.from(body.content, "base64").toString("utf8");
	}
}

async function storedPackages(tenantId: string, target: ReturnType<typeof repositoryTarget>): Promise<DependencyPackage[] | null> {
	const latest = await prisma.codeScan.findFirst({ where: { databaseConfigId: tenantId, ...target }, orderBy: { createdAt: "desc" }, select: { id: true } });
	if (!latest) return null;
	const rows = await prisma.codeScanComponent.findMany({
		where: { databaseConfigId: tenantId, scanId: latest.id },
		select: { ecosystem: true, name: true, version: true, direct: true, file: true },
		take: CODE_SCAN_LIMITS.components,
	});
	return rows.map((r) => ({ ecosystem: r.ecosystem, name: r.name, version: r.version, direct: r.direct, file: r.file }));
}

type Deps = { fetchImpl?: GitHubFetch; store?: VulnCacheStore; osvClient?: OsvClient; now?: Date };

/** Scans one opted-in repository and records the outcome on its connector. */
export async function scanRepository(row: RepoConnectorRow, deps: Deps = {}): Promise<RepoScanOutcome> {
	const now = deps.now ?? new Date();
	const repo = repoOf(row);
	const base = { connectorId: row.id, repoKey: repo?.repoKey ?? null, at: now.toISOString() };
	if (!repo) return { ...base, ok: false, message: "The connector does not point at a GitHub repository." };
	if (!dependencyScanEnabled(row.settings)) return { ...base, ok: false, message: "Dependency scanning is off for this repository." };
	if (!row.projectId) return { ...base, ok: false, message: "The connector has no project." };
	const tenantId = await resolveCodingAgentsClickHouseDbConfigId({ environment: row.environment, projectId: row.projectId });
	if (!tenantId) return { ...base, ok: false, message: "No data source is configured for this project and environment." };

	const secret = await resolveSourceSecret(row.secretRef, undefined, row.projectId, { clickHouseVault: false }).catch(() => ({ credentials: {} as Record<string, string> }));
	const reader = new GitHubDependencyReader(secret.credentials.githubToken || secret.credentials.token || "", deps.fetchImpl);
	const previous = readRepoScanState(row.metadata);
	const branch = repo.ref || (await reader.defaultBranch(repo.owner, repo.repo));
	const commit = await reader.branchHead(repo.owner, repo.repo, branch);
	const target = repositoryTarget(repo.slug, branch);

	let packages: DependencyPackage[] | null = null;
	let files = previous.files ?? 0;
	let truncated = false;
	if (previous.ok && previous.commit === commit && previous.branch === branch) packages = await storedPackages(tenantId, target);
	if (!packages) {
		const listed = await reader.lockfiles(repo.owner, repo.repo, commit);
		truncated = listed.truncated;
		files = listed.files.length;
		packages = [];
		for (const f of listed.files) {
			if (packages.length >= CODE_SCAN_LIMITS.components) {
				truncated = true;
				break;
			}
			packages.push(...parseLockfile(f.path, await reader.blobText(repo.owner, repo.repo, f.sha)));
		}
	}

	const result = await matchPackages(packages, { store: deps.store ?? prismaVulnCache, client: deps.osvClient, now });
	if (!result.complete) return { ...base, ok: false, commit, branch, message: result.error || "The vulnerability lookup could not finish; the previous result stands." };
	const scan = dependencyScan({ ...target, commit, branch }, packages, result, { components: CODE_SCAN_LIMITS.components, vulnerabilities: CODE_SCAN_LIMITS.vulnerabilities });
	if (truncated) scan.truncated = true;
	const saved = await saveCodeScan(tenantId, scan, REPOSITORY_UPLOADER);
	return {
		...base,
		ok: true,
		commit,
		branch,
		files,
		packages: scan.components.length,
		vulnerabilities: scan.findings.length,
		scanId: saved.id,
		message: `Matched ${scan.components.length} packages from ${files} files; ${scan.findings.length} vulnerabilities.`,
	};
}

/** Runs one repository under a lease and records the outcome on its connector. Never throws. */
export async function scanRepositoryNow(row: RepoConnectorRow, deps: Deps = {}): Promise<RepoScanOutcome> {
	const leased = await withLease(`code-deps:${row.id}`, LEASE_TTL_MS, async () => {
		let outcome: RepoScanOutcome;
		try {
			outcome = await scanRepository(row, deps);
		} catch (error) {
			const message = error instanceof GitHubApiError ? error.message : "The repository could not be scanned.";
			if (!(error instanceof GitHubApiError)) consoleLog(`Repository dependency scan failed: ${error instanceof Error ? error.name : "error"}`);
			outcome = { connectorId: row.id, repoKey: repoOf(row)?.repoKey ?? null, at: (deps.now ?? new Date()).toISOString(), ok: false, message: message.slice(0, 300) };
		}
		const { connectorId: _c, repoKey: _r, ...state } = outcome;
		// A failed run keeps the last good commit, so the next run can still match its stored packages.
		const previous = readRepoScanState(row.metadata);
		await writeRepoScanState(row.id, state.ok ? state : { ...previous, at: state.at, ok: false, message: state.message });
		return outcome;
	});
	return leased.ran ? leased.result : { connectorId: row.id, repoKey: repoOf(row)?.repoKey ?? null, ok: false, message: "A scan of this repository is already running." };
}

/** The scheduled run: every opted-in repository whose organization has Security. */
export async function scanOptedInRepositories(deps: Deps = {}): Promise<{ scanned: number; ok: number; failed: number; skippedOrganisations: number }> {
	const rows = await prisma.connectorInstance.findMany({
		where: { category: "scanner", status: { not: "disabled" } },
		select: { id: true, projectId: true, environment: true, settings: true, secretRef: true, metadata: true, organisationId: true },
	});
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	let scanned = 0;
	let ok = 0;
	for (const row of rows) {
		if (!dependencyScanEnabled(row.settings) || !repoOf(row)) continue;
		if (!(await gate.allows(row.organisationId))) continue;
		scanned += 1;
		if ((await scanRepositoryNow(row, deps)).ok) ok += 1;
	}
	return { scanned, ok, failed: scanned - ok, skippedOrganisations: gate.skipped() };
}

/**
 * Turns dependency scanning on or off for one connector. Turning it off also
 * deletes what the scans stored for the repository (its "repository" targets
 * and their findings and components), so nothing stays that was opted out.
 */
export async function setDependencyScan(row: RepoConnectorRow & { databaseConfigId?: string | null }, enabled: boolean): Promise<{ before: boolean; after: boolean; removedScans: number }> {
	const before = dependencyScanEnabled(row.settings);
	const latest = await prisma.connectorInstance.findUnique({ where: { id: row.id }, select: { settings: true, metadata: true } });
	const settings = parseObject(latest?.settings);
	await prisma.connectorInstance.update({ where: { id: row.id }, data: { settings: JSON.stringify({ ...settings, dependencyScan: enabled }) } });
	let removedScans = 0;
	if (!enabled) {
		const repo = repoOf(row);
		const tenantId = row.projectId ? await resolveCodingAgentsClickHouseDbConfigId({ environment: row.environment, projectId: row.projectId }) : null;
		if (repo && tenantId) {
			const removed = await prisma.codeScan.deleteMany({ where: { databaseConfigId: tenantId, app: repo.slug, targetType: "repository" } });
			removedScans = removed.count;
		}
		const metadata = parseObject(latest?.metadata);
		delete metadata[METADATA_KEY];
		await prisma.connectorInstance.update({ where: { id: row.id }, data: { metadata: JSON.stringify(metadata) } });
	}
	return { before, after: enabled, removedScans };
}
