import { routeContext } from "@/lib/next/route-params";
jest.mock("@/lib/platform/api-keys", () => ({ getAPIKeyInfo: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdInternal: jest.fn() }));
jest.mock("@/lib/platform/otlp/write", () => ({
	ingestOtlp: jest.fn(),
	otlpResponse: jest.fn((_signal: string, outcome: { ok: boolean }) =>
		Response.json(outcome, { status: outcome.ok ? 200 : 503 })
	),
}));

// SHIELD: data retention — what the tenant stores; each test sets it.
const mockRetention = { settings: { storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, maskPii: true } };
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: jest.fn(async (tenantId: string) => ({ tenantId, organisationId: "org-1", settings: mockRetention.settings, contentCapture: "metadata_only" })),
}));

import { gzipSync } from "zlib";
import { POST as OTLP } from "@/app/api/ingest/otlp/v1/[signal]/route";
import { decodeOtlp, encodeOtlpRequest, type OtlpSignal } from "@/lib/platform/otlp/decode";
import { getDBConfigByIdInternal } from "@/lib/db-config";
import { getAPIKeyInfo } from "@/lib/platform/api-keys";
import { isBundledCollectorDatabase } from "@/lib/platform/collector/bundled";
import { ingestOtlp } from "@/lib/platform/otlp/write";

// The SDK entrance to the telemetry pipeline.
//
// Three things it must get right, in order: only a valid API key gets past the
// door; where the telemetry lands is decided by the key alone — the bundled
// collector for the platform's own database, the platform's own writer for
// any other tenant's database; and what is passed on is the body, with nothing
// that authenticated it.

class TestResponse {
	status: number;
	private body: unknown;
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
}
(global as any).Response = TestResponse;

function request({
	headers = {},
	bytes,
}: {
	headers?: Record<string, string>;
	bytes?: ArrayBuffer;
}) {
	const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
	return {
		headers: { get: (k: string) => lower[k.toLowerCase()] ?? null },
		arrayBuffer: async () => bytes ?? new ArrayBuffer(0),
	} as unknown as Request;
}

const bearer = { Authorization: "Bearer s360-test-key" };
const key = { id: "key-1", databaseConfigId: "db-platform" };
const platformDatabase = { id: "db-platform", host: "clickhouse", port: "8123", database: "shield360" };
const tenantDatabase = { id: "db-acme", host: "clickhouse", port: "8123", database: "shield360_t_acme" };
const traces = { params: { signal: "traces" } };

const fetchMock = jest.fn();

beforeEach(() => {
	jest.clearAllMocks();
	(global as any).fetch = fetchMock;
	fetchMock.mockReset();
	(ingestOtlp as jest.Mock).mockResolvedValue({ ok: true, format: "json", accepted: 1, rejected: 0, byTable: {} });
	process.env.INIT_DB_HOST = "clickhouse";
	process.env.INIT_DB_PORT = "8123";
	process.env.INIT_DB_DATABASE = "shield360";
	delete process.env.SHIELD360_COLLECTOR_OTLP_ENDPOINT;
});

describe("which database the bundled collector serves", () => {
	it("is the INIT_DB one the seed bound to the platform project", () => {
		expect(isBundledCollectorDatabase(platformDatabase)).toBe(true);
	});

	it("is not a tenant's own provisioned database", () => {
		expect(isBundledCollectorDatabase(tenantDatabase)).toBe(false);
	});

	it("is nothing at all when no INIT_DB is configured", () => {
		expect(isBundledCollectorDatabase(platformDatabase, {})).toBe(false);
	});

	it("defaults the database name the way the seed does", () => {
		expect(
			isBundledCollectorDatabase(
				{ host: "ch", port: "8123", database: "default" },
				{ INIT_DB_HOST: "ch" }
			)
		).toBe(true);
	});
});

describe("POST /api/ingest/otlp/v1/[signal]", () => {
	it("rejects an unknown signal before looking at the key", async () => {
		const res = (await OTLP(request({ headers: bearer }), {
			params: Promise.resolve({ signal: "profiles" }),
		})) as unknown as TestResponse;
		expect(res.status).toBe(404);
		expect(getAPIKeyInfo).not.toHaveBeenCalled();
	});

	it("refuses a request with no bearer token", async () => {
		const res = (await OTLP(request({}), routeContext(traces))) as unknown as TestResponse;
		expect(res.status).toBe(401);
		expect(getAPIKeyInfo).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(ingestOtlp).not.toHaveBeenCalled();
	});

	it("refuses a key the platform does not know", async () => {
		(getAPIKeyInfo as jest.Mock).mockResolvedValue([null, null]);
		const res = (await OTLP(request({ headers: bearer }), routeContext(traces))) as unknown as TestResponse;
		expect(res.status).toBe(401);
		expect(getAPIKeyInfo).toHaveBeenCalledWith({ apiKey: "s360-test-key", recordUse: false });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(ingestOtlp).not.toHaveBeenCalled();
	});

	// SHIELD: Connect an app — a refused key says why.
	it("says why a key was refused: nothing sent, an install key, or not an API key", async () => {
		(getAPIKeyInfo as jest.Mock).mockResolvedValue([null, null]);
		const none = (await OTLP(request({}), routeContext(traces))) as unknown as TestResponse;
		expect(((await none.json()) as { reason: string }).reason).toBe("missing");
		const install = (await OTLP(request({ headers: { Authorization: "Bearer s360i_install-key" } }), routeContext(traces))) as unknown as TestResponse;
		expect(install.status).toBe(401);
		const body = (await install.json()) as { err: string; reason: string };
		expect(body.reason).toBe("install_key");
		expect(body.err).toMatch(/install key/i);
		expect(JSON.stringify(body)).not.toContain("s360i_install-key");
		const other = (await OTLP(request({ headers: bearer }), routeContext(traces))) as unknown as TestResponse;
		expect(((await other.json()) as { reason: string }).reason).toBe("not_api_key");
		expect(ingestOtlp).not.toHaveBeenCalled();
	});

	it("refuses a key whose data source no longer exists", async () => {
		(getAPIKeyInfo as jest.Mock).mockResolvedValue([null, { ...key, databaseConfigId: "db-gone" }]);
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(null);
		const res = (await OTLP(request({ headers: bearer }), routeContext(traces))) as unknown as TestResponse;
		expect(res.status).toBe(403);
		expect(((await res.json()) as { err: string }).err).toMatch(/not attached/i);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(ingestOtlp).not.toHaveBeenCalled();
	});

	it("writes a tenant key's telemetry into that tenant's own database, never the platform's", async () => {
		(getAPIKeyInfo as jest.Mock).mockResolvedValue([null, { ...key, databaseConfigId: "db-acme" }]);
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(tenantDatabase);
		const bytes = new TextEncoder().encode('{"resourceSpans":[]}').buffer;

		const res = (await OTLP(
			request({
				headers: { ...bearer, "content-type": "application/json", "content-encoding": "gzip" },
				bytes,
			}),
			routeContext(traces)
		)) as unknown as TestResponse;

		expect(res.status).toBe(200);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(ingestOtlp).toHaveBeenCalledTimes(1);
		const call = (ingestOtlp as jest.Mock).mock.calls[0][0];
		expect(call).toMatchObject({
			signal: "traces",
			contentType: "application/json",
			contentEncoding: "gzip",
			databaseConfigId: "db-acme",
		});
		expect(Buffer.from(call.bytes).toString()).toBe('{"resourceSpans":[]}');
	});

	it("refuses an oversized payload without writing or forwarding it", async () => {
		(getAPIKeyInfo as jest.Mock).mockResolvedValue([null, key]);
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(platformDatabase);
		const res = (await OTLP(
			request({ headers: { ...bearer, "content-length": String(64 * 1024 * 1024) } }),
			routeContext(traces)
		)) as unknown as TestResponse;
		expect(res.status).toBe(413);
		expect(fetchMock).not.toHaveBeenCalled();

		(getAPIKeyInfo as jest.Mock).mockResolvedValue([null, { ...key, databaseConfigId: "db-acme" }]);
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(tenantDatabase);
		const res2 = (await OTLP(
			request({ headers: { ...bearer, "content-length": String(64 * 1024 * 1024) } }),
			routeContext(traces)
		)) as unknown as TestResponse;
		expect(res2.status).toBe(413);
		expect(ingestOtlp).not.toHaveBeenCalled();
	});

	const str = (stringValue: string) => ({ stringValue });
	const payloads: Record<OtlpSignal, Record<string, unknown>> = {
		traces: {
			resourceSpans: [
				{
					resource: { attributes: [{ key: "service.name", value: str("app") }] },
					scopeSpans: [
						{
							spans: [
								{
									traceId: "AAAAAAAAAAAAAAAAAAAAAQ==",
									spanId: "AAAAAAAAAAE=",
									name: "chat gpt-4o",
									kind: "SPAN_KIND_CLIENT",
									startTimeUnixNano: "1700000000000000000",
									endTimeUnixNano: "1700000001000000000",
									attributes: [
										{ key: "gen_ai.request.model", value: str("gpt-4o") },
										{ key: "gen_ai.prompt.0.content", value: str("my card is 4242 4242 4242 4242") },
										{ key: "gen_ai.usage.input_tokens", value: { intValue: "12" } },
									],
								},
							],
						},
					],
				},
			],
		},
		metrics: { resourceMetrics: [{ resource: { attributes: [{ key: "service.name", value: str("app") }] }, scopeMetrics: [] }] },
		logs: {
			resourceLogs: [
				{
					resource: { attributes: [] },
					scopeLogs: [
						{
							logRecords: [
								{
									timeUnixNano: "1700000000000000000",
									eventName: "gen_ai.user.message",
									body: str("tell me a secret"),
									attributes: [{ key: "gen_ai.system", value: str("openai") }],
								},
							],
						},
					],
				},
			],
		},
	};

	it.each(["traces", "metrics", "logs"] as OtlpSignal[])("forwards %s for the platform project's key, content taken out", async (signal) => {
		(getAPIKeyInfo as jest.Mock).mockResolvedValue([null, key]);
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(platformDatabase);
		fetchMock.mockResolvedValue({
			ok: true,
			arrayBuffer: async () => new ArrayBuffer(0),
			headers: { get: () => "application/x-protobuf" },
		});
		const encoded = encodeOtlpRequest(signal, payloads[signal]);
		const bytes = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer;

		const res = (await OTLP(
			request({ headers: { ...bearer, "content-type": "application/x-protobuf" }, bytes }),
			{ params: Promise.resolve({ signal }) }
		)) as unknown as { status: number };

		expect(res.status).toBe(200);
		expect(ingestOtlp).not.toHaveBeenCalled();
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe(`http://127.0.0.1:4318/v1/${signal}`);
		const forwarded = JSON.stringify(decodeOtlp(signal, init.body as Uint8Array, "application/x-protobuf").request);
		expect(forwarded).not.toContain("4242");
		expect(forwarded).not.toContain("tell me a secret");
		if (signal === "traces") {
			expect(forwarded).toContain("gen_ai.request.model");
			expect(forwarded).toContain("gen_ai.usage.input_tokens");
		}
		// The API key is for the platform, not the telemetry pipeline.
		expect(JSON.stringify(init.headers)).not.toContain("s360-test-key");
		expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i);
	});

	it("keeps content for the collector when the tenant stores it, with personal data masked", async () => {
		mockRetention.settings = { ...mockRetention.settings, storeContent: true };
		try {
			(getAPIKeyInfo as jest.Mock).mockResolvedValue([null, key]);
			(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(platformDatabase);
			fetchMock.mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(0), headers: { get: () => "application/json" } });
			await OTLP(request({ headers: { ...bearer, "content-type": "application/json" }, bytes: new TextEncoder().encode(JSON.stringify(payloads.traces)).buffer as ArrayBuffer }), routeContext(traces));
			const forwarded = String(fetchMock.mock.calls[0][1].body);
			expect(forwarded).toContain("my card is [payment_card]");
			expect(forwarded).not.toContain("4242");
			expect(forwarded).not.toContain("4242 4242");
		} finally {
			mockRetention.settings = { ...mockRetention.settings, storeContent: false };
		}
	});

	it("decompresses a compressed batch and forwards it uncompressed", async () => {
		(getAPIKeyInfo as jest.Mock).mockResolvedValue([null, key]);
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(platformDatabase);
		fetchMock.mockResolvedValue({
			ok: true,
			arrayBuffer: async () => new ArrayBuffer(0),
			headers: { get: () => "application/x-protobuf" },
		});
		const zipped = gzipSync(Buffer.from(encodeOtlpRequest("traces", payloads.traces)));
		await OTLP(request({ headers: { ...bearer, "content-encoding": "gzip", "content-type": "application/x-protobuf" }, bytes: zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength) as ArrayBuffer }), routeContext(traces));
		expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty("Content-Encoding");
		expect(JSON.stringify(decodeOtlp("traces", fetchMock.mock.calls[0][1].body, "application/x-protobuf").request)).toContain("gen_ai.request.model");
	});

	it("refuses a payload that is not OTLP rather than forwarding it unread", async () => {
		(getAPIKeyInfo as jest.Mock).mockResolvedValue([null, key]);
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(platformDatabase);
		const res = (await OTLP(request({ headers: { ...bearer, "content-type": "application/json" }, bytes: new TextEncoder().encode("not json").buffer as ArrayBuffer }), routeContext(traces))) as unknown as TestResponse;
		expect(res.status).toBe(400);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	// SHIELD: an API key cannot mark telemetry as a collector's.
	const forged = {
		resourceSpans: [
			{
				resource: {
					attributes: [
						{ key: "service.name", value: str("checkout") },
						{ key: "shield360.collector.id", value: str("c-forged") },
					],
				},
				scopeSpans: [],
			},
		],
	};

	it("takes a forged collector id off before forwarding to the collector", async () => {
		(getAPIKeyInfo as jest.Mock).mockResolvedValue([null, key]);
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(platformDatabase);
		fetchMock.mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(0), headers: { get: () => "application/json" } });
		await OTLP(
			request({ headers: { ...bearer, "content-type": "application/json" }, bytes: new TextEncoder().encode(JSON.stringify(forged)).buffer as ArrayBuffer }),
			routeContext(traces)
		);
		const forwarded = String(fetchMock.mock.calls[0][1].body);
		expect(forwarded).not.toContain("shield360.collector.id");
		expect(forwarded).toContain("checkout");
	});

	it("takes a forged collector id off before writing a tenant's rows", async () => {
		(getAPIKeyInfo as jest.Mock).mockResolvedValue([null, { ...key, databaseConfigId: "db-acme" }]);
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(tenantDatabase);
		await OTLP(
			request({ headers: { ...bearer, "content-type": "application/json" }, bytes: new TextEncoder().encode("{}").buffer as ArrayBuffer }),
			routeContext(traces)
		);
		const { narrow } = (ingestOtlp as jest.Mock).mock.calls[0][0];
		const decoded = JSON.parse(JSON.stringify(forged));
		await narrow(decoded);
		expect(JSON.stringify(decoded)).not.toContain("shield360.collector.id");
	});

	it("reports an unavailable pipeline so the exporter retries rather than drops", async () => {
		(getAPIKeyInfo as jest.Mock).mockResolvedValue([null, key]);
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(platformDatabase);
		fetchMock.mockResolvedValue({ ok: false, status: 500 });
		const res = (await OTLP(request({ headers: bearer }), routeContext(traces))) as unknown as TestResponse;
		expect(res.status).toBe(502);

		fetchMock.mockRejectedValue(new Error("connection refused"));
		const res2 = (await OTLP(request({ headers: bearer }), routeContext(traces))) as unknown as TestResponse;
		expect(res2.status).toBe(503);
	});
});
