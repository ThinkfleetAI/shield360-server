/**
 * @jest-environment node
 *
 * SHIELD: compliance per app — the reads narrowed to one app bind the service
 * name and the window as query parameters (never pasted into the SQL), keep
 * the collector tables' tenant predicate, and turn a missing table into an
 * empty answer rather than an error.
 */
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));

import { dataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import {
	appEvaluationCoverage,
	appEvaluationRuns,
	appModelCalls,
	appViolationCounts,
	appViolationsSql,
	windowParams,
} from "@/lib/platform/governance/app-compliance/queries";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const WINDOW = { start: new Date("2026-10-01T00:00:00.000Z"), end: new Date("2026-10-08T00:00:00.000Z") };
const HOSTILE = "x') OR 1=1 --";
const TENANT = "11111111-2222-3333-4444-555555555555";

beforeEach(() => jest.clearAllMocks());

describe("the app's guard decisions and injection detections", () => {
	it("binds the app's name and the window, and keeps the tenant predicate on both tables", async () => {
		mocked(intelligenceDataCollector).mockResolvedValue({
			data: [
				{ c: "sensitive_data", total: "3", blocked: "1", masked: "2", warned: "0", sent_anyway: "0", not_enforceable: "0", allowed: "0" },
				{ c: "prompt_injection", total: "2", blocked: "0", masked: "0", warned: "2", sent_anyway: "0", not_enforceable: "0", allowed: "0" },
				{ c: "nonsense", total: "9" },
			],
		});
		const counts = await appViolationCounts(TENANT, WINDOW, HOSTILE);
		const [[params, type, tenant]] = mocked(intelligenceDataCollector).mock.calls;
		expect(type).toBe("query");
		expect(tenant).toBe(TENANT);
		expect(params.query_params).toEqual({ ...windowParams(WINDOW), app: HOSTILE });
		expect(params.query).not.toContain(HOSTILE);
		expect(params.query).toContain("{app:String}");
		expect(params.query.match(new RegExp(`database_config_id = '${TENANT}'`, "g"))).toHaveLength(2);
		expect(params.query).toContain("source = 'sdk'");
		expect(counts).toEqual({
			sensitive_data: { total: 3, blocked: 1, masked: 2, warned: 0, sentAnyway: 0, notEnforceable: 0, allowed: 0 },
			prompt_injection: { total: 2, blocked: 0, masked: 0, warned: 2, sentAnyway: 0, notEnforceable: 0, allowed: 0 },
		});
	});

	it("refuses to build a query without a valid tenant", () => {
		expect(() => appViolationsSql("not a tenant'")).toThrow();
	});

	it("reads a missing table as nothing, and throws any other failure", async () => {
		mocked(intelligenceDataCollector).mockResolvedValueOnce({ err: "Code: 60. UNKNOWN_TABLE", data: [] });
		expect(await appViolationCounts(TENANT, WINDOW, "checkout")).toEqual({});
		mocked(intelligenceDataCollector).mockResolvedValueOnce({ err: "connection refused", data: [] });
		await expect(appViolationCounts(TENANT, WINDOW, "checkout")).rejects.toThrow("connection refused");
	});
});

describe("the app's spans", () => {
	it("binds the service name for evaluations, model calls and coverage", async () => {
		mocked(dataCollector)
			.mockResolvedValueOnce({ data: [{ evaluation: "toxicity", runs: "4", flagged: "1" }] })
			.mockResolvedValueOnce({ data: [{ model: "gpt-4o", provider: "openai", calls: "12" }] })
			.mockResolvedValueOnce({ data: [{ spans: "12", evaluated: "4" }] });
		expect(await appEvaluationRuns(TENANT, WINDOW, HOSTILE)).toEqual([{ evaluation: "toxicity", runs: 4, flagged: 1 }]);
		expect(await appModelCalls(TENANT, WINDOW, HOSTILE)).toEqual([{ model: "gpt-4o", provider: "openai", calls: 12 }]);
		expect(await appEvaluationCoverage(TENANT, WINDOW, HOSTILE)).toEqual({ spans: 12, evaluated: 4 });
		for (const [params, , tenant] of mocked(dataCollector).mock.calls) {
			expect(tenant).toBe(TENANT);
			expect(params.query).not.toContain(HOSTILE);
			expect(params.query).toContain("ServiceName = {app:String}");
			expect(params.query_params).toEqual({ ...windowParams(WINDOW), app: HOSTILE });
		}
	});

	it("reads a missing table as nothing", async () => {
		mocked(dataCollector).mockResolvedValue({ err: "Table doesn't exist", data: [] });
		expect(await appEvaluationRuns(TENANT, WINDOW, "a")).toEqual([]);
		expect(await appModelCalls(TENANT, WINDOW, "a")).toEqual([]);
		expect(await appEvaluationCoverage(TENANT, WINDOW, "a")).toEqual({ spans: 0, evaluated: 0 });
	});
});
