import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { normaliseEntry } from "./hostnames";
import { hashSecret, newPublicKey, newSecret, secretHint } from "./keys";
import { BOT_CHECK_LIMITS, BOT_CHECK_MODES, BOT_CHECK_VERDICTS, isScope, type BotCheckEventRow, type BotCheckMode, type BotCheckSiteRow, type BotCheckSummary, type BotCheckVerdict } from "./types";

// SHIELD: Shield360 Bot Check — the sites of one environment and the checks
// made for them. Always within the caller's current database config, never an
// id from the request: another environment's site is "not found". A secret
// leaves here once, in the answer that created it.

export type BotCheckScope = { databaseConfigId: string; userId: string; organisationId?: string };
export type SiteInputError = "name" | "hostnames" | "mode" | "shape";
export type SiteInput = { name: string; hostnames: string[]; mode: BotCheckMode; allowSandboxed: boolean; highVolume: boolean };

const DAY_HOURS_MS = BOT_CHECK_LIMITS.summaryHours * 3_600_000;
const DAY_MS = 86_400_000;
// Control characters: never in a name.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

const SELECT = { id: true, name: true, publicKey: true, secretHint: true, hostnames: true, mode: true, allowSandboxed: true, highVolume: true, createdAt: true, secretRotatedAt: true } as const;
type Row = Prisma.BotCheckSiteGetPayload<{ select: typeof SELECT }>;

const toSite = (row: Row, checks = 0): BotCheckSiteRow => ({
	id: row.id,
	name: row.name,
	publicKey: row.publicKey,
	secretHint: row.secretHint,
	hostnames: row.hostnames,
	mode: (BOT_CHECK_MODES as readonly string[]).includes(row.mode) ? (row.mode as BotCheckMode) : "enforce",
	allowSandboxed: row.allowSandboxed,
	highVolume: row.highVolume,
	createdAt: row.createdAt.toISOString(),
	secretRotatedAt: row.secretRotatedAt?.toISOString() ?? null,
	checks,
});

/** A whole site from a request body, or what is wrong with it. `mode` defaults to enforce, `allowSandboxed` and `highVolume` to false. */
export function parseSiteInput(body: unknown): SiteInput | { error: SiteInputError } {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "shape" };
	const b = body as Record<string, unknown>;
	const name = typeof b.name === "string" ? b.name.trim() : "";
	if (!name || name.length > BOT_CHECK_LIMITS.name || CONTROL.test(name)) return { error: "name" };
	if (!Array.isArray(b.hostnames) || !b.hostnames.length || b.hostnames.length > BOT_CHECK_LIMITS.hostnames) return { error: "hostnames" };
	const hostnames = b.hostnames.map(normaliseEntry);
	if (hostnames.some((host) => !host)) return { error: "hostnames" };
	const mode = b.mode === undefined ? "enforce" : b.mode;
	if (!(BOT_CHECK_MODES as readonly unknown[]).includes(mode)) return { error: "mode" };
	if (b.allowSandboxed !== undefined && typeof b.allowSandboxed !== "boolean") return { error: "shape" };
	if (b.highVolume !== undefined && typeof b.highVolume !== "boolean") return { error: "shape" };
	return { name, hostnames: Array.from(new Set(hostnames as string[])).sort(), mode: mode as BotCheckMode, allowSandboxed: b.allowSandboxed === true, highVolume: b.highVolume === true };
}

export async function listSites(scope: BotCheckScope, now = new Date()): Promise<BotCheckSiteRow[]> {
	const rows = await prisma.botCheckSite.findMany({ where: { databaseConfigId: scope.databaseConfigId }, select: SELECT, orderBy: { createdAt: "asc" } });
	if (!rows.length) return [];
	const counts = await prisma.botCheckEvent.groupBy({
		by: ["siteId"],
		where: { databaseConfigId: scope.databaseConfigId, createdAt: { gte: new Date(now.getTime() - DAY_HOURS_MS) } },
		_count: { _all: true },
	});
	const bySite = new Map(counts.map((c) => [c.siteId, c._count._all]));
	return rows.map((row) => toSite(row, bySite.get(row.id) ?? 0));
}

export async function createSite(scope: BotCheckScope, input: SiteInput): Promise<{ site: BotCheckSiteRow; secret: string }> {
	const secret = newSecret();
	const row = await prisma.botCheckSite.create({
		data: { ...input, databaseConfigId: scope.databaseConfigId, publicKey: newPublicKey(), secretHash: hashSecret(secret), secretHint: secretHint(secret), createdByUserId: scope.userId },
		select: SELECT,
	});
	return { site: toSite(row), secret };
}

const ownSite = (scope: BotCheckScope, id: string) => prisma.botCheckSite.findFirst({ where: { id, databaseConfigId: scope.databaseConfigId }, select: { id: true } });

export async function updateSite(scope: BotCheckScope, id: string, input: SiteInput): Promise<BotCheckSiteRow | null> {
	if (!(await ownSite(scope, id))) return null;
	return toSite(await prisma.botCheckSite.update({ where: { id }, data: input, select: SELECT }));
}

/** A new secret; the old one stops working at once. The public key stays, so pages need no change. */
export async function rotateSecret(scope: BotCheckScope, id: string, now = new Date()): Promise<{ site: BotCheckSiteRow; secret: string } | null> {
	if (!(await ownSite(scope, id))) return null;
	const secret = newSecret();
	const row = await prisma.botCheckSite.update({ where: { id }, data: { secretHash: hashSecret(secret), secretHint: secretHint(secret), secretRotatedAt: now }, select: SELECT });
	return { site: toSite(row), secret };
}

export async function deleteSite(scope: BotCheckScope, id: string): Promise<boolean> {
	if (!(await ownSite(scope, id))) return false;
	await prisma.botCheckSite.delete({ where: { id } });
	return true;
}

export type EventFilter = { verdict?: BotCheckVerdict; failed?: boolean; scope?: string };

/** Reads the event filter from a query string; null when it is malformed. */
export function parseEventFilter(params: URLSearchParams): EventFilter | null {
	const filter: EventFilter = {};
	const verdict = params.get("verdict");
	if (verdict) {
		if (!(BOT_CHECK_VERDICTS as readonly string[]).includes(verdict)) return null;
		filter.verdict = verdict as BotCheckVerdict;
	}
	const outcome = params.get("outcome");
	if (outcome) {
		if (outcome !== "failed") return null;
		filter.failed = true;
	}
	const scope = params.get("scope");
	if (scope) {
		if (!isScope(scope)) return null;
		filter.scope = scope;
	}
	return filter;
}

/** The newest checks of one site, or of one scope of it, and the last 24 hours in numbers; null when the site is not the caller's. */
export async function siteEvents(scope: BotCheckScope, id: string, filter: EventFilter, now = new Date()): Promise<{ events: BotCheckEventRow[]; summary: BotCheckSummary } | null> {
	if (!(await ownSite(scope, id))) return null;
	const base = { siteId: id, databaseConfigId: scope.databaseConfigId, ...(filter.scope ? { scope: filter.scope } : {}) };
	const since = { gte: new Date(now.getTime() - DAY_HOURS_MS) };
	const [rows, checks, failed, likelyBots, agents] = await Promise.all([
		prisma.botCheckEvent.findMany({
			where: { ...base, ...(filter.verdict ? { verdict: filter.verdict } : {}), ...(filter.failed ? { success: false } : {}) },
			orderBy: { createdAt: "desc" },
			take: BOT_CHECK_LIMITS.pageSize,
			select: { id: true, createdAt: true, success: true, verdict: true, errorCodes: true, signals: true, hostname: true, agent: true, scope: true },
		}),
		prisma.botCheckEvent.count({ where: { ...base, createdAt: since } }),
		prisma.botCheckEvent.count({ where: { ...base, createdAt: since, success: false } }),
		prisma.botCheckEvent.count({ where: { ...base, createdAt: since, verdict: "likely_bot" } }),
		prisma.botCheckEvent.count({ where: { ...base, createdAt: since, verdict: "verified_agent" } }),
	]);
	return {
		events: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString(), verdict: row.verdict as BotCheckVerdict })),
		summary: { checks, failed, likelyBots, agents },
	};
}

/** Deletes checks past the retention, in every environment. Run by the daily job. */
export async function pruneBotCheckEvents(now = new Date()): Promise<number> {
	const before = new Date(now.getTime() - BOT_CHECK_LIMITS.retentionDays * DAY_MS);
	const { count } = await prisma.botCheckEvent.deleteMany({ where: { createdAt: { lt: before } } });
	// SHIELD: the challenge counts go with the checks they are compared to.
	await prisma.botCheckChallengeCount.deleteMany({ where: { hour: { lt: before } } });
	return count;
}
