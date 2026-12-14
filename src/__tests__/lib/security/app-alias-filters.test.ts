/**
 * @jest-environment node
 *
 * SHIELD: app identity — the filters an app's page reads with, given every
 * name and Edge route the app goes by (lib/security/app-aliases.ts).
 *
 * Covers: the WAF, RASP attack, RASP queue and vulnerability queries bind the
 * alias set as array parameters (never written into the SQL) and keep the
 * tenant predicate; the apps list folds an Edge route and an exclusive Edge
 * name into the service behind it, keeps an umbrella's unmapped routes on the
 * umbrella, and labels a route several apps share; the client-side detection
 * filter attributes Edge records by route and shared names as shared; the
 * page address's custom range; Edge's heartbeat app and upstream host (a
 * malformed value is dropped, never the heartbeat); the new Edge link reads
 * are bounded and parameterized.
 */
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn() }));
jest.mock("@/lib/command/security", () => ({ readSettings: jest.fn() }));

import { mergeApplicationSecurity } from "@/lib/application-security/read";
import { detectionPeriodFromQuery, detectionRangeOf } from "@/lib/detections/period";
import { detectionMatch, detectionsForApp, openDetectionCount, openDetectionsByApp, type Detection } from "@/lib/detections/unified";
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { parseEdgeHeartbeat } from "@/lib/platform/edge/store";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { appAliasesOf, buildAppAliasIndex, type AppAliasInputs } from "@/lib/security/app-aliases";
import { EDGE_LINK_MAX_ROWS, edgeHostLinksQuery, edgeRouteAppsQuery, routeAppsOf } from "@/lib/security/patch-feed/edge-links";
import { raspAttackQueries } from "@/lib/security/rasp/attacks";
import { raspQueueQuery } from "@/lib/security/rasp/queue";
import { raspVulnQuery } from "@/lib/security/rasp/vulnerabilities";
import { buildWafQueries } from "@/lib/security/runtime-events/shared";

const NOW = new Date("2026-12-02T12:00:00Z");
const WINDOW = { start: new Date("2026-11-25T12:00:00Z"), end: NOW };

const INPUTS: AppAliasInputs = {
	routes: [
		{ route: "base316-app", edgeApp: "base316", upstreamHost: "base316-saas.base316-prod.svc.cluster.local" },
		{ route: "base316-api", edgeApp: "base316", upstreamHost: "base316-api.base316-prod.svc.cluster.local" },
		{ route: "base316-docs", edgeApp: "base316", upstreamHost: "base316-docs.base316-prod.svc.cluster.local" },
	],
	traceLinks: [],
	hostLinks: [],
	services: ["base316-saas", "base316-api"],
};
const INDEX = buildAppAliasIndex(INPUTS);
const SAAS = appAliasesOf(INDEX, "base316-saas")!;

describe("queries bind the alias set", () => {
	it("WAF events: the app's names or its Edge routes, as array parameters", () => {
		const { list } = buildWafQueries("db.otel_traces", WINDOW, { app: "base316-saas", appAliases: { names: SAAS.names, routes: SAAS.routes } }, 50);
		expect(list.sql).toContain("(has({appNames:Array(String)}, ev_attrs['shield360.rasp.app']) OR has({appRoutes:Array(String)}, ev_attrs['shield360.edge.route']))");
		expect(list.sql).not.toContain("base316");
		expect(list.sql).not.toContain("{app:String}");
		expect(list.params).toMatchObject({ appNames: ["base316-saas", "base316-app"], appRoutes: ["base316-app"] });
	});

	it("RASP attacks, queue and vulnerabilities: every name, tenant predicate kept", () => {
		const names = ["base316-saas", "base316-app", "base316"];
		const attacks = raspAttackQueries("cfg_a", WINDOW, { app: "base316-saas", apps: names });
		expect(attacks.groups).toContain("has({apps:Array(String)}, app)");
		expect(attacks.groups).toContain(tenantPredicate("cfg_a"));
		expect(attacks.params).toEqual({ apps: names });
		expect(attacks.groups).not.toContain("base316");

		const queue = raspQueueQuery("cfg_a", WINDOW, { app: "base316-saas", apps: names, withSnippet: false });
		expect(queue).toContain("has({apps:Array(String)}, app)");
		expect(queue).toContain(tenantPredicate("cfg_a"));
		expect(queue).not.toContain("{app:String}");

		const vulns = raspVulnQuery("cfg_a", WINDOW, "many");
		expect(vulns).toContain("has({apps:Array(String)}, app)");
		expect(vulns).toContain(tenantPredicate("cfg_a"));
		// One name keeps the exact match it always had.
		expect(raspAttackQueries("cfg_a", WINDOW, { app: "shop" }).params).toEqual({ app: "shop" });
		expect(raspVulnQuery("cfg_a", WINDOW, true)).toContain("app = {app:String}");
	});
});

describe("the apps list", () => {
	const reads = (aliases = INDEX) => ({
		known: [
			{ app: "base316-saas", agentKey: "k1" },
			{ app: "base316-api", agentKey: "k2" },
		],
		runtime: null,
		waf: {
			settings: emptyEdgeWaf(),
			traffic: [
				{ route: "base316-app", app: "base316", last: "2026-12-02 11:00:00.000" },
				{ route: "base316-api", app: "base316", last: "2026-12-02 11:00:00.000" },
				{ route: "base316-docs", app: "base316", last: "2026-12-02 11:00:00.000" },
			],
			modes: [],
			routed: new Set(["base316-app", "base316-api", "base316-docs"]),
		},
		vulnerabilities: [{ apps: ["base316-app", "base316-saas"], status: "open" as const, seenSinceFixed: false }],
		code: null,
		agents: [],
		aliases,
	});

	it("folds each Edge route into the service behind it, with no empty route apps", () => {
		const apps = mergeApplicationSecurity(reads(), NOW);
		expect(apps.map((a) => a.app)).toEqual(["base316", "base316-api", "base316-saas"]);
		const saas = apps.find((a) => a.app === "base316-saas")!;
		expect(saas.waf?.routes.map((r) => r.route)).toEqual(["base316-app"]);
		expect(saas.waf?.status).not.toBe("none");
		// One finding under two of its names counts once.
		expect(saas.vulnerabilities).toEqual({ open: 1, reappeared: 0 });
		expect(saas.aliases).toMatchObject({ names: ["base316-saas", "base316-app"], sharedNames: ["base316"] });
		// The umbrella keeps only the route no known service is behind.
		expect(apps.find((a) => a.app === "base316")!.waf?.routes.map((r) => r.route)).toEqual(["base316-docs"]);
	});

	it("without an index, lists every name as before", () => {
		const apps = mergeApplicationSecurity({ ...reads(), aliases: undefined }, NOW);
		expect(apps.map((a) => a.app)).toEqual(["base316", "base316-api", "base316-app", "base316-docs", "base316-saas"]);
	});
});

describe("detections on an app's page", () => {
	const d = (over: Partial<Detection>): Detection => ({ id: Math.random().toString(), source: "waf", severity: "warning", status: "open", title: "", summary: "", app: "", at: "", link: "", facts: [], caseEvidence: null, action: null, ...over });

	it("attributes an Edge record by its route and an umbrella-only record as shared", () => {
		const own = d({ app: "base316", edgeRoute: "base316-app" });
		const docs = d({ app: "base316", edgeRoute: "base316-docs" });
		const shared = d({ source: "rasp_decision", app: "base316" });
		const sdk = d({ source: "vulnerability", app: "", apps: ["base316-saas"] });
		const other = d({ source: "rasp_decision", app: "base316-api" });
		expect(detectionsForApp([own, docs, shared, sdk, other], SAAS)).toEqual([own, shared, sdk]);
		expect(detectionMatch(own, SAAS)).toBe("own");
		expect(detectionMatch(shared, SAAS)).toBe("shared");
		// With a plain name, the exact match it always was.
		expect(detectionsForApp([own, sdk], "base316-saas")).toEqual([sdk]);
	});

	it("counts open detections under every own name", () => {
		const counts = openDetectionsByApp([d({ app: "base316-saas" }), d({ app: "base316-app" }), d({ app: "base316" })]);
		expect(openDetectionCount(counts, SAAS)).toBe(2);
		expect(openDetectionCount(counts, "base316-saas")).toBe(1);
	});
});

describe("the page address's period", () => {
	it("reads the filter bar's custom range and presets, and Detections' own window", () => {
		expect(detectionPeriodFromQuery("?tab=detections&tr=CUSTOM&ts=2026-11-20T00:00:00.000Z&te=2026-11-21T00:00:00.000Z")).toEqual({ start: "2026-11-20T00:00:00.000Z", end: "2026-11-21T00:00:00.000Z" });
		expect(detectionPeriodFromQuery("tr=24H")).toBe("24h");
		expect(detectionPeriodFromQuery("tr=1M")).toBe("30d");
		expect(detectionPeriodFromQuery("window=30d")).toBe("30d");
		expect(detectionPeriodFromQuery("tab=detections")).toBeNull();
	});

	it("refuses a range that is not one, and keeps a long one to its last 30 days", () => {
		expect(detectionPeriodFromQuery("tr=CUSTOM&ts=nonsense&te=2026-11-21T00:00:00Z")).toBeNull();
		expect(detectionRangeOf("2026-11-21T00:00:00Z", "2026-11-20T00:00:00Z")).toBeNull();
		expect(detectionRangeOf("2026-01-01T00:00:00Z", "2026-11-21T00:00:00Z")).toEqual({ start: "2026-10-22T00:00:00.000Z", end: "2026-11-21T00:00:00.000Z" });
	});
});

describe("Edge's heartbeat names each route's app and upstream host", () => {
	const beat = (route: Record<string, unknown>) => parseEdgeHeartbeat({ version: "1.6.0", health: "ok", routes: [{ name: "base316-app", ai: false, ...route }], counters: {} });

	it("keeps well-formed values", () => {
		expect(beat({ app: "base316", upstreamHost: "base316-saas.base316-prod.svc.cluster.local" })?.routes[0]).toEqual({ name: "base316-app", ai: false, app: "base316", upstreamHost: "base316-saas.base316-prod.svc.cluster.local" });
	});

	it("drops a malformed value, never the heartbeat", () => {
		expect(beat({ app: "x'y", upstreamHost: "http://user:pw@host/x" })?.routes[0]).toEqual({ name: "base316-app", ai: false });
		expect(beat({ app: 42, upstreamHost: "a".repeat(300) })?.routes[0]).toEqual({ name: "base316-app", ai: false });
	});
});

describe("the Edge link reads", () => {
	it("are bounded, read only the environment's own table and bind every value", () => {
		for (const { sql, params } of [edgeRouteAppsQuery("db_a.otel_traces", NOW), edgeHostLinksQuery("db_a.otel_traces", NOW)]) {
			expect(sql).toContain("FROM db_a.otel_traces");
			expect(sql).toContain(`LIMIT ${EDGE_LINK_MAX_ROWS}`);
			expect(sql).toContain("ServiceName = {service:String}");
			expect(sql).not.toContain("shield360-edge");
			expect(params).toMatchObject({ service: "shield360-edge", end: Math.ceil(NOW.getTime() / 1000) });
		}
		expect(edgeHostLinksQuery("t", NOW).params.start).toBe(Math.floor(NOW.getTime() / 1000) - 3600);
		expect(routeAppsOf([{ route: "a", app: "b" }, { route: "", app: "x" }, { route: "c", app: null }])).toEqual([{ route: "a", app: "b" }]);
	});
});
