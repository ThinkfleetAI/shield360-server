/**
 * @jest-environment node
 *
 * SHIELD: net value of AI code — nothing until minutes per written line is
 * set, no money until an hourly rate is, AI cost only from the repositories
 * AI code tracks, and the setting stored and read as unset when blank.
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));

import { aiCodeNetValue, type NetValueInput } from "@/lib/platform/ai-code/net-value";
import { normaliseAiCodeSettings } from "@/lib/platform/ai-code/settings";

const input = (over: Partial<NetValueInput> = {}): NetValueInput => ({
	settings: { hourlyRate: 100, minutesPerWrittenLine: 2 },
	summary: {
		aiLinesWritten: 600,
		reworkHours: 5,
		measuredShare: 0.25,
		repos: [
			{ repoKey: "github.com/acme/shop", aiLinesWritten: 450, reworkHours: 3 },
			{ repoKey: "github.com/acme/api", aiLinesWritten: 150, reworkHours: 2 },
		],
	},
	spend: [
		{ repository: "https://github.com/Acme/shop.git", withSubscriptions: 300, withoutSubscriptions: 900 },
		{ repository: "git@github.com:acme/api.git", withSubscriptions: 100, withoutSubscriptions: 100 },
		{ repository: "https://github.com/acme/untracked", withSubscriptions: 999, withoutSubscriptions: 999 },
	],
	...over,
});

describe("aiCodeNetValue", () => {
	it("hours to write minus rework, at the rate, minus the AI cost of the same repositories", () => {
		const v = aiCodeNetValue(input());
		// 600 lines × 2 min = 20 h; − 5 h rework = 15 h; × $100 = $1,500; − $400 = $1,100.
		expect(v.hoursToWrite).toBe(20);
		expect(v.hoursSaved).toBe(15);
		expect(v.value).toBe(1500);
		expect(v.aiCost).toBe(400);
		expect(v.aiCostListPrice).toBe(1000);
		expect(v.net).toBe(1100);
		expect(v.configured).toBe(true);
		expect(v.reworkMeasuredShare).toBe(0.25);
	});

	it("does the same per repository", () => {
		const v = aiCodeNetValue(input());
		const shop = v.repos.find((r) => r.repoKey === "github.com/acme/shop")!;
		expect([shop.hoursToWrite, shop.hoursSaved, shop.value, shop.aiCost, shop.net]).toEqual([15, 12, 1200, 300, 900]);
	});

	it("assumes nothing until minutes per written line is set", () => {
		const v = aiCodeNetValue(input({ settings: { hourlyRate: 100, minutesPerWrittenLine: null } }));
		expect(v.configured).toBe(false);
		expect([v.hoursToWrite, v.hoursSaved, v.value, v.net]).toEqual([null, null, null, null]);
		expect(v.aiCost).toBe(400);
	});

	it("shows hours but no money without an hourly rate", () => {
		const v = aiCodeNetValue(input({ settings: { hourlyRate: 0, minutesPerWrittenLine: 2 } }));
		expect(v.hoursSaved).toBe(15);
		expect(v.value).toBeNull();
		expect(v.net).toBeNull();
	});

	it("says why the AI cost is missing", () => {
		expect(aiCodeNetValue(input({ spend: "no_access" })).aiCostState).toBe("no_access");
		const unreadable = aiCodeNetValue(input({ spend: null }));
		expect(unreadable.aiCostState).toBe("unavailable");
		expect(unreadable.aiCost).toBeNull();
		expect(unreadable.net).toBeNull();
	});
});

describe("minutes per written line setting", () => {
	it("is unset when blank or out of range, and kept to a tenth otherwise", () => {
		expect(normaliseAiCodeSettings({}).minutesPerWrittenLine).toBeNull();
		expect(normaliseAiCodeSettings({ minutesPerWrittenLine: "" }).minutesPerWrittenLine).toBeNull();
		expect(normaliseAiCodeSettings({ minutesPerWrittenLine: null }).minutesPerWrittenLine).toBeNull();
		expect(normaliseAiCodeSettings({ minutesPerWrittenLine: 9999 }).minutesPerWrittenLine).toBeNull();
		expect(normaliseAiCodeSettings({ minutesPerWrittenLine: "1.26" }).minutesPerWrittenLine).toBe(1.3);
		expect(normaliseAiCodeSettings({ minutesPerWrittenLine: 0 }).minutesPerWrittenLine).toBe(0);
	});
});
