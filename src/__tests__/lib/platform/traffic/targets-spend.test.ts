import { TRAFFIC_COST_SQL, TRAFFIC_INPUT_TOKENS_SQL, TRAFFIC_OUTPUT_TOKENS_SQL } from "@/lib/platform/traffic/targets";

describe("traffic spend SQL", () => {
	it("reads spend from turns, not from a coding-agent session summary that repeats them", () => {
		for (const sql of [TRAFFIC_COST_SQL, TRAFFIC_INPUT_TOKENS_SQL, TRAFFIC_OUTPUT_TOKENS_SQL]) {
			expect(sql).toMatch(/^if\(SpanAttributes\['coding_agent\.session\.outcome'\] = '', .+, 0\)$/);
		}
	});
});
