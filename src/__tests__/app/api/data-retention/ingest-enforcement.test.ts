/**
 * @jest-environment node
 *
 * SHIELD: data retention, enforced where rows are written, whoever sent them:
 * guard decisions from SDK apps (/api/guard/events), from enrolled devices
 * (ingestCollectorEvents, which the device events route calls) and from the
 * hosted AI proxy (sanitizeHostedEvents → ingestCollectorEvents); and OTLP
 * written by the platform (ingestOtlp), including when enrichment fails.
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));
jest.mock("@/lib/security/guard/alerts", () => ({ notifyGuardDecisions: jest.fn(async () => undefined) }));
jest.mock("@/lib/security/guard/model-alerts", () => ({ notifyUnapprovedModels: jest.fn(async () => undefined) }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: async () => ({ allowed: true, resetMs: 0 }) }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/otlp/enrich", () => ({ enrichTables: jest.fn(async () => ({ mapped: 0, redacted: 0, priced: 0 })) }));
const mockRetention = {
	settings: { storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, maskPii: true },
};
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: jest.fn(async (tenantId: string) => ({ tenantId, organisationId: "org-1", settings: mockRetention.settings, contentCapture: "metadata_only" })),
}));

import { POST as GUARD_EVENTS } from "@/app/api/guard/events/route";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { connectorDataCollector } from "@/lib/platform/common";
import { sanitizeHostedEvents } from "@/lib/platform/collector/hosted-proxy";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { enrichTables } from "@/lib/platform/otlp/enrich";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { ingestOtlp } from "@/lib/platform/otlp/write";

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
}
(global as any).Response = TestResponse;

const insert = connectorDataCollector as jest.Mock;
const NOTHING = { ...mockRetention.settings };
const RAW_KEY = "sk-proj-" + "Z9y8X7w6V5u4T3s2R1q0".repeat(2);
const TENANT = "cfg-acme";

function rowsWritten(table: string): Record<string, unknown>[] {
	return insert.mock.calls.filter(([args]) => args.table === table).flatMap(([args]) => args.values);
}

const guardDecision = () => ({
	name: COLLECTOR_EVENTS.guardDecision,
	time: "2026-10-01T10:00:00Z",
	attrs: {
		"shield360.guard.event_id": "ev-1",
		"shield360.guard.action": "warned",
		"shield360.guard.kinds": "api_key,email",
		"shield360.guard.findings": JSON.stringify([
			{ kind: "api_key", masked: RAW_KEY, fingerprint: "0123456789abcdef" },
			{ kind: "email", masked: "ana.lima@acme.test" },
		]),
		"shield360.guard.fingerprints": "0123456789abcdef",
		"shield360.guard.subject": `echo ${RAW_KEY}`,
		"shield360.guard.override_reason": "ana.lima@acme.test approved it",
	},
});

beforeEach(() => {
	jest.clearAllMocks();
	insert.mockResolvedValue({ err: null, data: {} });
	mockRetention.settings = { ...NOTHING };
});

describe("guard decisions", () => {
	it("from an SDK app keep only kinds by default: raw secret in, nothing of it out", async () => {
		(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "apiKey", databaseConfigId: TENANT }]);
		const res = (await GUARD_EVENTS(
			new Request("http://x/api/guard/events", { method: "POST", body: JSON.stringify({ events: [guardDecision()] }) })
		)) as unknown as TestResponse;
		expect(res.status).toBe(200);
		const [row] = rowsWritten(COLLECTOR_TABLES.guardEvents);
		expect(JSON.parse(row.findings as string)).toEqual([{ kind: "api_key" }, { kind: "email" }]);
		expect(row.fingerprints).toBe("");
		expect(row.subject).toBe("");
		expect(row.override_reason).toBe("[reason given]");
		expect(row.kinds).toBe("api_key,email");
		expect(JSON.stringify(row)).not.toContain(RAW_KEY);
		expect(JSON.stringify(row)).not.toContain("ana.lima");
	});

	it("from an SDK app keep only type and fingerprint when sensitive values are stored", async () => {
		mockRetention.settings = { ...NOTHING, storeSensitiveValues: true, storeFreeText: true };
		(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "apiKey", databaseConfigId: TENANT }]);
		await GUARD_EVENTS(new Request("http://x/api/guard/events", { method: "POST", body: JSON.stringify({ events: [guardDecision()] }) }));
		const [row] = rowsWritten(COLLECTOR_TABLES.guardEvents);
		expect(JSON.parse(row.findings as string)).toEqual([
			{ kind: "api_key", masked: "[api_key:fp_01234567]", fingerprint: "0123456789abcdef" },
			{ kind: "email", masked: "[email]" },
		]);
		expect(row.override_reason).toBe("[email] approved it");
		expect(JSON.stringify(row)).not.toContain(RAW_KEY);
		expect(JSON.stringify(row)).not.toContain(RAW_KEY.slice(-4));
	});

	it("from a device or anything else reaching ingest, including values on the report's resource", async () => {
		const event = guardDecision();
		const { "shield360.guard.findings": findings, ...rest } = event.attrs;
		await ingestCollectorEvents({
			events: [{ ...event, attrs: rest }],
			resource: { "shield360.guard.findings": findings, "host.name": "laptop" },
			tenantId: TENANT,
			collectorId: "dev-1",
		});
		const [row] = rowsWritten(COLLECTOR_TABLES.guardEvents);
		expect(JSON.parse(row.findings as string)).toEqual([{ kind: "api_key" }, { kind: "email" }]);
	});

	it("from the hosted AI proxy are rebuilt and then held to the same rules", async () => {
		const [clean] = sanitizeHostedEvents([{ ...guardDecision(), attrs: { ...guardDecision().attrs, "shield360.guard.action": "redacted" } }]);
		await ingestCollectorEvents({ events: [clean], tenantId: TENANT, collectorId: "hosted-proxy" });
		const [row] = rowsWritten(COLLECTOR_TABLES.guardEvents);
		expect(JSON.parse(row.findings as string)).toEqual([{ kind: "api_key" }, { kind: "email" }]);
		expect(row.fingerprints).toBe("");
		expect(JSON.stringify(row)).not.toContain(RAW_KEY);
	});
});

describe("ingestOtlp", () => {
	const request = {
		resourceSpans: [
			{
				resource: { attributes: [{ key: "service.name", value: { stringValue: "app" } }] },
				scopeSpans: [
					{
						spans: [
							{
								traceId: "704900d1c622c02006b5cb1a148f7266",
								spanId: "b0c93315858fd778",
								name: "chat",
								startTimeUnixNano: "1790220000000000000",
								endTimeUnixNano: "1790220001000000000",
								attributes: [
									{ key: "gen_ai.request.model", value: { stringValue: "gpt-4o" } },
									{ key: "gen_ai.prompt.0.content", value: { stringValue: "hello there" } },
									{ key: "http.url", value: { stringValue: `https://api.example/?key=${RAW_KEY}` } },
								],
							},
						],
					},
				],
			},
		],
	};
	const bytes = Buffer.from(JSON.stringify(request));

	it("writes no content the tenant does not store", async () => {
		const outcome = await ingestOtlp({ signal: "traces", bytes, contentType: "application/json", databaseConfigId: TENANT });
		expect(outcome.ok).toBe(true);
		const [row] = rowsWritten(OTEL_TABLES.traces);
		expect(row.SpanAttributes).toMatchObject({ "gen_ai.request.model": "gpt-4o" });
		expect(row.SpanAttributes).not.toHaveProperty("gen_ai.prompt.0.content");
	});

	it("fails closed when enrichment fails: content out, secrets scrubbed, the batch still written", async () => {
		mockRetention.settings = { ...NOTHING, storeContent: true };
		(enrichTables as jest.Mock).mockRejectedValueOnce(new Error("price table unreadable"));
		const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
		const outcome = await ingestOtlp({ signal: "traces", bytes, contentType: "application/json", databaseConfigId: TENANT });
		errorSpy.mockRestore();
		expect(outcome.ok).toBe(true);
		const [row] = rowsWritten(OTEL_TABLES.traces);
		// Stored content would have been kept; with enrichment failed it is not.
		expect(row.SpanAttributes).not.toHaveProperty("gen_ai.prompt.0.content");
		expect(JSON.stringify(row)).not.toContain(RAW_KEY);
		expect(row.SpanAttributes).toMatchObject({ "gen_ai.request.model": "gpt-4o" });
	});
});
