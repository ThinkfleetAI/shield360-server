import prisma from "@/lib/prisma";
import { scannerRepoKey } from "@/lib/platform/connectors/scanner/target";
import { splitRepoKey, type GitHubClient } from "./github";
import { readRepoPosture, type RepoPosture } from "./repo-posture";

// SHIELD: developer standards — where a repository's posture is kept.
//
// The posture is read by the repository walk (run.ts) at most once a day and
// kept on the scanner connector's metadata, next to the walk's own state, so
// no table is needed. Control status reads it back for the connectors of the
// environment's own project and environment; a request never names another.
// Nothing here holds the token: only what the repository's settings say.

const METADATA_KEY = "repoPosture";

/** A JSON object from a stored string (or an object already parsed); anything else is empty. Kept local so control status does not load the vault. */
function parseObject(raw: unknown): Record<string, unknown> {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
	if (typeof raw !== "string") return {};
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

/** How often the walk re-reads a repository's settings. */
export const POSTURE_REFRESH_MS = 24 * 3600 * 1000;

export type RepoPostureEntry = {
	/** When the read was attempted. */
	at: string;
	ok: boolean;
	/** Why the read failed; a fixed sentence, never a response body. */
	message?: string;
	posture?: RepoPosture;
};

/** One connected repository as control status sees it. */
export type RepoPostureRecord = {
	connectorId: string;
	repoKey: string;
	entry: RepoPostureEntry | null;
};

export function readPostureEntry(metadata: string | null | undefined): RepoPostureEntry | null {
	const entry = parseObject(parseObject(metadata)[METADATA_KEY]);
	return typeof entry.at === "string" && typeof entry.ok === "boolean" ? (entry as unknown as RepoPostureEntry) : null;
}

async function writePostureEntry(connectorId: string, entry: RepoPostureEntry) {
	const latest = await prisma.connectorInstance.findUnique({ where: { id: connectorId }, select: { metadata: true } });
	const metadata = parseObject(latest?.metadata);
	await prisma.connectorInstance.update({ where: { id: connectorId }, data: { metadata: JSON.stringify({ ...metadata, [METADATA_KEY]: entry }) } });
}

/** Whether the stored read is old enough to read again. */
export function postureDue(metadata: string | null | undefined, now = new Date()): boolean {
	const entry = readPostureEntry(metadata);
	const at = entry ? Date.parse(entry.at) : NaN;
	return !Number.isFinite(at) || now.getTime() - at >= POSTURE_REFRESH_MS;
}

/**
 * Reads the repository's posture and keeps it on the connector. Never throws:
 * a failed read is kept as a failure, so control status says why there is no
 * evidence rather than showing the last good read as current.
 */
export async function refreshRepoPosture(
	connector: { id: string; metadata: string | null },
	client: Pick<GitHubClient, "probe">,
	owner: string,
	repo: string,
	now = new Date()
): Promise<RepoPostureEntry> {
	let entry: RepoPostureEntry;
	try {
		entry = { at: now.toISOString(), ok: true, posture: await readRepoPosture(client, owner, repo, now) };
	} catch (error) {
		entry = { at: now.toISOString(), ok: false, message: (error instanceof Error ? error.message : String(error)).slice(0, 200) };
	}
	await writePostureEntry(connector.id, entry).catch(() => undefined);
	return entry;
}

/** The GitHub repositories connected to one project and environment, with their last posture read. */
export async function listRepoPostures(projectId: string, environment: string): Promise<RepoPostureRecord[]> {
	const rows = await prisma.connectorInstance.findMany({
		where: { projectId, environment, category: "scanner", status: { not: "disabled" } },
		select: { id: true, settings: true, metadata: true },
		orderBy: [{ createdAt: "asc" }],
	});
	const out: RepoPostureRecord[] = [];
	const seen = new Set<string>();
	for (const row of rows) {
		const repoKey = scannerRepoKey(String(parseObject(row.settings).target || ""));
		if (!repoKey || !splitRepoKey(repoKey) || seen.has(repoKey.toLowerCase())) continue;
		seen.add(repoKey.toLowerCase());
		out.push({ connectorId: row.id, repoKey, entry: readPostureEntry(row.metadata) });
	}
	return out;
}
