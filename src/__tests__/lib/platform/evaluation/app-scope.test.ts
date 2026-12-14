/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));
jest.mock("@/lib/platform/evaluation/config", () => ({ getEvaluationConfig: jest.fn(async () => null) }));

import { dataCollector } from "@/lib/platform/common";
import { evaluationAppScope, getEvaluationApps } from "@/lib/platform/evaluation/analytics";

// SHIELD: security per app — Evaluations narrowed to an app.
describe("evaluationAppScope", () => {
	it("narrows to well-formed app names only", () => {
		expect(evaluationAppScope({ selectedConfig: { serviceNames: ["checkout-api", "x' OR 1=1"] } })).toBe("AND meta['service.name'] IN ('checkout-api')");
		expect(evaluationAppScope({ selectedConfig: { serviceNames: [] } })).toBe("");
		expect(evaluationAppScope({ selectedConfig: undefined })).toBe("");
	});
});

describe("getEvaluationApps", () => {
	it("lists well-formed apps, sorted, for any app", async () => {
		(dataCollector as jest.Mock).mockResolvedValue({ err: null, data: [{ app: "billing" }, { app: "a'b" }, { app: "api" }] });
		const res = await getEvaluationApps({ timeLimit: { start: "2026-10-01", end: "2026-10-08" }, selectedConfig: { serviceNames: ["billing"] } } as never);
		expect(res.data).toEqual(["api", "billing"]);
		expect((dataCollector as jest.Mock).mock.calls[0][0].query).not.toContain("IN ('billing')");
	});
});
