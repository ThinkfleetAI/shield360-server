import prisma from "@/lib/prisma";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { readCollector } from "@/lib/platform/collector/queries";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { VENDOR_SEATS_TABLE } from "@/lib/platform/spend/table-details";
import { DIRECTORY_USER_MAP_TABLE } from "@/lib/platform/identity/table-details";
import { parseObject } from "@/lib/platform/connectors/pull/secrets";
import { M365_COPILOT_ACTIVITY_TABLE, M365_COPILOT_APPS, M365_COPILOT_INTERACTIONS_TABLE, M365_COPILOT_TYPE, type M365CopilotApp } from "./constants";

// SHIELD: Microsoft 365 Copilot — the reads behind the person page, the AI
// inventory, the control check and the evidence package. Every ClickHouse
// read carries the tenant predicate (readCollector refuses one without it).
// Nothing here returns an interaction's text.

const DAY_MS = 86_400_000;
const n = (v: unknown) => Number(v) || 0;
const s = (v: unknown) => (v === null || v === undefined || v === "\\N" ? "" : String(v));
const chDate = (d: Date) => d.toISOString().slice(0, 10);
const chTime = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const asApp = (v: unknown): M365CopilotApp => ((M365_COPILOT_APPS as readonly string[]).includes(s(v)) ? (s(v) as M365CopilotApp) : "other");

// ---------------------------------------------------------------- one person

export type PersonCopilot = {
	apps: { app: M365CopilotApp; lastActivity: string }[];
	interactions: { app: M365CopilotApp; count: number; labelled: number; policyHits: number; flagged: number; last: string }[];
	licensed: boolean;
};

export async function copilotForPerson(tenantId: string, userName: string, now = new Date()): Promise<PersonCopilot> {
	const t = tenantPredicate(tenantId);
	const who = `'${esc(userName.trim().toLowerCase())}'`;
	const since = chTime(new Date(now.getTime() - 90 * DAY_MS));
	const [apps, interactions, seats] = await Promise.all([
		readCollector<Record<string, unknown>>(
			`SELECT app, toString(max(last_activity)) AS last FROM ${M365_COPILOT_ACTIVITY_TABLE} FINAL
			WHERE ${t} AND lower(user_name) = ${who} GROUP BY app ORDER BY last DESC`,
			tenantId
		),
		readCollector<Record<string, unknown>>(
			`SELECT app, count() AS n, countIf(length(sensitivity_labels) > 0) AS labelled, countIf(policy_hits > 0) AS policy,
				countIf(jailbreak = 1 OR xpia = 1) AS flagged, toString(max(created_at)) AS last
			FROM ${M365_COPILOT_INTERACTIONS_TABLE} FINAL
			WHERE ${t} AND lower(user_name) = ${who} AND created_at >= '${since}' GROUP BY app ORDER BY n DESC`,
			tenantId
		),
		readCollector<Record<string, unknown>>(
			// The seat is held by a UPN; the directory says whose user name that is,
			// and the UPN's local part is the same guess the subscriptions make.
			`SELECT count() AS n FROM ${VENDOR_SEATS_TABLE} FINAL WHERE ${t} AND source = '${M365_COPILOT_TYPE}'
				AND (lower(user) IN (SELECT lower(upn) FROM ${DIRECTORY_USER_MAP_TABLE} FINAL WHERE ${t} AND lower(user_name) = ${who})
					OR lower(splitByChar('@', user)[1]) = ${who})`,
			tenantId
		).catch(() => [] as Record<string, unknown>[]),
	]);
	return {
		apps: apps.map((r) => ({ app: asApp(r.app), lastActivity: s(r.last).slice(0, 10) })),
		interactions: interactions.map((r) => ({ app: asApp(r.app), count: n(r.n), labelled: n(r.labelled), policyHits: n(r.policy), flagged: n(r.flagged), last: s(r.last) })),
		licensed: n(seats[0]?.n) > 0 || apps.length > 0,
	};
}

// ---------------------------------------------------------------- inventory

export type CopilotInventoryRow = {
	app: M365CopilotApp;
	/** The collector user name, or "" for a person known only by hash. */
	user: string;
	/** Stable per person whether or not named: the user name or the keyed hash. */
	personKey: string;
	interactions: number;
	first: string;
	last: string;
};

export async function copilotInventoryRows(tenantId: string, since: Date): Promise<CopilotInventoryRow[]> {
	const t = tenantPredicate(tenantId);
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT app, user_name, if(user_name != '', user_name, user_hash) AS person, sum(interactions) AS interactions,
			toString(min(first)) AS first, toString(max(last)) AS last
		FROM (
			SELECT app, user_name, user_hash, 0 AS interactions, toDateTime(last_activity) AS first, toDateTime(last_activity) AS last
			FROM ${M365_COPILOT_ACTIVITY_TABLE} FINAL WHERE ${t} AND last_activity >= toDate('${chDate(since)}')
			UNION ALL
			SELECT app, user_name, user_hash, count() AS interactions, min(toDateTime(created_at)) AS first, max(toDateTime(created_at)) AS last
			FROM ${M365_COPILOT_INTERACTIONS_TABLE} FINAL WHERE ${t} AND created_at >= '${chTime(since)}'
			GROUP BY app, user_name, user_hash
		)
		GROUP BY app, user_name, person`,
		tenantId
	);
	return rows
		.map((r) => ({ app: asApp(r.app), user: s(r.user_name), personKey: s(r.person), interactions: n(r.interactions), first: s(r.first), last: s(r.last) }))
		.filter((r) => r.personKey || r.user);
}

// ---------------------------------------------------------------- controls and evidence

export type CopilotEvidence = {
	/** Microsoft 365 Copilot connectors on the environment. */
	connectors: number;
	/** Of them, those reading the audit log. */
	auditOn: number;
	/** Of those, whose last sync failed. */
	failing: number;
	licensed: number;
	active30: number;
	idle: number;
	interactions: number;
	labelled: number;
	policyHits: number;
	flagged: number;
	byApp: { app: M365CopilotApp; people: number; interactions: number; labelled: number }[];
	lastInteractionAt: string | null;
};

/** The environment's Microsoft 365 Copilot connectors, from the database config's own project and environment. */
async function connectorsFor(tenantId: string) {
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { projectId: true, environment: true } });
	if (!config?.projectId) return [];
	return prisma.connectorInstance.findMany({
		where: { projectId: config.projectId, environment: config.environment || "production", category: "spend", type: M365_COPILOT_TYPE },
		select: { settings: true, metadata: true, status: true },
	});
}

export async function copilotEvidence(tenantId: string, window: { start: Date; end: Date }): Promise<CopilotEvidence> {
	const connectors = await connectorsFor(tenantId);
	const audited = connectors.filter((c) => parseObject(c.settings).auditEvents === true || parseObject(c.settings).interactionHistory === true);
	const failing = audited.filter((c) => (parseObject(parseObject(c.metadata).lastSync).ok as boolean | undefined) === false).length;
	const empty: CopilotEvidence = { connectors: connectors.length, auditOn: audited.length, failing, licensed: 0, active30: 0, idle: 0, interactions: 0, labelled: 0, policyHits: 0, flagged: 0, byApp: [], lastInteractionAt: null };
	if (!connectors.length) return empty;
	const t = tenantPredicate(tenantId);
	const range = `created_at >= '${chTime(window.start)}' AND created_at < '${chTime(window.end)}'`;
	const [seats, totals, activity, byApp] = await Promise.all([
		readCollector<Record<string, unknown>>(
			`SELECT count() AS licensed, countIf(last_active_at >= now() - INTERVAL 30 DAY) AS active
			FROM ${VENDOR_SEATS_TABLE} FINAL WHERE ${t} AND source = '${M365_COPILOT_TYPE}'`,
			tenantId
		),
		readCollector<Record<string, unknown>>(
			`SELECT count() AS n, countIf(length(sensitivity_labels) > 0) AS labelled, countIf(policy_hits > 0) AS policy,
				countIf(jailbreak = 1 OR xpia = 1) AS flagged, toString(max(created_at)) AS last
			FROM ${M365_COPILOT_INTERACTIONS_TABLE} FINAL WHERE ${t} AND ${range}`,
			tenantId
		),
		readCollector<Record<string, unknown>>(
			`SELECT app, uniqExact(if(user_name != '', user_name, user_hash)) AS people
			FROM ${M365_COPILOT_ACTIVITY_TABLE} FINAL WHERE ${t} AND last_activity >= toDate('${chDate(new Date(window.end.getTime() - 30 * DAY_MS))}')
			GROUP BY app`,
			tenantId
		),
		readCollector<Record<string, unknown>>(
			`SELECT app, count() AS n, countIf(length(sensitivity_labels) > 0) AS labelled
			FROM ${M365_COPILOT_INTERACTIONS_TABLE} FINAL WHERE ${t} AND ${range} GROUP BY app`,
			tenantId
		),
	]);
	const licensed = n(seats[0]?.licensed);
	const active30 = n(seats[0]?.active);
	const apps = new Map<M365CopilotApp, { people: number; interactions: number; labelled: number }>();
	for (const r of activity) apps.set(asApp(r.app), { people: n(r.people), interactions: 0, labelled: 0 });
	for (const r of byApp) {
		const entry = apps.get(asApp(r.app)) ?? { people: 0, interactions: 0, labelled: 0 };
		entry.interactions += n(r.n);
		entry.labelled += n(r.labelled);
		apps.set(asApp(r.app), entry);
	}
	const last = s(totals[0]?.last);
	return {
		...empty,
		licensed,
		active30,
		idle: Math.max(0, licensed - active30),
		interactions: n(totals[0]?.n),
		labelled: n(totals[0]?.labelled),
		policyHits: n(totals[0]?.policy),
		flagged: n(totals[0]?.flagged),
		byApp: M365_COPILOT_APPS.filter((a) => apps.has(a)).map((app) => ({ app, ...apps.get(app)! })),
		lastInteractionAt: last && !last.startsWith("1970") ? last : null,
	};
}

const cell = (value: string | number) => {
	const text = String(value);
	return /[",\n\r]/.test(text) || /^[=+\-@\t]/.test(text) ? `"${text.replace(/^([=+\-@\t])/, "'$1").replace(/"/g, '""')}"` : text;
};

/** The evidence package's CSV: counts by app, never a person. */
export function copilotEvidenceCsv(e: CopilotEvidence): string {
	const head = ["app", "people_active_30d", "interactions", "interactions_with_labelled_content"];
	return [head.join(","), ...e.byApp.map((a) => [a.app, a.people, a.interactions, a.labelled].map(cell).join(","))].join("\n") + "\n";
}
