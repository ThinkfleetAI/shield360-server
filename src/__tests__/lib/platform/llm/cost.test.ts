jest.mock("@/lib/platform/telemetry/trace-rollups/reads", () => ({
	rollupReadsEnabled: jest.fn(() => false),
	aggregateFromRollups: jest.fn(async () => null),
	summaryFromRollups: jest.fn(async () => null),
	costByApplicationFromRollups: jest.fn(async () => null),
}));

jest.mock("@/lib/db-config", () => ({
	getDBConfigByUser: jest.fn(async () => ({ id: "cfg_current" })),
}));

jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({ table: "otel_traces", where: "1 = 1" })),
	queryScopedTracesSql: jest.fn(async () => ({ data: [] })),
}));

jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(),
	OTEL_TRACES_TABLE_NAME: "otel_traces",
}));

jest.mock("@/helpers/server/platform", () => ({
	dateTruncGroupingLogic: jest.fn(() => "hour"),
	getFilterPreviousParams: jest.fn((params) => params),
	getFilterWhereCondition: jest.fn(() => "1 = 1"),
}));

jest.mock("@/helpers/server/trace", () => ({
	getTraceMappingKeyFullPath: jest.fn((key: string) => {
		if (key === "cost") return "gen_ai.usage.cost";
		if (key === "model") return "gen_ai.request.model";
		if (key === "applicationName") return "service.name";
		return key;
	}),
	getTraceMappingKeyFullPaths: jest.fn(() => ["gen_ai.provider.name", "gen_ai.system"]),
}));

jest.mock("@/lib/platform/llm/external", () => ({
	externalTotalCost: jest.fn(async () => null),
	externalAverageCost: jest.fn(async () => null),
	externalCostByApplication: jest.fn(async () => null),
	externalCostByEnvironment: jest.fn(async () => null),
}));

import { dataCollector } from "@/lib/platform/common";
import {
	getAverageCost,
	getCostByApplication,
	getCostByEnvironment,
	getCostByModel,
	getCostByProvider,
	getCostPerTime,
	getTotalCost,
} from "@/lib/platform/llm/cost";
import * as external from "@/lib/platform/llm/external";

const mockedDataCollector = dataCollector as jest.MockedFunction<typeof dataCollector>;
const mockedExternalTotalCost = external.externalTotalCost as jest.MockedFunction<
	typeof external.externalTotalCost
>;
const mockedExternalAverageCost = external.externalAverageCost as jest.MockedFunction<
	typeof external.externalAverageCost
>;
const mockedExternalCostByApplication =
	external.externalCostByApplication as jest.MockedFunction<
		typeof external.externalCostByApplication
	>;
const mockedExternalCostByEnvironment =
	external.externalCostByEnvironment as jest.MockedFunction<
		typeof external.externalCostByEnvironment
	>;

const params = {
	timeLimit: {
		start: new Date("2024-01-01"),
		end: new Date("2024-01-02"),
		type: "custom",
	},
};

describe("llm cost analytics queries", () => {
	beforeEach(() => {
		mockedDataCollector.mockReset();
		mockedDataCollector.mockResolvedValue({ data: [] });
		mockedExternalTotalCost.mockReset().mockResolvedValue(null);
		mockedExternalAverageCost.mockReset().mockResolvedValue(null);
		mockedExternalCostByApplication.mockReset().mockResolvedValue(null);
		mockedExternalCostByEnvironment.mockReset().mockResolvedValue(null);
	});

	it("queries total cost via the built-in ClickHouse path when there is no external source", async () => {
		await getTotalCost(params);
		const query = mockedDataCollector.mock.calls[0][0].query as string;
		expect(query).toContain("total_usage_cost");
		expect(query).toContain("previous_total_usage_cost");
		expect(query).toContain("gen_ai.usage.cost");
	});

	it("returns the external total cost result directly when available", async () => {
		mockedExternalTotalCost.mockResolvedValue({
			err: null,
			data: [{ total_usage_cost: 12, previous_total_usage_cost: 8 }],
		});

		const result = await getTotalCost(params);

		expect(result).toEqual({
			err: null,
			data: [{ total_usage_cost: 12, previous_total_usage_cost: 8 }],
		});
		expect(mockedDataCollector).not.toHaveBeenCalled();
	});

	it("queries average cost via the built-in ClickHouse path when there is no external source", async () => {
		await getAverageCost(params);
		const query = mockedDataCollector.mock.calls[0][0].query as string;
		expect(query).toContain("average_usage_cost");
		expect(query).toContain("previous_average_usage_cost");
	});

	it("returns the external average cost result directly when available", async () => {
		mockedExternalAverageCost.mockResolvedValue({
			err: null,
			data: [{ average_usage_cost: 4 }],
		});

		const result = await getAverageCost(params);

		expect(result).toEqual({ err: null, data: [{ average_usage_cost: 4 }] });
		expect(mockedDataCollector).not.toHaveBeenCalled();
	});

	it("maps the external cost-by-application result to applicationName/cost", async () => {
		mockedExternalCostByApplication.mockResolvedValue({
			err: null,
			data: [{ application: "svc-a", total_cost: 3 }],
		});

		const result = await getCostByApplication(params);

		expect(result).toEqual({
			err: null,
			data: [{ applicationName: "svc-a", cost: 3 }],
		});
		expect(mockedDataCollector).not.toHaveBeenCalled();
	});

	it("defaults to an empty list when the external cost-by-application data is missing", async () => {
		mockedExternalCostByApplication.mockResolvedValue({
			err: "boom",
			data: undefined,
		} as any);

		const result = await getCostByApplication(params);

		expect(result).toEqual({ err: "boom", data: [] });
	});

	it("queries cost by environment via the built-in ClickHouse path when there is no external source", async () => {
		await getCostByEnvironment(params);
		const query = mockedDataCollector.mock.calls[0][0].query as string;
		expect(query).toContain("as environment");
		expect(query).toContain("deployment.environment");
	});

	it("returns the external cost-by-environment result directly when available", async () => {
		mockedExternalCostByEnvironment.mockResolvedValue({
			err: null,
			data: [{ environment: "prod", cost: 9 }],
		});

		const result = await getCostByEnvironment(params);

		expect(result).toEqual({ err: null, data: [{ environment: "prod", cost: 9 }] });
		expect(mockedDataCollector).not.toHaveBeenCalled();
	});

	it("queries cost by application via ServiceName fallbacks", async () => {
		await getCostByApplication(params);
		const query = mockedDataCollector.mock.calls[0][0].query as string;
		expect(query).toContain("AS applicationName");
		expect(query).toContain("ServiceName");
		expect(query).toContain("ResourceAttributes['service.name']");
		expect(query).toContain("SpanAttributes['gen_ai.application_name']");
		expect(query).not.toContain(
			"ResourceAttributes['SpanAttributes.gen_ai.application_name']"
		);
	});

	it("queries cost by provider", async () => {
		await getCostByProvider(params);
		expect(mockedDataCollector).toHaveBeenCalledWith(
			expect.objectContaining({
				query: expect.stringContaining("AS provider"),
			})
		);
		expect(mockedDataCollector.mock.calls[0][0].query).toContain(
			"gen_ai.usage.cost"
		);
	});

	it("queries cost by model", async () => {
		await getCostByModel(params);
		expect(mockedDataCollector).toHaveBeenCalledWith(
			expect.objectContaining({
				query: expect.stringContaining("AS model"),
			})
		);
	});

	it("queries cost per time", async () => {
		await getCostPerTime(params);
		expect(mockedDataCollector).toHaveBeenCalledWith(
			expect.objectContaining({
				query: expect.stringContaining("AS request_time"),
			})
		);
	});
});

describe("cost widgets over the span rollups", () => {
	const rollups = jest.requireMock("@/lib/platform/telemetry/trace-rollups/reads") as {
		rollupReadsEnabled: jest.Mock;
		aggregateFromRollups: jest.Mock;
		summaryFromRollups: jest.Mock;
	};
	const window = { timeLimit: { start: new Date("2026-11-10T12:00:00Z"), end: new Date("2026-11-11T12:00:00Z") } } as any;

	beforeEach(() => {
		mockedDataCollector.mockReset();
		rollups.rollupReadsEnabled.mockReturnValue(true);
		rollups.aggregateFromRollups.mockReset();
		rollups.summaryFromRollups.mockReset();
	});

	afterAll(() => rollups.rollupReadsEnabled.mockReturnValue(false));

	it("answers cost by model from the rollups, most expensive first, without scanning spans", async () => {
		rollups.aggregateFromRollups.mockResolvedValue([
			{ g0: "small", cost: 0.25, spans: 4 },
			{ g0: "large", cost: 7.5, spans: 9 },
		]);

		const result = await getCostByModel(window);

		expect(result).toEqual({ err: null, data: [{ model: "large", cost: 7.5 }, { model: "small", cost: 0.25 }] });
		expect(mockedDataCollector).not.toHaveBeenCalled();
		const [filter, opts] = rollups.aggregateFromRollups.mock.calls[0];
		expect(filter.operationType).toBe("llm");
		expect(opts.groups[0].field).toBe("span:gen_ai.request.model");
	});

	it("falls back to otel_traces when the rollups cannot answer", async () => {
		rollups.aggregateFromRollups.mockResolvedValue(null);
		mockedDataCollector.mockResolvedValue({ err: null, data: [] } as any);

		await getCostByModel(window);

		expect(mockedDataCollector).toHaveBeenCalledTimes(1);
	});

	it("reads total and average for the current and the previous window", async () => {
		rollups.aggregateFromRollups
			.mockResolvedValueOnce([{ cost: 6, spans: 3 }])
			.mockResolvedValueOnce([{ cost: 2, spans: 4 }]);
		expect(await getTotalCost(window)).toEqual({
			err: null,
			data: [{ total_usage_cost: 6, previous_total_usage_cost: 2 }],
		});

		rollups.aggregateFromRollups
			.mockResolvedValueOnce([{ cost: 6, spans: 3 }])
			.mockResolvedValueOnce([{ cost: 0, spans: 0 }]);
		expect(await getAverageCost(window)).toEqual({
			err: null,
			data: [{ average_usage_cost: 2, previous_average_usage_cost: 0 }],
		});
		expect(mockedDataCollector).not.toHaveBeenCalled();
	});

	it("reads cost over time from the rollup buckets, in time order", async () => {
		rollups.summaryFromRollups.mockResolvedValue([
			{ label: "2026/11/11 01:00", cost: 2 },
			{ label: "2026/11/10 23:00", cost: 1 },
		]);

		expect(await getCostPerTime(window)).toEqual({
			err: null,
			data: [
				{ cost: 1, request_time: "2026/11/10 23:00" },
				{ cost: 2, request_time: "2026/11/11 01:00" },
			],
		});
		expect(rollups.summaryFromRollups.mock.calls[0][1].bucket).toBe("hour");
	});

	it("keeps the old query when rollup reads are off", async () => {
		rollups.rollupReadsEnabled.mockReturnValue(false);
		mockedDataCollector.mockResolvedValue({ err: null, data: [] } as any);

		await getCostByProvider(window);

		expect(rollups.aggregateFromRollups).not.toHaveBeenCalled();
		expect(mockedDataCollector).toHaveBeenCalledTimes(1);
	});
});
