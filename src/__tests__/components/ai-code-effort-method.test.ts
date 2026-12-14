// SHIELD: the AI code page's rework wording. "100% measured …, the rest at
// 1.5 min per line" contradicted itself, and the hourly rate had no currency.
import { effortMethod, hourlyRate } from "@/components/(playground)/ai-code/effort-method";
import getMessage from "@/constants/messages";

const m = getMessage();

describe("AI code effort wording", () => {
	it("says everything was estimated when nothing was measured", () => {
		expect(effortMethod(null, 0, 1.5)).toBe(m.AI_CODE_EFFORT_NONE_MEASURED(1.5));
		expect(effortMethod(0, 0, 1.5)).toBe(m.AI_CODE_EFFORT_NONE_MEASURED(1.5));
	});

	it("splits measured and estimated when some was measured", () => {
		const text = effortMethod(0.6, 21.84, 1.5);
		expect(text).toBe(m.AI_CODE_EFFORT_MEASURED("60%", "21.8", 1.5));
		expect(text).toContain("the rest estimated at 1.5 min per line");
	});

	it("does not mention a rest when everything was measured", () => {
		expect(effortMethod(1, 36.4, 1.5)).toBe(m.AI_CODE_EFFORT_ALL_MEASURED);
		expect(effortMethod(0.998, 36.4, 1.5)).not.toMatch(/the rest/);
	});

	it("never rounds a measured share down to 0%", () => {
		expect(effortMethod(0.002, 0.1, 1.5)).toMatch(/^1% measured/);
	});

	it("formats the hourly rate as money", () => {
		expect(hourlyRate(95)).toBe("$95");
		expect(hourlyRate(87.5)).toBe("$87.50");
		expect(m.AI_CODE_TILE_COST_HELP(hourlyRate(95))).toBe("at $95 an hour");
	});

	it("states the window on the cost tiles", () => {
		expect(m.AI_CODE_TILE_COST_WINDOW(30)).toBe("Rework cost, last 30 days");
		expect(m.AI_CODE_TILE_EFFORT_WINDOW(30)).toBe("Rework effort, last 30 days");
	});
});
