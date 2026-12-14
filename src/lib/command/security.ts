import getMessage from "@/constants/messages";
import { num, type Window } from "@/lib/platform/collector/queries";
import type { TrafficSource } from "@/lib/platform/traffic/organisation";
import { RASP_COMMAND_LIMITS, raspCommandQueries } from "@/lib/security/rasp/report";
import { raspAlertSeverity } from "@/lib/security/rasp/alerts";
import { GUARD_COMMAND_LIMITS, guardCommandQueries } from "@/lib/platform/compliance/guard-events";
import { AI_SECURITY_COMMAND_LIMITS, AI_SECURITY_ENFORCED_ACTIONS, aiSecurityCommandQueries, aiSecuritySeverity } from "@/lib/platform/ai-security/events";
import { openFindingsForCommand, toFindingViewFor } from "@/lib/platform/analyst/findings";
import { COMMAND_LIMITS, eachProject, may, projectStatus, type CommandProject } from "@/lib/command/projects";
import { readConfig, ReadLimiter, type ReadContext } from "@/lib/command/clickhouse";
import { securityEventHref } from "@/lib/security/event-replay/shared";
// SHIELD: Command center — whether each app is protected.
import prisma from "@/lib/prisma";
import { mergeProtection, PROTECTION_LIMITS, protectionQueries, type ProtectionFallback, type ProtectionSetting } from "@/lib/command/protection";
import { attackModesOf, getRaspDefaults } from "@/lib/security/rasp/defaults";
import {
	COMMAND_WINDOWS,
	type CommandAiSecuritySummary,
	type CommandAnalystSummary,
	type CommandAppProtection,
	type CommandAppRef,
	type CommandAppSecurity,
	type CommandFeedItem,
	type CommandGuardSummary,
	type CommandRaspSummary,
	type CommandSecurity,
	type CommandSecuritySection,
	type CommandSeverity,
	type CommandWindow,
} from "@/lib/command/shared";

// SHIELD: Command — the organization-wide security summary: runtime
// protection (RASP) attacks, AI app security findings, guard (data
// protection) decisions and open AI analyst findings, across every project
// the caller may read, with a merged feed of the latest items.
//
// Each part is read per environment (database config), straight from the
// listed config with its own tenant predicate (lib/command/clickhouse.ts), and only where the caller's role in the project allows
// the page it summarises. The queries come from the modules that own the
// tables and read labels and counts only: never a snippet, input key, detail,
// tool, prompt, person, computer, subject or override reason. Analyst titles
// are shown as a viewer who may not see people sees them.

export const SECURITY_LIMITS = {
	feed: 50,
	topApps: 10,
	topRoutes: 10,
	/** Per-app counts returned, so the tiles can follow the app filter. */
	byApp: 1000,
} as const;

/** Each part and the permission of the page it summarises. */
export const SECURITY_SECTION_ACCESS: Record<CommandSecuritySection, string> = {
	rasp: "compliance.dataprotection.view",
	guard: "compliance.dataprotection.view",
	ai_security: "ai_security.read",
	analyst: "analyst.read",
};

const SECTIONS = Object.keys(SECURITY_SECTION_ACCESS) as CommandSecuritySection[];

export function visibleSecuritySections(project: CommandProject): Set<CommandSecuritySection> {
	return new Set(SECTIONS.filter((s) => may(project, SECURITY_SECTION_ACCESS[s])));
}

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/** A ClickHouse time we stored ("2026-10-29 12:00:00.123", UTC) as ISO 8601; "" when it is not one. */
export function isoOf(value: unknown): string {
	const text = str(value);
	if (!text) return "";
	const date = new Date(`${text.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}Z`);
	return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

type SourceRead = {
	source: TrafficSource;
	rasp: { byAppAttack: Row[]; topRoutes: Row[]; recent: Row[] } | null;
	guard: { byAppOutcome: Row[]; recent: Row[] } | null;
	aiSecurity: { byAppCheck: Row[]; recent: Row[] } | null;
	analyst: Awaited<ReturnType<typeof openFindingsForCommand>> | null;
	/**
	 * SHIELD: Command center — protection reads, with runtime protection's
	 * permission. `failed`: they did not come back, so the project's protection
	 * is unknown; the rest of its security numbers still count.
	 */
	protection: { runtime: Row[]; guard: Row[]; settings: ProtectionSetting[]; fallback?: ProtectionFallback } | { failed: true } | null;
};

/** SHIELD: Command center — protection never fails the project's security read; a cancelled request still does. */
async function readProtection(source: TrafficSource, window: Window, context: ReadContext, run: (query: string) => Promise<Row[]>): Promise<SourceRead["protection"]> {
	const q = protectionQueries(source.id, window.end);
	try {
		// The settings read starts inside a promise, so a synchronous throw cannot leave the other two unhandled.
		const [runtime, guard, stored] = await Promise.all([run(q.runtime), run(q.guard), Promise.resolve().then(() => readSettings(source.id))]);
		return { runtime, guard, settings: stored.settings, fallback: stored.fallback };
	} catch (err) {
		if (context.signal.aborted) throw err;
		return { failed: true };
	}
}

/**
 * SHIELD: Command center — an environment's stored runtime protection settings, the
 * fields the status needs, as each app runs them (RASP environment defaults applied),
 * and the modes an app with nothing saved runs.
 */
export async function readSettings(databaseConfigId: string): Promise<{ settings: ProtectionSetting[]; fallback: ProtectionFallback }> {
	const [rows, stored] = await Promise.all([
		prisma.raspSetting.findMany({
			where: { databaseConfigId },
			select: { app: true, enabled: true, killSwitch: true, mode: true, attacks: true, followDefaults: true },
			orderBy: { app: "asc" },
			take: PROTECTION_LIMITS.apps,
		}),
		getRaspDefaults(databaseConfigId),
	]);
	const { defaults } = stored;
	const settings = rows.map(({ followDefaults, ...row }) => (followDefaults ? { ...row, mode: defaults.mode, attacks: { ...defaults.attacks, ...attackModesOf(row.attacks) } } : row));
	return { settings, fallback: { mode: defaults.mode, attacks: defaults.attacks } };
}

async function readSource(source: TrafficSource, can: Set<CommandSecuritySection>, window: Window, context: ReadContext): Promise<SourceRead> {
	// Straight from the listed config on its reader login, with its tenant
	// predicate, in turn with every other read of the request (clickhouse.ts).
	const run = (query: string) => readConfig(source, query, context, { tenant: true });
	const rasp = can.has("rasp") ? raspCommandQueries(source.id, window) : null;
	const guard = can.has("guard") ? guardCommandQueries(source.id, window) : null;
	const ai = can.has("ai_security") ? aiSecurityCommandQueries(source.id, window) : null;
	const [raspRows, guardRows, aiRows, analyst, protectionRows] = await Promise.all([
		rasp ? Promise.all([run(rasp.byAppAttack), run(rasp.topRoutes), run(rasp.recent)]) : null,
		guard ? Promise.all([run(guard.byAppOutcome), run(guard.recent)]) : null,
		ai ? Promise.all([run(ai.byAppCheck), run(ai.recent)]) : null,
		can.has("analyst") ? context.limiter.run(() => openFindingsForCommand(source.id, window.start, SECURITY_LIMITS.feed), context.signal) : null,
		can.has("rasp") ? readProtection(source, window, context, run) : null,
	]);
	return {
		source,
		rasp: raspRows ? { byAppAttack: raspRows[0], topRoutes: raspRows[1], recent: raspRows[2] } : null,
		guard: guardRows ? { byAppOutcome: guardRows[0], recent: guardRows[1] } : null,
		aiSecurity: aiRows ? { byAppCheck: aiRows[0], recent: aiRows[1] } : null,
		analyst,
		protection: protectionRows,
	};
}

/** Every environment of one project the caller may read; one failing fails the project, so its numbers are never half there. */
async function readProject(project: CommandProject, window: Window, context: ReadContext): Promise<SourceRead[]> {
	const can = visibleSecuritySections(project);
	if (!can.size) return [];
	return Promise.all(project.sources.map((source) => readSource(source, can, window, context)));
}

// ------------------------------------------------------------------ merging

/** AI security check names as reported, to the labels the app's Security tab uses. */
const CHECK_LABEL_KEYS: Record<string, string> = {
	indirect_injection: "indirectInjection",
	jailbreak: "jailbreak",
	output: "output",
	tool_permission: "toolPermissions",
	limits: "limits",
	mcp: "mcp",
	rag: "rag",
};

const ENFORCED = new Set<string>(AI_SECURITY_ENFORCED_ACTIONS);

type Tally<T> = Map<string, T>;
function tally<T>(map: Tally<T>, key: string, init: () => T): T {
	let value = map.get(key);
	if (!value) map.set(key, (value = init()));
	return value;
}

const appKey = (ref: CommandAppRef) => JSON.stringify([ref.projectId, ref.app]);

function top<T extends { events: number } & CommandAppRef>(values: Iterable<T>, n: number): T[] {
	return Array.from(values)
		.sort((a, b) => b.events - a.events || a.projectName.localeCompare(b.projectName) || a.app.localeCompare(b.app))
		.slice(0, n);
}

function feedItem(project: CommandProject, source: TrafficSource, item: Omit<CommandFeedItem, "projectId" | "projectName" | "databaseConfigId" | "environment">): CommandFeedItem {
	return { ...item, projectId: project.projectId, projectName: project.projectName, databaseConfigId: source.id, environment: source.environment };
}

const severityOf = (value: string): CommandSeverity => (value === "critical" || value === "info" ? value : "warning");

export function mergeSecurity(
	outcomes: { project: CommandProject; reads: SourceRead[] | null }[],
	window: CommandWindow,
	now: Date
): Omit<CommandSecurity, "projects"> {
	// SHIELD: Command center — each project's apps' protection, where its reads came back.
	const protection: CommandAppProtection[] = [];
	const protectionProjects: string[] = [];
	for (const { project, reads } of outcomes) {
		if (!reads || !visibleSecuritySections(project).has("rasp")) continue;
		const parts = reads.map((read) => read.protection);
		if (parts.some((part) => !part || "failed" in part)) continue;
		protectionProjects.push(project.projectId);
		protection.push(...mergeProtection(project, parts.filter((part): part is Exclude<typeof part, null | { failed: true }> => Boolean(part) && !("failed" in part!))));
	}
	const m = getMessage();
	const visible = (section: CommandSecuritySection) => outcomes.some((o) => visibleSecuritySections(o.project).has(section));

	const rasp: CommandRaspSummary | null = visible("rasp") ? { events: 0, blocked: 0, monitored: 0, byAttack: [], topApps: [], topRoutes: [] } : null;
	const ai: CommandAiSecuritySummary | null = visible("ai_security") ? { events: 0, enforced: 0, byCheck: [], topApps: [] } : null;
	const guard: CommandGuardSummary | null = visible("guard")
		? { events: 0, byOutcome: { blocked: 0, redacted: 0, warned: 0, warnedSent: 0, allowed: 0 }, topApps: [] }
		: null;
	const analyst: CommandAnalystSummary | null = visible("analyst") ? { open: 0, bySeverity: { critical: 0, warning: 0, info: 0 } } : null;

	const attacks: Tally<CommandRaspSummary["byAttack"][number]> = new Map();
	const raspApps: Tally<CommandRaspSummary["topApps"][number]> = new Map();
	const routes: CommandRaspSummary["topRoutes"] = [];
	const checks: Tally<CommandAiSecuritySummary["byCheck"][number]> = new Map();
	const aiApps: Tally<CommandAiSecuritySummary["topApps"][number]> = new Map();
	const guardApps: Tally<CommandGuardSummary["topApps"][number]> = new Map();
	const feed: CommandFeedItem[] = [];
	// Every app's counts, each part present only where its project shows that part.
	const byApp: Tally<CommandAppSecurity & { total: number }> = new Map();
	// A part whose grouped rows hit their limit in some environment: its per-app counts may miss apps or rows.
	const incomplete = new Set<CommandSecuritySection>();

	for (const { project, reads } of outcomes) {
		const ref = (app: string): CommandAppRef => ({ projectId: project.projectId, projectName: project.projectName, app });
		const can = visibleSecuritySections(project);
		const appCounts = (app: CommandAppRef) =>
			tally(byApp, appKey(app), () => ({
				...app,
				total: 0,
				rasp: can.has("rasp") ? { events: 0, blocked: 0, monitored: 0 } : null,
				guard: can.has("guard") ? { events: 0, blocked: 0, redacted: 0, warned: 0 } : null,
				aiSecurity: can.has("ai_security") ? { events: 0, enforced: 0 } : null,
			}));
		for (const read of reads || []) {
			const { source } = read;
			if (rasp && read.rasp) {
				if (read.rasp.byAppAttack.length >= RASP_COMMAND_LIMITS.attacks) incomplete.add("rasp");
				for (const r of read.rasp.byAppAttack) {
					const attack = str(r.attack);
					const [events, blocked, monitored] = [num(r.events), num(r.blocked), num(r.monitored)];
					rasp.events += events;
					rasp.blocked += blocked;
					rasp.monitored += monitored;
					const a = tally(attacks, attack, () => ({ attack, label: m.RASP_ATTACK_LABELS[attack] || attack, events: 0, blocked: 0, monitored: 0 }));
					a.events += events;
					a.blocked += blocked;
					a.monitored += monitored;
					const app = ref(str(r.app));
					const t = tally(raspApps, appKey(app), () => ({ ...app, events: 0, blocked: 0, monitored: 0 }));
					t.events += events;
					t.blocked += blocked;
					t.monitored += monitored;
					const c = appCounts(app);
					c.total += events;
					if (c.rasp) {
						c.rasp.events += events;
						c.rasp.blocked += blocked;
						c.rasp.monitored += monitored;
					}
				}
				for (const r of read.rasp.topRoutes) {
					routes.push({ ...ref(str(r.app)), route: str(r.route), method: str(r.method), events: num(r.events), blocked: num(r.blocked) });
				}
				for (const r of read.rasp.recent) {
					const attack = str(r.attack);
					const blocked = str(r.decision) === "blocked";
					feed.push(
						feedItem(project, source, {
							id: `rasp/${source.id}/${str(r.event_id)}`,
							type: "rasp",
							app: str(r.app),
							at: isoOf(r.occurred),
							severity: raspAlertSeverity({ rule: str(r.rule), decision: str(r.decision) }),
							title: m.COMMAND_FEED_RASP_TITLE(m.RASP_ATTACK_LABELS[attack] || attack, blocked),
							// SHIELD: security event replay — the event's own page.
							link: securityEventHref("rasp", str(r.event_id), { app: str(r.app), at: isoOf(r.occurred) }),
						})
					);
				}
			}
			if (ai && read.aiSecurity) {
				if (read.aiSecurity.byAppCheck.length >= AI_SECURITY_COMMAND_LIMITS.apps) incomplete.add("ai_security");
				for (const r of read.aiSecurity.byAppCheck) {
					const check = str(r.check_name);
					const events = num(r.events);
					const enforced = ENFORCED.has(str(r.action)) ? events : 0;
					ai.events += events;
					ai.enforced += enforced;
					const label = m.AI_SECURITY_CHECK_LABELS[CHECK_LABEL_KEYS[check] || ""] || check;
					const c = tally(checks, check, () => ({ check, label, events: 0, enforced: 0 }));
					c.events += events;
					c.enforced += enforced;
					const app = ref(str(r.app));
					const t = tally(aiApps, appKey(app), () => ({ ...app, events: 0, enforced: 0 }));
					t.events += events;
					t.enforced += enforced;
					const counts = appCounts(app);
					counts.total += events;
					if (counts.aiSecurity) {
						counts.aiSecurity.events += events;
						counts.aiSecurity.enforced += enforced;
					}
				}
				for (const r of read.aiSecurity.recent) {
					const kind = str(r.kind);
					feed.push(
						feedItem(project, source, {
							id: `ai_security/${source.id}/${str(r.event_id)}`,
							type: "ai_security",
							app: str(r.app),
							at: isoOf(r.occurred),
							severity: aiSecuritySeverity(str(r.check_name), kind),
							title: m.COMMAND_FEED_AI_SECURITY_TITLE(m.AI_SECURITY_KIND_LABELS[kind] || kind, ENFORCED.has(str(r.action))),
							link: securityEventHref("ai_security", str(r.event_id), { app: str(r.app), at: isoOf(r.occurred) }),
						})
					);
				}
			}
			if (guard && read.guard) {
				if (read.guard.byAppOutcome.length >= GUARD_COMMAND_LIMITS.apps) incomplete.add("guard");
				for (const r of read.guard.byAppOutcome) {
					const outcome = str(r.outcome);
					const events = num(r.events);
					guard.events += events;
					if (outcome === "blocked") guard.byOutcome.blocked += events;
					else if (outcome === "redacted") guard.byOutcome.redacted += events;
					else if (outcome === "warned") guard.byOutcome.warned += events;
					else if (outcome === "warned-sent") guard.byOutcome.warnedSent += events;
					else if (outcome === "allowed") guard.byOutcome.allowed += events;
					const app = ref(str(r.app_name));
					const t = tally(guardApps, appKey(app), () => ({ ...app, events: 0, blocked: 0 }));
					t.events += events;
					if (outcome === "blocked") t.blocked += events;
					const counts = appCounts(app);
					counts.total += events;
					if (counts.guard) {
						counts.guard.events += events;
						if (outcome === "blocked") counts.guard.blocked += events;
						else if (outcome === "redacted") counts.guard.redacted += events;
						else if (outcome === "warned") counts.guard.warned += events;
					}
				}
				for (const r of read.guard.recent) {
					const outcome = str(r.outcome);
					const eventId = str(r.event_id);
					const kinds = str(r.kinds).split(",").map((k) => k.trim()).filter(Boolean).slice(0, 5);
					feed.push(
						feedItem(project, source, {
							id: `guard/${source.id}/${eventId}`,
							type: "guard",
							app: str(r.app_name),
							at: isoOf(r.occurred),
							severity: outcome === "blocked" || outcome === "warned-sent" ? "warning" : "info",
							title: m.COMMAND_FEED_GUARD_TITLE(m.COMMAND_GUARD_OUTCOME_LABELS[outcome] || outcome, kinds.join(", ")),
							link: `/compliance/data-protection?event=${encodeURIComponent(eventId)}`,
						})
					);
				}
			}
			if (analyst && read.analyst) {
				const s = read.analyst.bySeverity;
				analyst.bySeverity.critical += s.critical;
				analyst.bySeverity.warning += s.warning;
				analyst.bySeverity.info += s.info;
				analyst.open += s.critical + s.warning + s.info;
				for (const row of read.analyst.latest) {
					// Shown as a viewer who may not see people sees it.
					const view = toFindingViewFor(row, false);
					feed.push(
						feedItem(project, source, {
							id: `analyst/${source.id}/${row.id}`,
							type: "analyst",
							app: "",
							at: row.createdAt.toISOString(),
							severity: severityOf(view.severity),
							title: (view.title || m.COMMAND_FEED_ANALYST_FALLBACK).slice(0, 160),
							link: `/analyst/findings?finding=${encodeURIComponent(row.id)}`,
						})
					);
				}
			}
		}
	}

	if (rasp) {
		rasp.byAttack = Array.from(attacks.values()).sort((a, b) => b.events - a.events || a.attack.localeCompare(b.attack));
		rasp.topApps = top(raspApps.values(), SECURITY_LIMITS.topApps);
		rasp.topRoutes = top(routes, SECURITY_LIMITS.topRoutes);
	}
	if (ai) {
		ai.byCheck = Array.from(checks.values()).sort((a, b) => b.events - a.events || a.check.localeCompare(b.check));
		ai.topApps = top(aiApps.values(), SECURITY_LIMITS.topApps);
	}
	if (guard) guard.topApps = top(guardApps.values(), SECURITY_LIMITS.topApps);
	const apps = Array.from(byApp.values()).sort(
		(a, b) => b.total - a.total || a.projectName.localeCompare(b.projectName) || a.app.localeCompare(b.app) || a.projectId.localeCompare(b.projectId)
	);

	return {
		window,
		generatedAt: now.toISOString(),
		rasp,
		aiSecurity: ai,
		guard,
		analyst,
		feed: feed
			.filter((item) => item.at)
			.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
			.slice(0, SECURITY_LIMITS.feed),
		byApp: apps.slice(0, SECURITY_LIMITS.byApp).map(({ total: _total, ...row }) => row),
		byAppTruncated: apps.length > SECURITY_LIMITS.byApp,
		byAppIncomplete: SECTIONS.filter((section) => incomplete.has(section)),
		protection: rasp ? protection : null,
		protectionProjects,
	};
}

export async function getCommandSecurity(params: {
	projects: CommandProject[];
	window: CommandWindow;
	now?: Date;
	limits?: { parallel: number; projectTimeoutMs: number };
	limiter?: ReadLimiter;
}): Promise<CommandSecurity> {
	const now = params.now ?? new Date();
	const window: Window = { start: new Date(now.getTime() - COMMAND_WINDOWS[params.window]), end: now };
	const limiter = params.limiter ?? new ReadLimiter();
	const outcomes = await eachProject(params.projects, (project, signal) => readProject(project, window, { signal, limiter }), params.limits ?? COMMAND_LIMITS);
	const merged = mergeSecurity(
		outcomes.map((o) => ({ project: o.project, reads: o.ok ? o.value : null })),
		params.window,
		now
	);
	return {
		...merged,
		projects: outcomes.map((o) => projectStatus(o, SECTIONS.filter((s) => !visibleSecuritySections(o.project).has(s)))),
	};
}
