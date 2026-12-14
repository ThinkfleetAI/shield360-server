/**
 * @jest-environment node
 *
 * "Add this subscription": a paid plan the collector reports with no seat on
 * file is suggested pre-filled from the catalog — the plan the tier states,
 * both Max sizes when it does not, a seat on the subscription already on file
 * rather than a twin — and nothing for usage a seat already covers.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { catalogChoices, parseAccept, seatSuggestions, type SuggestionIdentity } from "@/lib/platform/collector/seat-suggestions";
import type { TenantSubscription } from "@/lib/platform/collector/cost";

const at = new Date("2026-10-23T09:00:00Z");
const id = (patch: Partial<SuggestionIdentity>): SuggestionIdentity => ({
	userName: "ana",
	tool: "claude-code",
	authMode: "account",
	planTier: "claude_max",
	rateLimitTier: "default_claude_max_20x",
	lastSeenAt: at,
	...patch,
});
const maxSub = (holders: string[]): TenantSubscription => ({
	id: "s1",
	name: "Claude Max 20x",
	vendor: "anthropic",
	plan: "Claude Max 20x",
	currency: "USD",
	seatCostMonthly: 200,
	seatsPurchased: holders.length,
	matchTools: ["claude-code", "claude-desktop", "claude"],
	matchPlans: ["claude_max"],
	seatUsers: new Set(holders),
});

describe("seatSuggestions", () => {
	it("suggests Claude Max 20x at $200 for the example account", () => {
		expect(seatSuggestions([id({})], [])).toEqual([
			expect.objectContaining({
				userName: "ana",
				vendor: "anthropic",
				action: "add",
				subscriptionId: null,
				choices: [{ planKey: "claude-max-20x", name: "Claude Max 20x", seatCostMonthly: 200 }],
			}),
		]);
	});

	it("offers both Max sizes when the tier does not say which", () => {
		expect(seatSuggestions([id({ rateLimitTier: "" })], [])[0].choices.map((c) => c.planKey)).toEqual(["claude-max-5x", "claude-max-20x"]);
	});

	it("suggests nothing for a person a seat already covers, and a seat on the subscription on file otherwise", () => {
		expect(seatSuggestions([id({})], [maxSub(["ana"])])).toEqual([]);
		expect(seatSuggestions([id({ userName: "bo" })], [maxSub(["ana"])])).toEqual([expect.objectContaining({ userName: "bo", action: "seat", subscriptionId: "s1" })]);
	});

	it("reads ChatGPT and Cursor plans, and skips API keys and free plans", () => {
		const rows = seatSuggestions(
			[
				id({ tool: "codex", planTier: "plus", rateLimitTier: "" }),
				id({ tool: "cursor", planTier: "pro", rateLimitTier: "", userName: "bo" }),
				id({ tool: "cursor", planTier: "free", userName: "cy" }),
				id({ authMode: "api_key", userName: "dee" }),
			],
			[]
		);
		expect(rows.map((r) => [r.userName, r.tool, r.choices[0].name, r.choices[0].seatCostMonthly])).toEqual([
			["ana", "codex", "ChatGPT Plus", 20],
			["bo", "cursor", "Cursor Pro", 20],
		]);
		expect(catalogChoices("claude-code", "claude_enterprise", "")).toBeNull();
	});
});

describe("parseAccept", () => {
	it("refuses anything that is not a person, tool and plan key", () => {
		expect(parseAccept({ userName: "ana", tool: "claude-code", planKey: "claude-max-20x" })).toEqual({ userName: "ana", tool: "claude-code", planKey: "claude-max-20x" });
		expect(parseAccept({ userName: "<x>", tool: "claude-code", planKey: "claude-max-20x" })).toHaveProperty("error");
		expect(parseAccept({ userName: "ana", tool: "vim", planKey: "claude-max-20x" })).toHaveProperty("error");
		expect(parseAccept({ userName: "ana", tool: "codex", planKey: "DROP TABLE" })).toHaveProperty("error");
	});
});
