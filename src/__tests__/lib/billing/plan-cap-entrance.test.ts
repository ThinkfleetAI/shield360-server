/**
 * @jest-environment node
 *
 * SHIELD: four-pillar billing — the ingest entrance applies the Free plan's
 * cap the gate hands it (dropping and counting past it) and changes nothing
 * when there is none (a paid plan, self-hosted).
 */
const mockPlanCap = jest.fn();
jest.mock("@/lib/billing/plan-caps", () => ({ ingestPlanCap: (...a: unknown[]) => mockPlanCap(...a) }));
const mockRecord = jest.fn();
jest.mock("@/lib/ingest-controls/store", () => ({
	controlsFor: async () => null,
	capUsageReader: async () => () => 0,
	recordOutcome: (...a: unknown[]) => mockRecord(...a),
	alertCaps: async () => undefined,
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { applyIngestControls } from "@/lib/ingest-controls/ingest";

const request = () => ({
	resourceSpans: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] }, scopeSpans: [{ spans: Array.from({ length: 5 }, (_, i) => ({ traceId: `t${i}` })) }] }],
});

beforeEach(() => jest.clearAllMocks());

it("drops past the Free allowance, counts it, and settles the gate", async () => {
	const settle = jest.fn(async () => undefined);
	mockPlanCap.mockResolvedValue({ cap: { limit: 3, unit: "records", used: 1 }, settle });
	const body = request();
	await applyIngestControls("cfg-1", "traces", body);
	expect(body.resourceSpans[0].scopeSpans[0].spans).toHaveLength(2);
	expect(mockRecord.mock.calls[0][1].usage.get("api")).toMatchObject({ received: 5, kept: 2, capped: 3 });
	expect(settle).toHaveBeenCalledWith(expect.objectContaining({ planKept: 2, planCapped: 3 }));
});

it("keeps everything when no plan cap applies (paid plans, self-hosted)", async () => {
	mockPlanCap.mockResolvedValue(null);
	const body = request();
	await applyIngestControls("cfg-1", "traces", body);
	expect(body.resourceSpans[0].scopeSpans[0].spans).toHaveLength(5);
	expect(mockRecord.mock.calls[0][1].usage.get("api")).toMatchObject({ kept: 5, capped: 0 });
});
