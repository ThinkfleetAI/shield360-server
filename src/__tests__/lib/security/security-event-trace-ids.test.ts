/**
 * SHIELD: security event trace ids — RASP and AI security events keep the
 * request's W3C trace and span when the SDK sends them (a malformed id is
 * dropped, the event kept), the tables gain the columns, and the replay opens
 * the event's own trace ("exact") instead of matching one by app and time.
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), connectorDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn() }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn() }));
jest.mock("@/lib/platform/capture/read", () => ({ readCapturedRequests: jest.fn(async () => ({})) }));
jest.mock("@/clickhouse/migrations/migration-helper", () => ({ __esModule: true, default: jest.fn() }));

import { securityEventTraceIdsQueries } from "@/clickhouse/migrations/add-security-event-trace-ids-migration";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { prepareAiSecurityEvents } from "@/lib/platform/ai-security/events";
import { COLLECTOR_SCHEMA } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { checkedTraceAttrs, spanIdOf, traceIdOf } from "@/lib/platform/collector/trace-ids";
import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import { readSecurityEventReplay } from "@/lib/security/event-replay/read";
import { checkRaspEvent } from "@/lib/security/rasp/events";

const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const SPAN = "00f067aa0ba902b7";
const ID = "0123456789abcdef0123456789abcdef";

describe("trace ids", () => {
	it("keeps only non-zero lowercase hex ids of the right length", () => {
		expect(traceIdOf(TRACE.toUpperCase())).toBe(TRACE);
		for (const bad of ["0".repeat(32), "xyz", `${TRACE}0`, "' OR 1=1 --", 42, null]) expect(traceIdOf(bad)).toBe("");
		expect(spanIdOf(SPAN, TRACE)).toBe(SPAN);
		expect(spanIdOf(SPAN, "")).toBe("");
		expect(checkedTraceAttrs({ "p.trace_id": TRACE, "p.span_id": "nope" }, "p.")).toEqual({ "p.trace_id": TRACE });
	});
});

describe("ingest", () => {
	const rasp = (extra: Record<string, unknown>) =>
		checkRaspEvent(
			{
				"shield360.rasp.event_id": ID,
				"shield360.rasp.attack": "sql_injection",
				"shield360.rasp.rule": "sqli.userinput",
				"shield360.rasp.decision": "monitored",
				"shield360.rasp.sink": "pg.query",
				...extra,
			},
			{ "service.name": "shop" }
		);

	it("stores a RASP event's trace, and drops a malformed one without dropping the event", () => {
		const ok = rasp({ "shield360.rasp.trace_id": TRACE, "shield360.rasp.span_id": SPAN });
		expect(ok.ok && ok.attrs).toMatchObject({ "shield360.rasp.trace_id": TRACE, "shield360.rasp.span_id": SPAN });
		const bad = rasp({ "shield360.rasp.trace_id": "not-a-trace" });
		expect(bad.ok).toBe(true);
		expect(bad.ok && bad.attrs["shield360.rasp.trace_id"]).toBeUndefined();
	});

	it("keeps an AI security event's well-formed ids only", () => {
		const identity = { storeTenantIds: true, userIdKey: null } as never;
		const base = { "shield360.ai_security.check": "jailbreak", "shield360.ai_security.app": "shop" };
		const [good] = prepareAiSecurityEvents([{ name: "shield360.ai_security.event", time: "t", attrs: { ...base, "shield360.ai_security.trace_id": TRACE, "shield360.ai_security.span_id": SPAN } }], identity);
		expect(good.attrs).toMatchObject({ "shield360.ai_security.trace_id": TRACE, "shield360.ai_security.span_id": SPAN });
		const [bad] = prepareAiSecurityEvents([{ name: "shield360.ai_security.event", time: "t", attrs: { ...base, "shield360.ai_security.trace_id": "zz", "shield360.ai_security.span_id": SPAN } }], identity);
		expect((bad.attrs as Record<string, unknown>)["shield360.ai_security.trace_id"]).toBeUndefined();
		expect((bad.attrs as Record<string, unknown>)["shield360.ai_security.span_id"]).toBeUndefined();
	});

	it("has the columns in both tables, and a migration that adds them to existing ones", () => {
		for (const [table, prefix] of [
			[COLLECTOR_TABLES.raspEvents, "shield360.rasp."],
			[COLLECTOR_TABLES.aiSecurityEvents, "shield360.ai_security."],
		] as const) {
			const columns = COLLECTOR_SCHEMA.find((s) => s.table === table)!.columns;
			expect(columns.find((c) => c.name === "trace_id")?.attr).toBe(`${prefix}trace_id`);
			expect(columns.find((c) => c.name === "span_id")?.attr).toBe(`${prefix}span_id`);
		}
		const queries = securityEventTraceIdsQueries();
		expect(queries).toHaveLength(4);
		for (const q of queries) expect(q).toMatch(/^ALTER TABLE \S+ ADD COLUMN IF NOT EXISTS (trace|span)_id String DEFAULT ''$/);
	});
});

describe("replay", () => {
	const collector = intelligenceDataCollector as jest.Mock;
	const traces = queryScopedTracesSql as jest.Mock;

	beforeEach(() => {
		jest.clearAllMocks();
		(traceReadScope as jest.Mock).mockResolvedValue({ table: "db.otel_traces" });
	});

	const event = (traceId: string) => ({
		data: [{ event_id: ID, occurred: "2026-11-07 10:00:00.500", app: "shop", attack: "sql_injection", rule: "sqli.userinput", decision: "monitored", method: "GET", route: "/pay", count: 1, trace_id: traceId }],
	});
	const span = { time: "2026-11-07 10:00:00.400", trace_id: TRACE, span_id: SPAN, name: "GET /pay", service: "shop", method: "GET", route: "/pay", status: 200, duration: 1_000_000 };

	it("opens the event's own trace when it names one", async () => {
		collector.mockResolvedValue(event(TRACE));
		traces.mockResolvedValue({ data: [span] });
		const replay = await readSecurityEventReplay("cfg_a", { source: "rasp", id: ID }, { edge: true, spans: true, clientIps: false, storesContent: false });
		expect(replay?.event.traceId).toBe(TRACE);
		expect(replay?.request).toMatchObject({ link: "exact", traceId: TRACE });
		// One trace read, by the event's trace id: no candidate search.
		expect(traces.mock.calls[0][0]).toContain("TraceId = {trace:String}");
		expect(traces.mock.calls[0][3].query_params.trace).toBe(TRACE);
	});

	it("falls back to the best-effort match without one", async () => {
		collector.mockResolvedValue(event(""));
		traces.mockResolvedValue({ data: [] });
		const replay = await readSecurityEventReplay("cfg_a", { source: "rasp", id: ID }, { edge: true, spans: true, clientIps: false, storesContent: false });
		expect(replay?.event.traceId).toBe("");
		expect(replay?.request.link).toBe("none");
		expect(traces.mock.calls.some((c) => String(c[0]).includes("TraceId = {trace:String}"))).toBe(false);
	});
});
