import prisma from "@/lib/prisma";
import { noteProtectedApps } from "@/lib/billing/protected-apps";
import { blockRefusal } from "@/lib/platform/edge/block-address";
import { allowListed, protectionOf } from "@/lib/platform/response-rules/decide";
// SHIELD: fast delivery — a trap block is checked for again at once on this server.
import { invalidateDelivery } from "@/lib/platform/response-rules/delivery-cache";
import { canonical } from "@/lib/platform/response-rules/shared";
import { guardFor, type Environment } from "@/lib/platform/response-rules/store";
import { DEFEND_DEFAULTS, type DefendEventView, type DefendSettingsView, type ReportedEvent } from "./settings";

// SHIELD: Defend — storage. Every read and write names the environment the
// route resolved from the API key or the session: nothing in a request names
// another one.

/** A policy fetch is recorded at most this often per app and server. */
const PRESENCE_EVERY_MS = 5 * 60_000;
/** Apps that fetched the policy within this long count as running Defend. */
export const INSTALLED_WINDOW_MS = 24 * 3600_000;
export const EVENT_RETENTION_MS = 14 * 24 * 3600_000;
/** The id and name response actions made from trap hits carry (they are listed with the automatic responses). */
export const TRAP_RULE_ID = "defend-trap";
export const TRAP_RULE_NAME = "Defend: trap hit";

const seen = new Map<string, number>();

export async function getDefendSettings(databaseConfigId: string): Promise<DefendSettingsView> {
	const row = await prisma.defendSettings.findUnique({ where: { databaseConfigId } });
	if (!row) return { ...DEFEND_DEFAULTS, updatedAt: null };
	return {
		// SHIELD: honeypot controls — the floor: a stored "monitor" or "challenge" reads as block.
		trapAction: "block",
		trapTtlMinutes: row.trapTtlMinutes,
		killSwitch: row.killSwitch,
		containAgents: row.containAgents,
		updatedAt: row.updatedAt.toISOString(),
	};
}

export async function saveDefendSettings(databaseConfigId: string, userId: string, change: Partial<Omit<DefendSettingsView, "updatedAt">>): Promise<DefendSettingsView> {
	await prisma.defendSettings.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, ...DEFEND_DEFAULTS, ...change, updatedByUserId: userId },
		update: { ...change, updatedByUserId: userId },
	});
	return getDefendSettings(databaseConfigId);
}

/** Records that an app fetched the policy (the "installed" signal). Never throws. */
export async function notePolicyFetch(databaseConfigId: string, app: string, now = new Date()): Promise<void> {
	const key = `${databaseConfigId}\u0000${app}`;
	const last = seen.get(key);
	if (last !== undefined && now.getTime() - last < PRESENCE_EVERY_MS) return;
	seen.set(key, now.getTime());
	if (seen.size > 20_000) seen.clear();
	try {
		await prisma.defendApp.upsert({ where: { databaseConfigId_app: { databaseConfigId, app } }, create: { databaseConfigId, app, lastPolicyAt: now }, update: { lastPolicyAt: now } });
		// SHIELD: security-first pricing — a Defend app is a protected app this month (one ledger with Edge and RASP).
		noteProtectedApps(databaseConfigId, [app], "defend");
	} catch {
		seen.delete(key);
	}
}

/** Tests only. */
export function resetPresence(): void {
	seen.clear();
}

/** The apps that fetched the policy within the window, by name. */
export async function installedApps(databaseConfigId: string, now = new Date()): Promise<{ app: string; sdk: string; sdkVersion: string; lastPolicyAt: string; lastReportAt: string | null }[]> {
	const rows = await prisma.defendApp.findMany({
		where: { databaseConfigId, lastPolicyAt: { gte: new Date(now.getTime() - INSTALLED_WINDOW_MS) } },
		orderBy: { app: "asc" },
		take: 200,
	});
	return rows.map((r) => ({ app: r.app, sdk: r.sdk, sdkVersion: r.sdkVersion, lastPolicyAt: r.lastPolicyAt.toISOString(), lastReportAt: r.lastReportAt?.toISOString() ?? null }));
}

/** Stores a report's events and the app's report time; now and then ages out old events. */
export async function writeEvents(databaseConfigId: string, report: { app: string; sdk: string; sdkVersion: string; events: ReportedEvent[] }, now = new Date()): Promise<number> {
	if (report.events.length) {
		await prisma.defendEvent.createMany({ data: report.events.map((e) => ({ databaseConfigId, app: report.app, ...e })) });
	}
	await prisma.defendApp.upsert({
		where: { databaseConfigId_app: { databaseConfigId, app: report.app } },
		create: { databaseConfigId, app: report.app, sdk: report.sdk, sdkVersion: report.sdkVersion, lastPolicyAt: now, lastReportAt: now },
		update: { sdk: report.sdk, sdkVersion: report.sdkVersion, lastReportAt: now },
	});
	if (Math.random() < 0.02) {
		await prisma.defendEvent.deleteMany({ where: { databaseConfigId, occurredAt: { lt: new Date(now.getTime() - EVENT_RETENTION_MS) } } }).catch(() => undefined);
	}
	return report.events.length;
}

export type TrapAction = { ip: string; outcome: "blocked" | "challenged" | "monitored" | "skipped" | "already" };

/**
 * Puts the clients of a report's trap hits on the environment's shared lists:
 * a response action, so Edge (decisions refresh, ~5 s) and every Defend SDK
 * (decisions feed, ~5 s) pick it up, and it is listed, undone and expired
 * like any automatic response. The response rules' guardrails apply: allow
 * list, private and reserved ranges, the addresses people use the console
 * from. One action per client while one is in force.
 */
export async function actOnTrapHits(env: Environment, events: ReportedEvent[], settings: DefendSettingsView, now = new Date()): Promise<TrapAction[]> {
	const ips = Array.from(new Set(events.filter((e) => e.kind === "trap_hit" && e.clientIp && !e.clientIp.includes("/")).map((e) => canonical(e.clientIp)))).slice(0, 20);
	if (!ips.length) return [];
	const guard = await guardFor(env, now);
	const out: TrapAction[] = [];
	// SHIELD: honeypot controls — the owner's rule: any trap hit blocks the client everywhere; a stored
	// "monitor" or "challenge" from before the rule never lowers it.
	const intended = "block";
	const enforce = true;
	let changed = false;
	for (const ip of ips) {
		const recent = await prisma.responseAction.findFirst({
			where: { databaseConfigId: env.databaseConfigId, ruleId: TRAP_RULE_ID, target: ip, OR: [{ expiresAt: { gt: now } }, { createdAt: { gt: new Date(now.getTime() - settings.trapTtlMinutes * 60_000) } }] },
			select: { id: true },
		});
		if (recent) {
			out.push({ ip, outcome: "already" });
			continue;
		}
		const refused = blockRefusal(ip) ?? (allowListed("client_ip", ip, guard.allow) ? "allow_listed" : protectionOf(ip, guard.protectedAddresses));
		const outcome: TrapAction["outcome"] = refused ? "skipped" : !enforce ? "monitored" : intended === "block" ? "blocked" : "challenged";
		const hits = events.filter((e) => e.kind === "trap_hit" && canonical(e.clientIp) === ip).reduce((n, e) => n + e.count, 0);
		await prisma.responseAction.create({
			data: {
				organisationId: env.organisationId,
				projectId: env.projectId,
				databaseConfigId: env.databaseConfigId,
				ruleId: TRAP_RULE_ID,
				ruleName: TRAP_RULE_NAME,
				targetKind: "client_ip",
				target: ip,
				trigger: "trap_hit",
				observed: hits,
				threshold: 1,
				windowSeconds: 0,
				summary: { trapHits: hits },
				intended,
				ttlMinutes: settings.trapTtlMinutes,
				mode: enforce ? "enforce" : "monitor",
				outcome,
				reason: refused ? String(refused) : null,
				decidedBy: "rule",
				expiresAt: outcome === "blocked" || outcome === "challenged" ? new Date(now.getTime() + settings.trapTtlMinutes * 60_000) : null,
			},
		});
		if (outcome === "blocked" || outcome === "challenged") changed = true;
		out.push({ ip, outcome });
	}
	if (changed) invalidateDelivery(env.databaseConfigId);
	return out;
}



/** The latest events, trap hits and denials first (the most important), then the rest; bounded. */
export async function recentEvents(databaseConfigId: string, maskIp: (ip: string) => string, now = new Date(), limit = 50): Promise<{ events: DefendEventView[]; counts: Record<string, number> }> {
	const since = new Date(now.getTime() - 24 * 3600_000);
	const rows = await prisma.defendEvent.findMany({ where: { databaseConfigId, occurredAt: { gte: since } }, orderBy: { occurredAt: "desc" }, take: 500 });
	const counts: Record<string, number> = { trap_hit: 0, deny: 0, challenge: 0, monitored: 0, failed_login: 0 };
	for (const r of rows) {
		if (r.kind === "trap_hit") counts.trap_hit += r.count;
		else if (r.kind === "failed_login") counts.failed_login += r.count;
		else if (r.monitored) counts.monitored += r.count;
		else if (r.decision === "deny") counts.deny += r.count;
		else if (r.decision === "challenge") counts.challenge += r.count;
	}
	const rank = (r: (typeof rows)[number]) => (r.kind === "trap_hit" ? 0 : r.decision === "deny" && !r.monitored ? 1 : r.decision === "challenge" && !r.monitored ? 2 : 3);
	const events = [...rows]
		.sort((a, b) => rank(a) - rank(b) || b.occurredAt.getTime() - a.occurredAt.getTime())
		.slice(0, limit)
		.map((r) => ({
			id: r.id,
			app: r.app,
			kind: r.kind,
			decision: r.decision,
			monitored: r.monitored,
			clientType: r.clientType,
			clientIp: r.clientIp ? maskIp(r.clientIp) : "",
			path: r.path,
			method: r.method,
			reasons: r.reasons,
			ruleIds: r.ruleIds,
			count: r.count,
			occurredAt: r.occurredAt.toISOString(),
		}));
	return { events, counts };
}
