/**
 * @jest-environment node
 *
 * SHIELD: scan feedback and scan speed — runInspection reads the newest slice
 * first and stops once it has enough spans, says how many findings are new
 * and how many were already listed, times each phase, and writes credential
 * findings with no character of the value.
 */
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { connectorDataCollector } from "@/lib/platform/common";
import { runInspection, scanSlices } from "@/lib/platform/connectors/inspection/run";
import { listFindings, resetCredentialExcerptScrub } from "@/lib/platform/connectors/inspection/findings";

const collector = connectorDataCollector as unknown as jest.Mock;
const TENANT = "cfg_tenant_a";
const DAY = 86_400_000;
const end = new Date("2026-12-01T12:00:00Z");
const window = { start: new Date(end.getTime() - 30 * DAY), end };

const span = (id: string, text: string) => ({ span_id: id, timestamp: "2026-12-01 11:00:00", service: "app", user_name: "ada", host_name: "mac-1", field_0: text });

type Call = { query?: string; table?: string; values?: Record<string, unknown>[]; query_params?: Record<string, unknown> };
const calls = () => collector.mock.calls.map(([arg]) => arg as Call);

let sliceRows: Record<string, unknown>[][] = [];
let existing: Record<string, unknown>[] = [];

beforeEach(() => {
	jest.clearAllMocks();
	resetCredentialExcerptScrub();
	sliceRows = [];
	existing = [];
	collector.mockImplementation(async (arg: Call) => {
		const q = arg.query || "";
		if (q.includes("FROM otel_traces")) return { data: sliceRows.shift() || [] };
		if (q.includes("SELECT DISTINCT subject_id")) return { data: existing };
		if (q.includes("SELECT count() AS rows")) return { data: [{ rows: 0 }] };
		if (q.includes("GROUP BY entity")) return { data: [] };
		return { data: [] };
	});
});

describe("scanSlices", () => {
	it("splits 30 days into the last day, the rest of the week and the rest, newest first, without overlap", () => {
		const slices = scanSlices(window);
		expect(slices.map((s) => [s.start.toISOString(), s.end.toISOString()])).toEqual([
			[new Date(end.getTime() - DAY).toISOString(), end.toISOString()],
			[new Date(end.getTime() - 7 * DAY).toISOString(), new Date(end.getTime() - DAY).toISOString()],
			[window.start.toISOString(), new Date(end.getTime() - 7 * DAY).toISOString()],
		]);
	});

	it("keeps a short window whole", () => {
		const short = { start: new Date(end.getTime() - 10 * 60_000), end };
		expect(scanSlices(short)).toEqual([short]);
	});
});

describe("runInspection", () => {
	it("stops reading once the newest slice has enough spans", async () => {
		sliceRows = [[span("aaaaaaaaaaaaaaaa", "nothing here"), span("bbbbbbbbbbbbbbbb", "nor here")]];
		const result = await runInspection({ tenantId: TENANT, window, limit: 2 });
		const reads = calls().filter((c) => (c.query || "").includes("FROM otel_traces"));
		expect(reads).toHaveLength(1);
		expect(reads[0].query).toContain("mapContains(SpanAttributes, 'gen_ai.input.messages')");
		expect(result.spansRead).toBe(2);
		expect(result.timings.totalMs).toBeGreaterThanOrEqual(0);
	});

	it("reads older slices only for what the newer ones lacked", async () => {
		sliceRows = [[span("aaaaaaaaaaaaaaaa", "a")], [span("bbbbbbbbbbbbbbbb", "b")], []];
		await runInspection({ tenantId: TENANT, window, limit: 5 });
		const reads = calls().filter((c) => (c.query || "").includes("FROM otel_traces"));
		expect(reads.map((c) => /LIMIT (\d+)/.exec(c.query || "")?.[1])).toEqual(["5", "4", "3"]);
	});

	it("counts new findings apart from ones already listed", async () => {
		const text = "mail ada@example.org and bob@example.org";
		sliceRows = [[span("aaaaaaaaaaaaaaaa", text)]];
		// First run: everything is new.
		const first = await runInspection({ tenantId: TENANT, window, limit: 10 });
		expect(first.findingsWritten).toBe(2);
		expect(first.newFindings).toBe(2);
		expect(first.knownFindings).toBe(0);

		// Second run over the same span: the table already holds both.
		const written = calls().find((c) => c.table === "shield360_inspection_findings")!.values!;
		existing = written.map((v) => ({ subject_id: v.subject_id, field: v.field, start: v.start, match_hash: v.match_hash }));
		sliceRows = [[span("aaaaaaaaaaaaaaaa", text)]];
		const second = await runInspection({ tenantId: TENANT, window, limit: 10 });
		expect(second.newFindings).toBe(0);
		expect(second.knownFindings).toBe(2);
	});

	it("writes credential findings with the kind alone as their excerpt", async () => {
		const secret = ["hunter", "22", "!ct"].join("");
		sliceRows = [[span("aaaaaaaaaaaaaaaa", `my password is ${secret}`)]];
		await runInspection({ tenantId: TENANT, window, limit: 10 });
		const written = calls().find((c) => c.table === "shield360_inspection_findings")!.values!;
		const credential = written.find((v) => v.entity === "credential")!;
		expect(credential.excerpt).toBe("[credential]");
		expect(JSON.stringify(written)).not.toContain(secret.slice(-2) + '"');
		expect(JSON.stringify(written)).not.toContain(secret);
	});

	it("rewrites older credential excerpts that kept edge characters, once", async () => {
		collector.mockImplementation(async (arg: Call) => {
			const q = arg.query || "";
			if (q.includes("FROM otel_traces")) return { data: [span("aaaaaaaaaaaaaaaa", "x@example.org")] };
			if (q.includes("SELECT count() AS rows")) return { data: [{ rows: 3 }] };
			return { data: [] };
		});
		await runInspection({ tenantId: TENANT, window, limit: 10 });
		await runInspection({ tenantId: TENANT, window, limit: 10 });
		const alters = calls().filter((c) => (c.query || "").startsWith("ALTER TABLE shield360_inspection_findings UPDATE excerpt"));
		expect(alters).toHaveLength(1);
		expect(alters[0].query).toContain("entity IN ('credential', 'api_key', 'private_key', 'jwt')");
	});
});

describe("listFindings", () => {
	it("shows older credential rows by kind alone, whatever their stored excerpt", async () => {
		await listFindings(TENANT);
		const query = calls().find((c) => (c.query || "").includes("FROM shield360_inspection_findings FINAL"))!.query!;
		expect(query).toContain("if(entity IN ('credential', 'api_key', 'private_key', 'jwt'), concat('[', entity, ']'), excerpt) AS excerpt");
	});
});
