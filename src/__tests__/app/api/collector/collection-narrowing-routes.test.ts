// Defence in depth: what reaches storage is cut to the level that applies to
// the person it is about, even when the machine sent more (an old collector,
// one that has not fetched policy since a narrowing, or a modified one).

// SHIELD: collector protection — no rules, decoys off.
jest.mock("@/lib/platform/collector/protection-store", () => ({ getProtection: jest.fn(async () => ({ rules: [], canary: { enabled: false, presets: [], envPaths: [] }, updatedAt: null })) }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		collectorPolicy: { findUnique: jest.fn() },
		collectionOverride: { findMany: jest.fn() },
		// SHIELD: central policy — an environment in no organisation enforces its own row.
		databaseConfig: { findUnique: jest.fn(async () => null) },
	},
}));
// SHIELD: data retention — these tests are about collection levels, so the
// organisation stores everything unless a test says otherwise.
const mockRetention = {
	settings: { storeContent: true, storeToolContent: true, storeSensitiveValues: true, storeFreeText: true, maskPii: false },
	contentCapture: "full" as "full" | "metadata_only",
};
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: jest.fn(async (tenantId: string) => ({ tenantId, organisationId: null, settings: mockRetention.settings, contentCapture: mockRetention.contentCapture })),
}));
jest.mock("@/lib/platform/collector/enrollment", () => {
	const actual = jest.requireActual("@/lib/platform/collector/enrollment");
	return { ...actual, authenticateCollector: jest.fn() };
});
jest.mock("@/lib/platform/collector/policy", () => ({
	...jest.requireActual("@/lib/platform/collector/policy"),
	getGuardFingerprintKey: jest.fn(async () => "k"),
}));
jest.mock("@/lib/platform/collector/ingest", () => ({
	ingestCollectorEvents: jest.fn(async ({ events }: { events: unknown[] }) => ({ accepted: events.length, unknown: 0, byTable: {} })),
	MAX_EVENTS_PER_REQUEST: 2000,
}));
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdInternal: jest.fn() }));
jest.mock("@/lib/platform/otlp/write", () => ({
	ingestOtlp: jest.fn(async () => ({ ok: true, format: "json", accepted: 1, rejected: 0, byTable: {} })),
	otlpResponse: jest.fn(() => Response.json({}, { status: 200 })),
}));
jest.mock("@/lib/ratelimit/limiter", () => ({
	getLimiter: () => ({ consume: async () => ({ allowed: true, resetMs: 0 }) }),
}));
jest.mock("@/lib/budgets/data-policy-service", () => ({ dataPolicySettingsFor: jest.fn(async () => null), resetDataPolicyCache: jest.fn() }));

import prisma from "@/lib/prisma";
import { GET as DEVICE_POLICY } from "@/app/api/collector/device/policy/route";
import { POST as EVENTS } from "@/app/api/collector/device/events/route";
import { POST as OTLP } from "@/app/api/collector/device/otlp/v1/[signal]/route";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { resetCollectionLookupCache } from "@/lib/platform/collector/overrides";
import { getDBConfigByIdInternal } from "@/lib/db-config";
import { ingestOtlp } from "@/lib/platform/otlp/write";
import { decodeOtlp, encodeOtlpRequest } from "@/lib/platform/otlp/decode";
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";

class TestResponse {
	status: number;
	private body: unknown;
	headers = { get: () => null };
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new TestResponse(body, init);
	}
	async json() {
		return this.body;
	}
	async arrayBuffer() {
		return new ArrayBuffer(0);
	}
}
(global as any).Response = TestResponse;

const db = prisma as unknown as {
	collectorPolicy: { findUnique: jest.Mock };
	collectionOverride: { findMany: jest.Mock };
};

const TOKEN = { [COLLECTOR_TOKEN_HEADER]: "t" };

function request({ url = "https://s/api", headers = {}, text, bytes }: { url?: string; headers?: Record<string, string>; text?: string; bytes?: Uint8Array }) {
	const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
	return {
		url,
		method: "POST",
		headers: { get: (k: string) => lower[k.toLowerCase()] ?? null },
		text: async () => text ?? "",
		arrayBuffer: async () => {
			const b = bytes ?? new TextEncoder().encode(text ?? "");
			return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
		},
	} as unknown as Request;
}

const orgRow = (over: Record<string, unknown> = {}) => ({
	browsingLevel: "full",
	netObserve: true,
	fingerprintKeys: true,
	agentGuard: "off",
	agentGuardFiles: true,
	contentCapture: "full",
	...over,
});
const override = (name: string, over: Record<string, unknown>) => ({
	personKey: name,
	personName: name,
	browsingLevel: null,
	networkLevel: null,
	contentCapture: null,
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	resetCollectionLookupCache();
	(authenticateCollector as jest.Mock).mockResolvedValue({ id: "dev-1", databaseConfigId: "db-1" });
	db.collectorPolicy.findUnique.mockResolvedValue(orgRow());
	db.collectionOverride.findMany.mockResolvedValue([override("alice", { browsingLevel: "off", networkLevel: "connections", contentCapture: "metadata_only" })]);
});

describe("GET /api/collector/device/policy with the people signed in", () => {
	it("derives contentCapture from data retention: metadata only while nothing is stored, with the setting beside it", async () => {
		mockRetention.contentCapture = "metadata_only";
		const stored = mockRetention.settings;
		mockRetention.settings = { storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, maskPii: true };
		try {
			db.collectionOverride.findMany.mockResolvedValue([]);
			const res = (await DEVICE_POLICY(request({ url: "https://s/api/collector/device/policy?users=bob", headers: TOKEN }))) as unknown as TestResponse;
			const body = (await res.json()) as Record<string, any>;
			expect(body.contentCapture).toBe("metadata_only");
			expect(body.people.bob.contentCapture).toBe("metadata_only");
			expect(body.dataRetention).toEqual(mockRetention.settings);
		} finally {
			mockRetention.contentCapture = "full";
			mockRetention.settings = stored;
		}
	});

	it("gives each person their own levels and the machine the strictest", async () => {
		const res = (await DEVICE_POLICY(request({ url: "https://s/api/collector/device/policy?users=alice,bob", headers: TOKEN }))) as unknown as TestResponse;
		const body = (await res.json()) as Record<string, any>;
		expect(body).toMatchObject({ browsing: "off", netObserve: true, fingerprintKeys: false, contentCapture: "metadata_only" });
		expect(body.people).toEqual({
			alice: { browsing: "off", network: "connections", contentCapture: "metadata_only", aiSoftware: "on" },
			bob: { browsing: "full", network: "fingerprints", contentCapture: "full", aiSoftware: "on" },
		});
	});

	it("gives a machine naming only people who are not narrowed the organization's policy", async () => {
		db.collectionOverride.findMany.mockResolvedValue([]);
		const res = (await DEVICE_POLICY(request({ url: "https://s/api/collector/device/policy?users=bob", headers: TOKEN }))) as unknown as TestResponse;
		expect(await res.json()).toMatchObject({ browsing: "full", netObserve: true, fingerprintKeys: true, contentCapture: "full" });
	});

	it("keeps the guard's fail-closed setting beside the narrowed levels", async () => {
		db.collectorPolicy.findUnique.mockResolvedValue(orgRow({ agentGuard: "block", guardFailClosed: true }));
		const res = (await DEVICE_POLICY(request({ url: "https://s/api/collector/device/policy?users=alice,bob", headers: TOKEN }))) as unknown as TestResponse;
		const body = (await res.json()) as Record<string, any>;
		expect(body).toMatchObject({ agentGuard: "block", guardFailClosed: true, browsing: "off", contentCapture: "metadata_only" });
		expect(body.people.alice).toEqual({ browsing: "off", network: "connections", contentCapture: "metadata_only", aiSoftware: "on" });
	});
});

describe("POST /api/collector/device/events", () => {
	const report = (user: string) =>
		JSON.stringify({
			resource: { "user.name": user, "host.name": "mac-1" },
			events: [
				{ name: COLLECTOR_EVENTS.browsingVisit, attrs: { "url.full": "https://a.example/private", "shield360.browsing.level": "full" } },
				{ name: COLLECTOR_EVENTS.networkObservation, attrs: { "process.executable.name": "python", "shield360.key_fingerprints": "sk…abcd" } },
				{ name: COLLECTOR_EVENTS.usage, attrs: { "gen_ai.request.model": "claude" } },
			],
		});

	it("drops what a narrowed person's level does not allow, even when the collector sent it", async () => {
		const res = (await EVENTS(request({ headers: TOKEN, text: report("alice") }))) as unknown as TestResponse;
		expect(res.status).toBe(200);
		const written = (ingestCollectorEvents as jest.Mock).mock.calls[0][0].events;
		expect(written.map((e: { name: string }) => e.name)).toEqual([COLLECTOR_EVENTS.networkObservation, COLLECTOR_EVENTS.usage]);
		expect(Object.keys(written[0].attrs)).not.toContain("shield360.key_fingerprints");
		expect(await res.json()).toMatchObject({ withheld: 1 });
	});

	it("keeps everything for someone who is not narrowed, under an organization that allows it", async () => {
		await EVENTS(request({ headers: TOKEN, text: report("bob") }));
		expect((ingestCollectorEvents as jest.Mock).mock.calls[0][0].events).toHaveLength(3);
	});

	it("applies the organization's own level to an old collector", async () => {
		db.collectorPolicy.findUnique.mockResolvedValue(orgRow({ browsingLevel: "off", netObserve: false, fingerprintKeys: false }));
		await EVENTS(request({ headers: TOKEN, text: report("bob") }));
		expect((ingestCollectorEvents as jest.Mock).mock.calls[0][0].events.map((e: { name: string }) => e.name)).toEqual([COLLECTOR_EVENTS.usage]);
	});

	it("writes nothing when the policy cannot be read, so the collector retries", async () => {
		db.collectorPolicy.findUnique.mockRejectedValue(new Error("db down"));
		const res = (await EVENTS(request({ headers: TOKEN, text: report("alice") }))) as unknown as TestResponse;
		expect(res.status).toBe(503);
		expect(ingestCollectorEvents).not.toHaveBeenCalled();
	});
});

describe("POST /api/collector/device/otlp/v1/traces", () => {
	const traces = (user: string) => ({
		resourceSpans: [
			{
				resource: { attributes: [{ key: "user.name", value: { stringValue: user } }] },
				scopeSpans: [
					{
						spans: [
							{
								traceId: "5b8efff798038103d269b633813fc60c",
								spanId: "eee19b7ec3c1b174",
								parentSpanId: "eee19b7ec3c1b173",
								name: "coding_agent.llm.turn",
								kind: 1,
								startTimeUnixNano: "1700000000000000000",
								endTimeUnixNano: "1700000001000000000",
								attributes: [
									{ key: "gen_ai.input.messages", value: { stringValue: "secret prompt" } },
									{ key: "gen_ai.request.model", value: { stringValue: "claude" } },
								],
							},
						],
					},
				],
			},
		],
	});
	const tenant = { id: "db-1", host: "ch", port: "8123", database: "shield360_t_acme" };
	const bundled = { id: "db-1", host: "clickhouse", port: "8123", database: "shield360" };
	const fetchMock = jest.fn();

	beforeEach(() => {
		(global as any).fetch = fetchMock;
		fetchMock.mockReset();
		fetchMock.mockResolvedValue({ ok: true, headers: { get: () => "application/x-protobuf" }, arrayBuffer: async () => new ArrayBuffer(0) });
		process.env.INIT_DB_HOST = "clickhouse";
		process.env.INIT_DB_PORT = "8123";
		process.env.INIT_DB_DATABASE = "shield360";
	});

	it("strips a narrowed person's prompt bodies before a tenant's rows are written", async () => {
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(tenant);
		await OTLP(request({ headers: { ...TOKEN, "content-type": "application/json" }, text: JSON.stringify(traces("alice")) }), { params: Promise.resolve({ signal: "traces" }) });
		const { narrow } = (ingestOtlp as jest.Mock).mock.calls[0][0];
		const decoded = traces("alice") as Record<string, any>;
		narrow(decoded);
		const keys = decoded.resourceSpans[0].scopeSpans[0].spans[0].attributes.map((a: { key: string }) => a.key);
		expect(keys).toEqual(["gen_ai.request.model"]);
	});

	it("strips them from protobuf before handing the batch to the bundled collector", async () => {
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(bundled);
		// Protobuf carries ids as bytes; the OTLP/JSON hex ids are converted by the encoder's JSON form.
		const bytes = encodeOtlpRequest("traces", {
			resourceSpans: [
				{
					resource: { attributes: [{ key: "user.name", value: { stringValue: "alice" } }] },
					scopeSpans: [
						{
							spans: [
								{
									name: "coding_agent.llm.turn",
									spanId: "7uGbfsPBsXQ=",
									parentSpanId: "7uGbfsPBsXM=",
									traceId: "W47/95gDgQPSabYzgT/GDA==",
									attributes: [
										{ key: "gen_ai.input.messages", value: { stringValue: "secret prompt" } },
										{ key: "gen_ai.request.model", value: { stringValue: "claude" } },
									],
								},
							],
						},
					],
				},
			],
		});
		const res = (await OTLP(request({ headers: { ...TOKEN, "content-type": "application/x-protobuf" }, bytes }), { params: Promise.resolve({ signal: "traces" }) })) as unknown as TestResponse;
		expect(res.status).toBe(200);
		const [, init] = fetchMock.mock.calls[0];
		expect(init.headers["Content-Type"]).toBe("application/x-protobuf");
		const forwarded = decodeOtlp("traces", init.body as Uint8Array, "application/x-protobuf").request as Record<string, any>;
		const span = forwarded.resourceSpans[0].scopeSpans[0].spans[0];
		expect(span.attributes.map((a: { key: string }) => a.key)).toEqual(["gen_ai.request.model"]);
		expect(span.spanId).toBe("7uGbfsPBsXQ=");
		expect(new TextDecoder().decode(init.body as Uint8Array)).not.toContain("secret prompt");
	});

	it("passes traces through untouched when nobody is narrowed and the organization keeps full content", async () => {
		db.collectionOverride.findMany.mockResolvedValue([]);
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(tenant);
		await OTLP(request({ headers: { ...TOKEN, "content-type": "application/json" }, text: JSON.stringify(traces("alice")) }), { params: Promise.resolve({ signal: "traces" }) });
		// SHIELD: NVIDIA OpenShell — traces always pass the resend check
		// (openshell/resend.ts), which leaves everything else as it came.
		const narrow = (ingestOtlp as jest.Mock).mock.calls[0][0].narrow;
		const decoded = traces("alice") as Record<string, unknown>;
		await narrow?.(decoded);
		expect(decoded).toEqual(traces("alice"));
	});

	it("refuses to write when the policy cannot be read", async () => {
		db.collectionOverride.findMany.mockRejectedValue(new Error("db down"));
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(tenant);
		const res = (await OTLP(request({ headers: TOKEN, text: "{}" }), { params: Promise.resolve({ signal: "traces" }) })) as unknown as TestResponse;
		expect(res.status).toBe(503);
		expect(ingestOtlp).not.toHaveBeenCalled();
	});
});
