/**
 * @jest-environment node
 *
 * SHIELD: NVIDIA OpenShell — a batch the collector sends again (its answer
 * was lost, or a later batch of the same pass failed) is not written twice.
 * The device OTLP route remembers, per tenant and machine, the OpenShell spans
 * it wrote or forwarded, drops them from a request that carries them again,
 * and remembers a span only once the write or forward succeeded. Without
 * REDIS_URL the memory is this process's (as the rate limiter's is).
 */
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));
jest.mock("@/lib/platform/otlp/enrich", () => ({ enrichTables: jest.fn(async () => ({ mapped: 0, redacted: 0, priced: 0 })) }));
jest.mock("@/lib/platform/telemetry/trace-rollups/managed", () => ({ insertsIgnoreViewErrors: jest.fn(async () => false) }));
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: jest.fn(async (tenantId: string) => ({
		tenantId,
		organisationId: null,
		settings: { storeContent: true, storeToolContent: true, storeSensitiveValues: true, storeFreeText: true, storeActions: false, maskPii: false },
		contentCapture: "full",
	})),
}));
jest.mock("@/lib/platform/collector/enrollment", () => ({
	...jest.requireActual("@/lib/platform/collector/enrollment"),
	authenticateCollector: jest.fn(),
}));
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdInternal: jest.fn() }));
const mockBundled = jest.fn((..._a: unknown[]) => false);
jest.mock("@/lib/platform/collector/bundled", () => ({ isBundledCollectorDatabase: (...a: unknown[]) => mockBundled(...a) }));
jest.mock("@/lib/platform/collector/overrides", () => {
	const levels = { browsing: "full", network: "connections", contentCapture: "full", aiSoftware: "on" };
	return { collectionLookupCached: jest.fn(async () => ({ org: levels, narrowed: false, forPeople: () => levels })) };
});
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: async () => ({ allowed: true, resetMs: 0 }) }) }));
jest.mock("@/lib/alerts/place", () => ({ ...jest.requireActual("@/lib/alerts/place"), alertPlaceOfTenant: jest.fn(async () => null) }));

import { readFileSync } from "fs";
import path from "path";
import { POST } from "@/app/api/collector/device/otlp/v1/[signal]/route";
import { connectorDataCollector } from "@/lib/platform/common";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { getDBConfigByIdInternal } from "@/lib/db-config";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { MemorySeenStore, RedisSeenStore, RESEND_WINDOW_MS, setSeenStore } from "@/lib/platform/openshell/resend";

const FIXTURE = readFileSync(path.join(__dirname, "../../../lib/platform/openshell/fixtures/openshell-traces.json"), "utf8");
const insert = connectorDataCollector as jest.Mock;
const machines: Record<string, { id: string; databaseConfigId: string }> = {
	"tok-a": { id: "col-a", databaseConfigId: "cfg-a" },
	"tok-a2": { id: "col-a2", databaseConfigId: "cfg-a" },
	"tok-b": { id: "col-b", databaseConfigId: "cfg-b" },
};

const post = (token: string, body = FIXTURE) =>
	POST(
		new Request("http://localhost/api/collector/device/otlp/v1/traces", {
			method: "POST",
			headers: { "content-type": "application/json", [COLLECTOR_TOKEN_HEADER]: token },
			body,
		}),
		{ params: Promise.resolve({ signal: "traces" }) }
	);

/** OpenShell rows written so far, per tenant. */
function written(): Record<string, number> {
	const out: Record<string, number> = {};
	for (const [params, , tenant] of insert.mock.calls) {
		if (params.table !== OTEL_TABLES.traces) continue;
		const n = (params.values as { SpanName: string }[]).filter((r) => r.SpanName.startsWith("openshell.")).length;
		out[tenant] = (out[tenant] || 0) + n;
	}
	return out;
}

let id = 0;
/** The fixture with span ids made unique to one test, so tests do not share memory. */
function fresh(): string {
	id += 1;
	const tag = id.toString(16).padStart(4, "0");
	return FIXTURE.replace(/"spanId":"([0-9a-f]{12})[0-9a-f]{4}"/g, `"spanId":"$1${tag}"`);
}

beforeEach(() => {
	jest.clearAllMocks();
	insert.mockResolvedValue({ err: null, data: {} });
	(authenticateCollector as jest.Mock).mockImplementation(async (token: string) => machines[token] ?? null);
	(getDBConfigByIdInternal as jest.Mock).mockImplementation(async ({ id }: { id: string }) => ({ id }));
	mockBundled.mockReturnValue(false);
});

it("writes a re-sent OpenShell batch once", async () => {
	const body = fresh();
	expect((await post("tok-a", body)).status).toBe(200);
	expect((await post("tok-a", body)).status).toBe(200);
	expect(written()).toEqual({ "cfg-a": 30 });
});

it("writes what is new in a request that also carries what was written", async () => {
	const body = JSON.parse(fresh());
	const spans = body.resourceSpans[0].scopeSpans[0].spans as unknown[];
	const first = structuredClone(body);
	first.resourceSpans[0].scopeSpans[0].spans = spans.slice(0, 10);
	await post("tok-a", JSON.stringify(first));
	await post("tok-a", JSON.stringify(body));
	expect(written()).toEqual({ "cfg-a": 30 });
});

it("remembers a span only once it was written, so a failed write is written on the retry", async () => {
	const body = fresh();
	insert.mockResolvedValueOnce({ err: "Code: 241. Memory limit exceeded", data: null });
	expect((await post("tok-a", body)).status).toBe(503);
	expect((await post("tok-a", body)).status).toBe(200);
	const ok = insert.mock.calls.filter(([p]) => p.table === OTEL_TABLES.traces).slice(1);
	expect(ok.flatMap(([p]) => p.values as unknown[]).length).toBe(30);
});

it("keeps tenants and machines apart: the same span ids from elsewhere are written", async () => {
	const body = fresh();
	await post("tok-a", body);
	await post("tok-b", body);
	await post("tok-a2", body);
	expect(written()).toEqual({ "cfg-a": 60, "cfg-b": 30 });
});

it("does the same where the bundled collector writes", async () => {
	mockBundled.mockReturnValue(true);
	const forwarded: number[] = [];
	const fetchMock = jest.fn(async (_url: string, init: { body: string }) => {
		const req = JSON.parse(init.body);
		forwarded.push((req.resourceSpans?.[0]?.scopeSpans?.[0]?.spans ?? []).length);
		return { ok: true, status: 200, headers: { get: () => "application/json" }, arrayBuffer: async () => new ArrayBuffer(0) };
	});
	const realFetch = global.fetch;
	global.fetch = fetchMock as unknown as typeof fetch;
	try {
		const body = fresh();
		expect((await post("tok-a", body)).status).toBe(200);
		expect((await post("tok-a", body)).status).toBe(200);
	} finally {
		global.fetch = realFetch;
	}
	expect(forwarded).toEqual([30, 0]);
});

it("leaves other telemetry alone", async () => {
	const req = JSON.parse(fresh());
	for (const s of req.resourceSpans[0].scopeSpans[0].spans) s.name = "coding_agent.tool.call";
	await post("tok-a", JSON.stringify(req));
	await post("tok-a", JSON.stringify(req));
	const rows = insert.mock.calls.filter(([p]) => p.table === OTEL_TABLES.traces).flatMap(([p]) => p.values as unknown[]);
	expect(rows).toHaveLength(60);
});

describe("the memory", () => {
	afterEach(() => setSeenStore(undefined));

	it("writes everything when it cannot be reached, rather than losing a decision", async () => {
		setSeenStore({
			seen: async () => {
				throw new Error("ECONNREFUSED");
			},
			remember: async () => {
				throw new Error("ECONNREFUSED");
			},
		});
		const body = fresh();
		expect((await post("tok-a", body)).status).toBe(200);
		expect((await post("tok-a", body)).status).toBe(200);
		expect(written()).toEqual({ "cfg-a": 60 });
	});

	it("is shared through Redis as key → 1 with an expiry, keyed by tenant, machine and span", async () => {
		const values = new Map<string, string>();
		const sets: unknown[][] = [];
		const redis = {
			mget: jest.fn(async (...keys: string[]) => keys.map((k) => values.get(k) ?? null)),
			pipeline: () => {
				const ops: [string, string][] = [];
				const p = {
					set: (k: string, v: string, ...rest: unknown[]) => {
						ops.push([k, v]);
						sets.push([k, v, ...rest]);
						return p;
					},
					exec: async () => ops.forEach(([k, v]) => values.set(k, v)),
				};
				return p;
			},
		};
		setSeenStore(new RedisSeenStore(redis as never));
		const body = fresh();
		await post("tok-a", body);
		await post("tok-a", body);
		expect(written()).toEqual({ "cfg-a": 30 });
		expect(sets).toHaveLength(30);
		expect(sets[0]).toEqual([expect.stringMatching(/^shield360:openshell:span:cfg-a:col-a:[0-9a-f]{32}:[0-9a-f]{16}$/), "1", "PX", RESEND_WINDOW_MS]);
	});

	it("stays bounded in a single process", async () => {
		const store = new MemorySeenStore(10);
		await store.remember(Array.from({ length: 25 }, (_, i) => `k${i}`), 60_000);
		expect((await store.seen(["k0", "k24"]))).toEqual([false, true]);
	});
});

// SHIELD: the SIEM export walks when the platform received each OpenShell
// span, so the device route stamps it, whatever a machine sent.
it("stamps when each OpenShell span was received, replacing anything a machine sent", async () => {
	const req = JSON.parse(fresh());
	const spans = req.resourceSpans[0].scopeSpans[0].spans as { attributes: { key: string; value: unknown }[] }[];
	spans[0].attributes.push({ key: "openshell.ingested_at", value: { stringValue: "1" } });
	const before = Date.now();
	await post("tok-a", JSON.stringify(req));
	const rows = insert.mock.calls.filter(([p]) => p.table === OTEL_TABLES.traces).flatMap(([p]) => p.values as { SpanName: string; SpanAttributes: Record<string, string> }[]);
	const stamps = rows.filter((r) => r.SpanName.startsWith("openshell.")).map((r) => Number(r.SpanAttributes["openshell.ingested_at"]));
	expect(stamps).toHaveLength(30);
	expect(stamps.every((t) => t >= before && t <= Date.now())).toBe(true);
});
