/**
 * @jest-environment node
 *
 * SHIELD: security cases — who a case is about stays sealed (a keyed hash per
 * environment and an encrypted name), sampling queries keep to their tenant
 * and rate, content is offered only where the organisation stores it and is
 * redacted, and a detection rule that asks for a case opens one per match.
 */
const mockDb = {
	reviewSamplingPolicy: { findFirst: jest.fn(), updateMany: jest.fn(async () => ({ count: 1 })) },
	reviewItem: { createMany: jest.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length })) },
	detectionGroupState: { findMany: jest.fn(async () => []), upsert: jest.fn(async () => ({})) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockEvaluate = jest.fn();
jest.mock("@/lib/platform/detections/evaluate", () => ({ ...jest.requireActual("@/lib/platform/detections/evaluate"), evaluateDefinition: (...a: unknown[]) => mockEvaluate(...a) }));

import { sealSubject, subjectHash, unsealSubject } from "@/lib/platform/cases/subjects";
import { contentFields, guardRisk, guardSampleSql, interactionsSampleSql, readItemContent, samplePolicy, type SampleReader } from "@/lib/platform/cases/review";
import { runRule, type DetectionRunDeps, type RunRule } from "@/lib/platform/detections/run";
import type { ReviewItemView } from "@/lib/platform/cases/types";

const TENANT = "cmtenant0000000000000001";
const START = new Date("2026-10-13T12:00:00Z");
const END = new Date("2026-10-14T12:00:00Z");

beforeAll(() => {
	process.env.NEXTAUTH_SECRET = "test-only-secret-for-sealing-subjects";
});

describe("subjects", () => {
	it("hashes per environment and type, ignoring case, and never keeps the name in the clear", () => {
		const sealed = sealSubject(TENANT, "person", "Ana Lopez")!;
		expect(sealed.subjectHash).toBe(subjectHash(TENANT, "person", "ana lopez"));
		expect(sealed.subjectHash).not.toBe(subjectHash("cmtenant0000000000000002", "person", "Ana Lopez"));
		expect(sealed.subjectHash).not.toBe(subjectHash(TENANT, "machine", "Ana Lopez"));
		expect(sealed.subjectSealed).not.toContain("Ana");
		expect(unsealSubject(sealed.subjectSealed)).toBe("Ana Lopez");
	});

	it("keeps nobody for an empty name or an unknown type, and reveals nothing it cannot decrypt", () => {
		expect(sealSubject(TENANT, "person", "  ")).toBeNull();
		expect(sealSubject(TENANT, "agent", "bot")).toBeNull();
		expect(unsealSubject("not sealed")).toBeNull();
		expect(unsealSubject(null)).toBeNull();
	});
});

describe("sampling", () => {
	const policy = { ratePerTenThousand: 250, maxPerRun: 20, filters: { category: "sensitive_data", outcome: "sent_anyway" } };

	it("reads guard decisions only for its tenant, at its rate and limit, with its filters escaped", () => {
		const sql = guardSampleSql(TENANT, policy, START, END);
		expect(sql).toContain(`database_config_id = '${TENANT}'`);
		expect(sql).toContain("cityHash64(event_id) % 10000 < 250");
		expect(sql).toContain("LIMIT 20");
		expect(sql).toContain("'sensitive_data'");
		expect(() => guardSampleSql("bad tenant", policy, START, END)).toThrow();
		// A filter that is not a plain value is dropped, never interpolated.
		expect(guardSampleSql(TENANT, { ...policy, filters: { tool: "x' OR 1=1 --" } }, START, END)).not.toContain("OR 1=1");
	});

	it("reads AI spans for interactions, deterministically sampled", () => {
		const sql = interactionsSampleSql({ ratePerTenThousand: 100, maxPerRun: 5, filters: { model: "gpt-4o" } }, START, END);
		expect(sql).toContain("cityHash64(TraceId, SpanId) % 10000 < 100");
		expect(sql).toContain("SpanAttributes['gen_ai.request.model'] = 'gpt-4o'");
		expect(sql).toContain("LIMIT 5");
	});

	it("puts what was sent anyway and credentials first", () => {
		expect(guardRisk("sent_anyway", ["api_key"])).toBe(90);
		expect(guardRisk("allowed", [])).toBe(20);
	});

	it("stores sampled items sealed, with content marked available only where the organization stores it", async () => {
		mockDb.reviewSamplingPolicy.findFirst.mockResolvedValue({
			id: "cpolicy00000000000000001",
			databaseConfigId: TENANT,
			name: "AI",
			enabled: true,
			source: "interactions",
			ratePerTenThousand: 100,
			maxPerRun: 10,
			slaHours: 48,
			filters: {},
			lastRunAt: null,
			nextRunAt: null,
			createdAt: START,
			updatedAt: START,
		});
		const reader: SampleReader = {
			interactions: jest.fn(async () => [{ trace_id: "0af7651916cd43dd8448eb211c80319c", span_id: "b7ad6b7169203331", at: "2026-10-14 10:00:00", model: "gpt-4o", service: "chat", person: "ana", input_tokens: 10, output_tokens: 20 }]),
			guard: jest.fn(async () => []),
			storesContent: jest.fn(async () => false),
		};
		const [err, result] = await samplePolicy(TENANT, "cpolicy00000000000000001", END, reader);
		expect(err).toBeNull();
		expect(result).toEqual({ sampled: 1, created: 1, contentStored: false });
		const row = (mockDb.reviewItem.createMany.mock.calls[0] as unknown as [{ data: Record<string, unknown>[] }])[0].data[0];
		expect(row).toEqual(expect.objectContaining({ ref: "0af7651916cd43dd8448eb211c80319c:b7ad6b7169203331", contentStored: false, dueAt: new Date(END.getTime() + 48 * 3_600_000) }));
		expect(JSON.stringify(row)).not.toContain('"ana"');
		expect(row.subjectHash).toBe(subjectHash(TENANT, "person", "ana"));
	});
});

describe("content", () => {
	const item = (over: Partial<ReviewItemView> = {}) =>
		({ id: "citem", source: "interactions", ref: "0af7651916cd43dd8448eb211c80319c:b7ad6b7169203331", contentStored: true, ...over }) as ReviewItemView;

	it("is read only where it was and still is stored", async () => {
		const reader = { interactions: jest.fn(async () => [{ attributes: { "gen_ai.prompt.0.content": "hello" } }]), storesContent: jest.fn(async () => false) };
		expect(await readItemContent(TENANT, item(), reader)).toEqual({ available: false, reason: "not_stored", fields: [] });
		expect(await readItemContent(TENANT, item({ contentStored: false }), { ...reader, storesContent: jest.fn(async () => true) })).toEqual({ available: false, reason: "not_stored", fields: [] });
		expect(await readItemContent(TENANT, item({ source: "guard_decisions" }), reader)).toEqual({ available: false, reason: "not_interaction", fields: [] });
		expect(reader.interactions).not.toHaveBeenCalled();
	});

	it("shows only content fields, clipped, with credentials redacted", async () => {
		const reader = {
			interactions: jest.fn(async () => [{ attributes: { "gen_ai.prompt.0.content": "use key AKIAABCDEFGHIJKLMNOP please", "http.url": "https://x", "gen_ai.completion.0.content": "ok" } }]),
			storesContent: jest.fn(async () => true),
		};
		const result = await readItemContent(TENANT, item(), reader);
		expect(result.available).toBe(true);
		expect(result.fields.map((f) => f.key)).toEqual(["gen_ai.prompt.0.content", "gen_ai.completion.0.content"]);
		expect(result.fields[0].text).not.toContain("AKIA");
		expect(contentFields({ "gen_ai.prompt": "word ".repeat(2_000) })[0].text.length).toBe(4000);
	});
});

describe("detection rules that open cases", () => {
	const rule: RunRule = {
		id: "crule0000000000000000001",
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: TENANT,
		name: "Credentials pasted into AI",
		kind: "threshold",
		severity: "critical",
		definition: { kind: "threshold", signal: "guard_decisions", filters: [], aggregate: { fn: "count" }, groupBy: "person", comparator: "gte", value: 1, windowMinutes: 60 },
		actions: { alert: true, risk: { enabled: false, category: "data_leakage" }, investigate: false, case: true },
		cooldownMinutes: 0,
		scheduleMinutes: 15,
		version: 1,
		nextRunAt: null,
		templateKey: "insider-credentials-pasted",
	};
	const match = { groupKey: "person:ana", parts: [{ dimension: "person" as const, value: "ana" }], value: 3, count: 3, firstAt: "2026-10-14T11:00:00Z", lastAt: "2026-10-14T11:30:00Z", windowStart: "2026-10-14T11:00:00Z", windowEnd: "2026-10-14T12:00:00Z" };
	const deps = (openCase?: DetectionRunDeps["openCase"]): DetectionRunDeps => ({
		reader: { query: jest.fn(async () => [{ grp: "ana", person: "ana", bucket: 0, value: 3, cnt: 3, first_at: "2026-10-14 11:00:00", last_at: "2026-10-14 11:30:00" }]), events: jest.fn(async () => []), prices: jest.fn(async () => []) } as never,
		emit: jest.fn(async () => undefined),
		risk: jest.fn(async () => undefined),
		clock: () => 0,
		openCase,
	});

	it("opens a case for each match, with who it is about and the template", async () => {
		const openCase = jest.fn(async () => "ccase");
		mockEvaluate.mockResolvedValue({ matches: [match], truncated: false, unavailable: [] });
		await runRule(rule, END, deps(openCase), { alerts: 0 });
		expect(openCase).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT, ruleId: rule.id, templateKey: "insider-credentials-pasted", severity: "critical", subject: { type: "person", value: "ana" }, count: 3 }));
	});

	it("opens none for a rule that does not ask, and a failure to open one never stops the scan", async () => {
		mockEvaluate.mockResolvedValue({ matches: [match], truncated: false, unavailable: [] });
		const openCase = jest.fn(async () => "ccase");
		await runRule({ ...rule, actions: { ...(rule.actions as object), case: false } }, END, deps(openCase), { alerts: 0 });
		expect(openCase).not.toHaveBeenCalled();
		const failing = jest.fn(async () => {
			throw new Error("down");
		});
		await expect(runRule(rule, END, deps(failing), { alerts: 0 })).resolves.toEqual(expect.objectContaining({ fired: 1 }));
	});
});
