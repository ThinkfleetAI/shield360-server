import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { connectorFor, liveConnectorDeps, type ConnectorDeps } from "./connectors";
import type { DesiredEntry, ExternalFirewallConnector, RemoteRule } from "./connectors/types";
import { ProviderError } from "./http";
import { CAPABILITIES, isProvider, unsupportedBy, UNVERIFIED_PROVIDERS, type Actor, type ActorKind, type ExternalFirewallProvider, type FirewallAction, type IssueCode, type RemoteRuleView, type Unsupported } from "./model";
import { entryKey, planEntries } from "./planner";
import { configOf, getFirewall, providerOf, recordCheck, secretOf, type FirewallRow } from "./store";

// SHIELD: external firewalls — what the routes, the sweep and the "block
// everywhere" fan-out call: test a firewall, read its rules, plan and apply
// Shield360's entries, put a block on every firewall that serves the chosen
// environments, release it again, and expire blocks past their TTL.
//
// Only one sync runs per firewall at a time (a row lock with a lease), so
// two replicas, or a block and the sweep, never apply against each other.
// Every outcome is recorded on the entry: applied, pending, failed (with the
// issue and when it is retried) or not supported. Nothing fails silently.

const LEASE_MS = 2 * 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;
const ACTIVE = ["pending", "applied", "failed", "removing"];

type EntryRow = {
	id: string;
	firewallId: string;
	key: string;
	actorKind: string;
	actorValue: string;
	action: string;
	paths: string[];
	sources: string[];
	expiresAt: Date | null;
	status: string;
	remoteRef: string | null;
	lastError: string | null;
	attempts: number;
};

export const backoffMs = (attempts: number) => Math.min(60_000 * 2 ** Math.max(attempts - 1, 0), MAX_BACKOFF_MS);

function asProviderError(error: unknown): ProviderError {
	if (error instanceof ProviderError) return error;
	consoleLog("external firewall: unexpected error", (error as Error)?.name ?? "error");
	return new ProviderError("unavailable", true, "unexpected");
}

export function connectorOf(row: FirewallRow, deps: ConnectorDeps = liveConnectorDeps): ExternalFirewallConnector {
	return connectorFor({ id: row.id, provider: providerOf(row), config: configOf(row), externalId: row.externalId, secret: secretOf(row) }, deps);
}

/** Holds the firewall for one sync; false when another holds it. */
async function claim(id: string, now: Date): Promise<boolean> {
	const { count } = await prisma.externalFirewall.updateMany({
		where: { id, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
		data: { lockedUntil: new Date(now.getTime() + LEASE_MS) },
	});
	return count > 0;
}
const release = (id: string) => prisma.externalFirewall.updateMany({ where: { id }, data: { lockedUntil: null } });

export type CheckResult = { ok: true } | { ok: false; code: IssueCode; detail: string | null };

export async function testFirewall(row: FirewallRow, deps: ConnectorDeps = liveConnectorDeps, now = new Date()): Promise<CheckResult> {
	let outcome: CheckResult;
	try {
		await connectorOf(row, deps).test();
		outcome = { ok: true };
	} catch (error) {
		const e = asProviderError(error);
		outcome = { ok: false, code: e.code, detail: e.detail };
	}
	await recordCheck(row.id, outcome, now);
	return outcome;
}

export async function readRemoteRules(row: FirewallRow, deps: ConnectorDeps = liveConnectorDeps): Promise<{ ok: true; rules: RemoteRuleView[] } | { ok: false; code: IssueCode; detail: string | null }> {
	try {
		const rules = await connectorOf(row, deps).readRules();
		return { ok: true, rules: rules.map(({ meta: _meta, ...view }) => view) };
	} catch (error) {
		const e = asProviderError(error);
		await recordCheck(row.id, { ok: false, code: e.code, detail: e.detail });
		return { ok: false, code: e.code, detail: e.detail };
	}
}

const actorOf = (e: EntryRow): Actor => ({ kind: e.actorKind as ActorKind, value: e.actorValue });

export function labelFor(actor: Actor, action: FirewallAction, paths: readonly string[]): string {
	return `${action} ${actor.kind === "asn" ? `AS${actor.value}` : actor.value}${paths.length ? ` on ${paths.join(" ")}` : ""}`;
}

const wanted = (e: EntryRow, now: Date) => e.sources.length > 0 && (!e.expiresAt || e.expiresAt > now) && e.status !== "unsupported";

export type SyncReport = {
	ok: boolean;
	locked?: boolean;
	code?: IssueCode;
	detail?: string | null;
	add: { key: string; label: string }[];
	remove: { ref: string; name: string }[];
	failed: { key: string | null; code: IssueCode; detail: string | null }[];
	applied: boolean;
};

/**
 * Reads the firewall, plans Shield360's entries against it and, with
 * `apply`, writes the plan and records each entry's outcome.
 */
export async function syncFirewall(row: FirewallRow, opts: { apply: boolean; now?: Date; deps?: ConnectorDeps } = { apply: true }): Promise<SyncReport> {
	const now = opts.now ?? new Date();
	const deps = opts.deps ?? liveConnectorDeps;
	const empty: SyncReport = { ok: true, add: [], remove: [], failed: [], applied: false };
	if (!row.enabled) return { ...empty, ok: false, code: "disabled", detail: null };
	if (opts.apply && !(await claim(row.id, now))) return { ...empty, ok: false, locked: true };
	try {
		const provider = providerOf(row);
		const entries = (await prisma.externalFirewallEntry.findMany({ where: { firewallId: row.id, status: { in: ACTIVE } }, take: 5000 })) as EntryRow[];
		let connector: ExternalFirewallConnector;
		let remote: RemoteRule[];
		try {
			connector = connectorOf(row, deps);
			remote = await connector.readRules();
		} catch (error) {
			const e = asProviderError(error);
			await recordCheck(row.id, { ok: false, code: e.code, detail: e.detail }, now);
			if (opts.apply) await markWaiting(entries.filter((x) => x.status !== "applied"), e, now);
			return { ...empty, ok: false, code: e.code, detail: e.detail };
		}
		const desired: DesiredEntry[] = entries
			.filter((e) => wanted(e, now) && !unsupportedBy(provider, { actor: actorOf(e), action: e.action as FirewallAction, paths: e.paths }))
			.map((e) => ({ key: e.key, actor: actorOf(e), action: e.action as FirewallAction, paths: e.paths, label: labelFor(actorOf(e), e.action as FirewallAction, e.paths) }));
		const plan = planEntries(desired, remote);
		const report: SyncReport = { ...empty, add: plan.add.map((d) => ({ key: d.key, label: d.label })), remove: plan.remove.map((r) => ({ ref: r.ref, name: r.name })) };
		if (!opts.apply) return report;

		const result = await connector.apply(plan);
		report.applied = true;
		report.failed = result.failed.map((f) => ({ key: f.key, code: f.error.code, detail: f.error.detail }));
		const failedByKey = new Map(result.failed.filter((f) => f.key).map((f) => [f.key as string, f.error]));
		const onRemote = new Set(remote.filter((r) => r.owned && r.key).map((r) => r.key as string));
		for (const e of entries) {
			const failure = failedByKey.get(e.key);
			if (wanted(e, now)) {
				if (unsupportedBy(provider, { actor: actorOf(e), action: e.action as FirewallAction, paths: e.paths })) {
					await prisma.externalFirewallEntry.updateMany({ where: { id: e.id }, data: { status: "unsupported" } });
				} else if (failure) {
					await recordFailure(e, failure, "failed", now);
				} else if (e.key in result.added || onRemote.has(e.key)) {
					await prisma.externalFirewallEntry.updateMany({
						where: { id: e.id },
						data: { status: "applied", remoteRef: result.added[e.key] || e.remoteRef, lastError: null, lastErrorDetail: null, nextAttemptAt: null, attempts: 0 },
					});
				}
			} else if (failure) {
				await recordFailure(e, failure, "removing", now);
			} else {
				await prisma.externalFirewallEntry.updateMany({ where: { id: e.id }, data: { status: "removed", lastError: null, lastErrorDetail: null, nextAttemptAt: null } });
			}
		}
		const firstFailure = result.failed[0]?.error;
		await recordCheck(row.id, firstFailure ? { ok: false, code: firstFailure.code, detail: firstFailure.detail } : { ok: true }, now, !firstFailure);
		report.ok = !firstFailure;
		return report;
	} finally {
		if (opts.apply) await release(row.id);
	}
}

async function recordFailure(e: EntryRow, error: ProviderError, status: "failed" | "removing", now: Date) {
	const attempts = e.attempts + 1;
	await prisma.externalFirewallEntry.updateMany({
		where: { id: e.id },
		data: { status, lastError: error.code, lastErrorDetail: error.detail, attempts, nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)) },
	});
}

/** The firewall could not be read: entries not yet on it wait for the next try, with the reason. */
async function markWaiting(entries: EntryRow[], error: ProviderError, now: Date) {
	for (const e of entries) await recordFailure(e, error, e.status === "removing" || !e.sources.length ? "removing" : "failed", now);
}

// ------------------------------------------------------------------ fan-out

export type FirewallTargetStatus = "applied" | "pending" | "failed" | "not_supported";

export type FirewallTargetResult = {
	firewallId: string;
	firewallName: string;
	provider: ExternalFirewallProvider;
	databaseConfigIds: string[];
	status: FirewallTargetStatus;
	/** An issue code when failed or pending, the unsupported part when not supported. */
	reason: IssueCode | Unsupported | "locked" | null;
	detail: string | null;
	retryable: boolean;
	unverified: boolean;
	entryId: string | null;
};

export type EnforceInput = {
	organisationId: string;
	databaseConfigIds: string[];
	actor: Actor;
	action: FirewallAction;
	paths: string[];
	expiresAt: Date | null;
	/** Who asks for it: "block:<id>" for the fan-out. Removed again with releaseFromExternalFirewalls. */
	source: string;
	userId: string | null;
};

/** The enabled firewalls attached to any of the environments, with the environments each serves. */
async function firewallsFor(organisationId: string, databaseConfigIds: string[]): Promise<{ row: FirewallRow; envs: string[] }[]> {
	if (!databaseConfigIds.length) return [];
	const links = await prisma.externalFirewallEnvironment.findMany({ where: { databaseConfigId: { in: databaseConfigIds } }, select: { firewallId: true, databaseConfigId: true } });
	const byFirewall = new Map<string, string[]>();
	for (const l of links) byFirewall.set(l.firewallId, [...(byFirewall.get(l.firewallId) ?? []), l.databaseConfigId]);
	if (!byFirewall.size) return [];
	const rows = (await prisma.externalFirewall.findMany({ where: { id: { in: Array.from(byFirewall.keys()) }, organisationId, enabled: true } })) as FirewallRow[];
	return rows.map((row) => ({ row, envs: byFirewall.get(row.id) ?? [] }));
}

function resultOf(row: FirewallRow, envs: string[], entry: EntryRow | null, report: SyncReport | null): FirewallTargetResult {
	const provider = providerOf(row);
	const base = { firewallId: row.id, firewallName: row.name, provider, databaseConfigIds: envs, unverified: UNVERIFIED_PROVIDERS.includes(provider), entryId: entry?.id ?? null };
	if (!entry) return { ...base, status: "failed", reason: "unavailable", detail: null, retryable: true };
	if (entry.status === "applied" || entry.status === "removed") return { ...base, status: "applied", reason: null, detail: null, retryable: false };
	if (entry.status === "failed" || entry.status === "removing")
		return { ...base, status: "failed", reason: (entry.lastError as IssueCode) || "unavailable", detail: (entry as EntryRow & { lastErrorDetail?: string | null }).lastErrorDetail ?? null, retryable: true };
	if (report?.locked) return { ...base, status: "pending", reason: "locked", detail: null, retryable: false };
	return { ...base, status: "pending", reason: report?.code ?? null, detail: report?.detail ?? null, retryable: true };
}

/**
 * Puts one block on every enabled external firewall serving any of the
 * environments, and reports each firewall's outcome. A firewall that cannot
 * enforce it (a security group, a path on an NSG, a challenge on Cloud Armor)
 * is reported "not supported" and nothing is written there.
 */
export async function enforceOnExternalFirewalls(input: EnforceInput, opts: { deps?: ConnectorDeps; now?: Date } = {}): Promise<FirewallTargetResult[]> {
	const now = opts.now ?? new Date();
	const targets = await firewallsFor(input.organisationId, input.databaseConfigIds);
	const key = entryKey(input.actor, input.action, input.paths);
	const out: FirewallTargetResult[] = [];
	for (const { row, envs } of targets) {
		const provider = providerOf(row);
		const unsupported = isProvider(row.provider) ? unsupportedBy(provider, input) : "actor";
		if (unsupported) {
			out.push({ firewallId: row.id, firewallName: row.name, provider, databaseConfigIds: envs, status: "not_supported", reason: unsupported, detail: null, retryable: false, unverified: UNVERIFIED_PROVIDERS.includes(provider), entryId: null });
			continue;
		}
		const existing = (await prisma.externalFirewallEntry.findFirst({ where: { firewallId: row.id, key } })) as EntryRow | null;
		const live = existing && ACTIVE.includes(existing.status);
		const expiresAt = live ? (existing!.expiresAt === null || input.expiresAt === null ? null : new Date(Math.max(existing!.expiresAt.getTime(), input.expiresAt.getTime()))) : input.expiresAt;
		const sources = Array.from(new Set([...(live ? existing!.sources : []), input.source]));
		if (existing) {
			await prisma.externalFirewallEntry.updateMany({
				where: { id: existing.id },
				data: { sources, expiresAt, status: live && existing.status !== "removing" ? existing.status : "pending", nextAttemptAt: null, ...(live ? {} : { attempts: 0, remoteRef: null }) },
			});
		} else {
			await prisma.externalFirewallEntry.create({
				data: { firewallId: row.id, key, actorKind: input.actor.kind, actorValue: input.actor.value, action: input.action, paths: input.paths, sources, expiresAt, status: "pending", createdByUserId: input.userId },
			});
		}
		const report = await syncFirewall(row, { apply: true, now, deps: opts.deps });
		const entry = (await prisma.externalFirewallEntry.findFirst({ where: { firewallId: row.id, key } })) as EntryRow | null;
		out.push(resultOf(row, envs, entry, report));
	}
	return out;
}

/** Takes a source's blocks off every firewall (undo); an entry another source still asks for stays. */
export async function releaseFromExternalFirewalls(organisationId: string, source: string, opts: { deps?: ConnectorDeps; now?: Date } = {}): Promise<FirewallTargetResult[]> {
	const now = opts.now ?? new Date();
	const entries = (await prisma.externalFirewallEntry.findMany({ where: { sources: { has: source }, status: { in: ACTIVE } }, take: 2000 })) as EntryRow[];
	if (!entries.length) return [];
	const rows = (await prisma.externalFirewall.findMany({ where: { id: { in: Array.from(new Set(entries.map((e) => e.firewallId))) }, organisationId } })) as FirewallRow[];
	const owned = new Set(rows.map((r) => r.id));
	for (const e of entries) {
		if (!owned.has(e.firewallId)) continue;
		const sources = e.sources.filter((s) => s !== source);
		await prisma.externalFirewallEntry.updateMany({ where: { id: e.id }, data: { sources, ...(sources.length ? {} : { status: "removing", nextAttemptAt: null }) } });
	}
	const out: FirewallTargetResult[] = [];
	for (const row of rows) {
		const report = row.enabled ? await syncFirewall(row, { apply: true, now, deps: opts.deps }) : null;
		const mine = entries.find((e) => e.firewallId === row.id);
		const entry = mine ? ((await prisma.externalFirewallEntry.findFirst({ where: { id: mine.id } })) as EntryRow | null) : null;
		out.push(resultOf(row, [], entry, report ?? { ok: false, code: "disabled", add: [], remove: [], failed: [], applied: false }));
	}
	return out;
}

/** Tries a firewall's entries again now (the "Retry" button). */
export async function retryFirewall(organisationId: string, firewallId: string, opts: { deps?: ConnectorDeps; now?: Date } = {}): Promise<SyncReport | null> {
	const row = await getFirewall(organisationId, firewallId);
	if (!row) return null;
	return syncFirewall(row, { apply: true, now: opts.now, deps: opts.deps });
}

/**
 * The sweep: firewalls with a block past its TTL, an entry due for a retry,
 * or one still pending. Runs every minute (cron.ts); each firewall under its
 * own lock.
 */
export async function sweepExternalFirewalls(now = new Date(), deps: ConnectorDeps = liveConnectorDeps): Promise<{ firewalls: number; failed: number }> {
	const due = await prisma.externalFirewallEntry.findMany({
		where: {
			OR: [
				{ status: { in: ["applied", "pending", "failed", "removing"] }, expiresAt: { lte: now } },
				{ status: { in: ["failed", "removing"] }, nextAttemptAt: { lte: now } },
				{ status: "pending", nextAttemptAt: null },
				{ status: "removing", nextAttemptAt: null },
			],
		},
		select: { firewallId: true },
		take: 2000,
	});
	const ids = Array.from(new Set(due.map((d) => d.firewallId)));
	if (!ids.length) return { firewalls: 0, failed: 0 };
	const rows = (await prisma.externalFirewall.findMany({ where: { id: { in: ids }, enabled: true } })) as FirewallRow[];
	let failed = 0;
	for (const row of rows) {
		try {
			const report = await syncFirewall(row, { apply: true, now, deps });
			if (!report.ok && !report.locked) failed++;
		} catch (error) {
			failed++;
			consoleLog("external firewall sweep failed", row.id, (error as Error)?.name ?? "error");
		}
	}
	return { firewalls: rows.length, failed };
}

export { CAPABILITIES };
