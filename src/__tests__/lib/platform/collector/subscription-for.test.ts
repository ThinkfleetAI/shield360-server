/**
 * @jest-environment node
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { subscription: { findMany: jest.fn() } } }));
jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
	intelligenceDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));

import { subscriptionFor, subscriptionsMatching, type TenantSubscription } from "@/lib/platform/collector/cost";

const seat = (over: Partial<TenantSubscription>): TenantSubscription => ({
	id: "s",
	name: "seat",
	vendor: "openai",
	plan: "ChatGPT Plus",
	currency: "USD",
	seatCostMonthly: 20,
	seatsPurchased: 1,
	matchTools: [],
	matchPlans: [],
	seatUsers: new Set(["ryanrader"]),
	...over,
});

describe("subscriptionFor", () => {
	it("covers every tool the vendor sells when no tool list is given, and nothing of another vendor's", () => {
		const chatgpt = seat({});
		expect(subscriptionFor({ tool: "codex", plan: "chatgpt", user_name: "ryanrader" }, [chatgpt])).toBe(chatgpt);
		expect(subscriptionFor({ tool: "chatgpt", plan: "", user_name: "RyanRader" }, [chatgpt])).toBe(chatgpt);
		expect(subscriptionFor({ tool: "claude-code", plan: "claude_max", user_name: "ryanrader" }, [chatgpt])).toBeNull();
	});

	it("takes the vendor as typed, not as spelled", () => {
		const typed = seat({ vendor: "Open AI" });
		expect(subscriptionFor({ tool: "codex", plan: "chatgpt", user_name: "ryanrader" }, [typed])).toBe(typed);
	});

	it("still honors an explicit tool list and plan list from the catalog", () => {
		const max = seat({ vendor: "anthropic", matchTools: ["claude-code", "claude-desktop"], matchPlans: ["claude_max"] });
		expect(subscriptionFor({ tool: "claude-code", plan: "claude_max", user_name: "ryanrader" }, [max])).toBe(max);
		expect(subscriptionFor({ tool: "claude-code", plan: "claude_pro", user_name: "ryanrader" }, [max])).toBeNull();
		expect(subscriptionFor({ tool: "claude", plan: "claude_max", user_name: "ryanrader" }, [max])).toBeNull();
	});

	it("lets an 'other' vendor with no tool list cover anything, as before", () => {
		const other = seat({ vendor: "other" });
		expect(subscriptionFor({ tool: "some-tool", plan: "", user_name: "ryanrader" }, [other])).toBe(other);
	});

	it("never matches someone without a seat", () => {
		expect(subscriptionFor({ tool: "codex", plan: "chatgpt", user_name: "bo" }, [seat({})])).toBeNull();
	});
});

// SHIELD: the same match without the seat, so "no subscription on record" and
// "on record, but no seat" are told apart.
describe("subscriptionsMatching", () => {
	const team = seat({ id: "team", name: "ChatGPT Team", plan: "team", matchTools: ["chatgpt", "chatgpt-desktop"], matchPlans: ["team"] });

	it("finds the vendor's subscription for the tool and plan whether or not the person holds a seat", () => {
		expect(subscriptionsMatching({ tool: "chatgpt-desktop", plan: "team" }, [team])).toEqual([team]);
		expect(subscriptionFor({ tool: "chatgpt-desktop", plan: "team", user_name: "bo" }, [team])).toBeNull();
		expect(subscriptionFor({ tool: "chatgpt-desktop", plan: "team", user_name: "ryanrader" }, [team])).toBe(team);
	});

	it("finds nothing for another plan tier or another vendor's tool", () => {
		expect(subscriptionsMatching({ tool: "chatgpt-desktop", plan: "plus" }, [team])).toEqual([]);
		expect(subscriptionsMatching({ tool: "claude-desktop", plan: "team" }, [team])).toEqual([]);
	});
});
