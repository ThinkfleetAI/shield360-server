/**
 * SHIELD: the setup page's live state: whether this environment has apps
 * sending, protection reporting and computers checking in. Each fact is read
 * only when the caller's role reaches that area's own routes, and one that is
 * not reached, or whose read fails, comes back null rather than as zero.
 *
 * Every read is scoped to the tenant given: the trace table on the tenant's
 * own connection, the collector table by its predicate, PostgreSQL by config.
 */
import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { readHeartbeats } from "@/lib/platform/agents/connection";
import { deviceKindOf, listCollectorDevices } from "@/lib/platform/collector/enrollment";
import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import type { SetupFacts } from "@/lib/platform/connect/setup-state";
import { listEdgeInstances } from "@/lib/platform/edge/store";
import { deviceHealth } from "@/lib/platform/home/overview-rules";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
// SHIELD: install everything — the other layers' live state.
import { keyUsage } from "@/lib/platform/browser-rum/store";
import { CODING_AGENT_SPAN_SESSION } from "@/lib/platform/coding-agents/table-details";
import { getControllerInstances } from "@/lib/platform/controller";
import { isControllerProductEnabled } from "@/lib/platform/controller/product";
import { countHosts } from "@/lib/platform/host-agent/store";
import { newestFeedVersion } from "@/lib/security/patch-feed/store";
import { getAutoPatch } from "@/lib/security/rasp/defaults";

const DAY_MS = 24 * 3_600_000;
/** An app that sent this recently still counts as connected, however quiet today is. */
export const SETUP_APPS_WINDOW_MS = 7 * DAY_MS;
/** Runtime protection reports an app's packages when it starts, which may be weeks ago. */
export const SETUP_RASP_WINDOW_MS = 30 * DAY_MS;

const MAX_APPS = 500;

/** The queries, built without running them, so their shape is tested on its own. */
export function setupStateQueries(tenantId: string, now: Date) {
	return {
		apps: `SELECT DISTINCT ServiceName AS app FROM ${OTEL_TABLES.traces}
			WHERE Timestamp >= ${ch(new Date(now.getTime() - SETUP_APPS_WINDOW_MS))} AND ServiceName != '' LIMIT ${MAX_APPS}`,
		raspApps: `SELECT uniqExact(app) AS total FROM ${COLLECTOR_TABLES.raspComponents}
			WHERE ${tenantPredicate(tenantId)} AND seen_at >= ${ch(new Date(now.getTime() - SETUP_RASP_WINDOW_MS))}`,
		// SHIELD: install everything — coding-agent hooks: sessions in the tenant's own trace table.
		codingSessions: `SELECT count() AS total FROM ${OTEL_TABLES.traces}
			WHERE Timestamp >= ${ch(new Date(now.getTime() - SETUP_APPS_WINDOW_MS))} AND SpanName = '${CODING_AGENT_SPAN_SESSION}'`,
	};
}

type Row = Record<string, unknown>;

const NO_TABLE_YET = /UNKNOWN_TABLE|doesn't exist|does not exist/i;

/** The rows; none when the table was never made, which means nothing arrived; null when the read failed. */
async function rowsOf(read: () => Promise<{ data?: unknown; err?: unknown }>): Promise<Row[] | null> {
	try {
		const { data, err } = await read();
		if (err) return NO_TABLE_YET.test(String(err)) ? [] : null;
		return (data || []) as Row[];
	} catch (err) {
		return NO_TABLE_YET.test(String(err)) ? [] : null;
	}
}

async function readApps(tenantId: string, now: Date, query: string): Promise<number | null> {
	const [rows, heartbeats] = await Promise.all([
		rowsOf(() => connectorDataCollector({ query }, "query", tenantId)),
		readHeartbeats(tenantId, now),
	]);
	const apps = new Set<string>(heartbeats.keys());
	for (const row of rows || []) if (typeof row.app === "string") apps.add(row.app);
	// A failed trace read leaves the answer open, unless a heartbeat already settled it.
	return rows === null && apps.size === 0 ? null : apps.size;
}

async function readRaspApps(tenantId: string, query: string): Promise<number | null> {
	const rows = await rowsOf(() => intelligenceDataCollector({ query }, "query", tenantId));
	if (!rows) return null;
	const total = Number(rows[0]?.total ?? 0);
	return Number.isFinite(total) ? total : null;
}

const NO_COMPUTERS = { computersEnrolled: null, computersReporting: null };
const NO_EDGE = { edgeEnrolled: null, edgeActive: null };

async function readComputers(tenantId: string, now: Date) {
	try {
		const devices = await listCollectorDevices(tenantId);
		const health = deviceHealth(devices.filter((device) => deviceKindOf(device.kind) === "machine"), now.getTime());
		return { computersEnrolled: health.enrolled, computersReporting: health.reporting };
	} catch {
		return NO_COMPUTERS;
	}
}

async function readEdge(tenantId: string, now: Date) {
	try {
		const live = (await listEdgeInstances(tenantId, now.getTime())).filter((instance) => instance.status !== "revoked");
		return { edgeEnrolled: live.length, edgeActive: live.filter((instance) => instance.status === "active").length };
	} catch {
		return NO_EDGE;
	}
}

// SHIELD: install everything — each layer below is read the way its own page
// reads it, in the same tenant, and null when the role does not reach it or the
// read fails.

const NO_CONTROLLER = { controllerHosts: null, controllerReporting: null };
const NO_HOSTS = { hostAgents: null, hostAgentsReporting: null };
const NO_BROWSER = { browserKeys: null, browserKeysUsed: null };
const NO_FEED = { patchFeed: null, patchFeedRead: false, autoPatch: null };

/** Controllers report into the tenant's own database; one row per controller, fresh when it polled in the last two minutes. */
async function readControllers(tenantId: string) {
	const rows = await rowsOf(() => getControllerInstances(tenantId));
	if (!rows) return NO_CONTROLLER;
	return { controllerHosts: rows.length, controllerReporting: rows.filter((row) => row.computed_status === "active").length };
}

async function readHosts(tenantId: string, now: Date) {
	try {
		const { enrolled, reporting } = await countHosts(tenantId, now);
		return { hostAgents: enrolled, hostAgentsReporting: reporting };
	} catch {
		return NO_HOSTS;
	}
}

async function readBrowser(tenantId: string, now: Date) {
	try {
		const { keys, used } = await keyUsage({ databaseConfigId: tenantId }, new Date(now.getTime() - SETUP_APPS_WINDOW_MS));
		return { browserKeys: keys, browserKeysUsed: used };
	} catch {
		return NO_BROWSER;
	}
}

async function readCodingSessions(tenantId: string, query: string): Promise<number | null> {
	const rows = await rowsOf(() => connectorDataCollector({ query }, "query", tenantId));
	if (!rows) return null;
	const total = Number(rows[0]?.total ?? 0);
	return Number.isFinite(total) ? total : null;
}

/** The feed is the platform's (one catalog for every tenant); automatic protection is this environment's. */
async function readFeed(tenantId: string) {
	try {
		const [feed, auto] = await Promise.all([newestFeedVersion(), getAutoPatch(tenantId)]);
		return { patchFeed: feed ? { version: feed.version, publishedAt: feed.publishedAt.toISOString() } : null, patchFeedRead: true, autoPatch: auto.mode };
	} catch {
		return NO_FEED;
	}
}

export async function readSetupFacts(tenantId: string, can: (access: string) => boolean, now = new Date()): Promise<SetupFacts> {
	const q = setupStateQueries(tenantId, now);
	const readsCollector = can("collector.read");
	const controllerAvailable = isControllerProductEnabled();
	const readsProtection = can("compliance.dataprotection.view");
	const [apps, raspApps, computers, edge, controllers, hosts, browser, codingAgentSessions, feed] = await Promise.all([
		can("observability.read") ? readApps(tenantId, now, q.apps) : null,
		readsProtection ? readRaspApps(tenantId, q.raspApps) : null,
		readsCollector ? readComputers(tenantId, now) : NO_COMPUTERS,
		readsCollector ? readEdge(tenantId, now) : NO_EDGE,
		controllerAvailable && can("controller.read") ? readControllers(tenantId) : NO_CONTROLLER,
		readsCollector ? readHosts(tenantId, now) : NO_HOSTS,
		can("api_key.read") ? readBrowser(tenantId, now) : NO_BROWSER,
		can("coding_agents.read") ? readCodingSessions(tenantId, q.codingSessions) : null,
		readsProtection ? readFeed(tenantId) : NO_FEED,
	]);
	return { apps, raspApps, ...edge, ...computers, ...controllers, controllerAvailable, ...hosts, ...browser, codingAgentSessions, ...feed };
}
