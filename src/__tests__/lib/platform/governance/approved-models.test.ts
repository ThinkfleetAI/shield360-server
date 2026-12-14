/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	connectorDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import {
	ApprovedModelsPolicy,
	isApproved,
	MAX_ENTRIES,
	parseApprovedModelsPolicy,
	unapprovedFrom,
	unapprovedUse,
	UseEvidence,
} from "@/lib/platform/governance/approved-models";

const read = intelligenceDataCollector as jest.Mock;
const window = { start: new Date("2026-09-20T00:00:00Z"), end: new Date("2026-09-27T00:00:00Z") };

const policy = (overrides: Partial<ApprovedModelsPolicy> = {}): ApprovedModelsPolicy => ({
	enabled: true,
	providers: ["anthropic", "openai"],
	models: [],
	...overrides,
});

describe("parsing an update", () => {
	it("normalizes provider names the way the rest of the platform names vendors", () => {
		const [err, parsed] = parseApprovedModelsPolicy({
			enabled: true,
			providers: [" Anthropic ", "Claude", "OpenAI", "Google Gemini"],
			models: ["Claude-*", "claude-*"],
		});
		expect(err).toBeNull();
		// Aliases collapse, and duplicates go.
		expect(parsed).toEqual({ enabled: true, providers: ["anthropic", "openai", "google"], models: ["claude-*"] });
	});

	it("refuses what is not a policy", () => {
		expect(parseApprovedModelsPolicy(null)[0]).toBeTruthy();
		expect(parseApprovedModelsPolicy([])[0]).toBeTruthy();
		expect(parseApprovedModelsPolicy({ enabled: "yes", providers: [] })[0]).toBeTruthy();
		expect(parseApprovedModelsPolicy({ enabled: true, providers: "openai" })[0]).toBeTruthy();
	});

	it("refuses names that are not names", () => {
		expect(parseApprovedModelsPolicy({ enabled: true, providers: ["open'ai"] })[0]).toMatch(/not a provider/);
		expect(parseApprovedModelsPolicy({ enabled: true, providers: ["openai"], models: ["gpt 5"] })[0]).toMatch(/not a model/);
		expect(parseApprovedModelsPolicy({ enabled: true, providers: ["openai"], models: [42] })[0]).toMatch(/not a model/);
	});

	it("caps each list", () => {
		const many = Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => `vendor${i}`);
		expect(parseApprovedModelsPolicy({ enabled: false, providers: many })[0]).toMatch(/at most/);
	});

	it("will not turn the check on with nothing approved, which would flag everything", () => {
		expect(parseApprovedModelsPolicy({ enabled: true, providers: [] })[0]).toMatch(/at least one provider/);
		expect(parseApprovedModelsPolicy({ enabled: false, providers: [] })).toEqual([null, { enabled: false, providers: [], models: [] }]);
	});
});

describe("whether a use is approved", () => {
	it("approves everything while the check is off", () => {
		expect(isApproved(policy({ enabled: false }), "deepseek", "deepseek-r1")).toBe(true);
	});

	it("approves a whole provider when no models are listed", () => {
		expect(isApproved(policy(), "anthropic", "claude-opus-5")).toBe(true);
		expect(isApproved(policy(), "Claude")).toBe(true);
		expect(isApproved(policy(), "deepseek", "deepseek-r1")).toBe(false);
	});

	it("approves only listed models once any are listed, with * as a wildcard", () => {
		const listed = policy({ models: ["claude-*", "gpt-5"] });
		expect(isApproved(listed, "anthropic", "claude-sonnet-5")).toBe(true);
		expect(isApproved(listed, "openai", "GPT-5")).toBe(true);
		expect(isApproved(listed, "openai", "gpt-5-mini")).toBe(false);
		// An approved model from a provider that is not approved is still not approved.
		expect(isApproved(listed, "cursor", "claude-sonnet-5")).toBe(false);
	});

	it("matches a model named with its provider's prefix", () => {
		expect(isApproved(policy({ models: ["claude-*"] }), "anthropic", "anthropic/claude-opus-5")).toBe(true);
	});

	it("treats a pattern's other characters literally", () => {
		const dotted = policy({ models: ["gpt-4.1"] });
		expect(isApproved(dotted, "openai", "gpt-4.1")).toBe(true);
		expect(isApproved(dotted, "openai", "gpt-4x1")).toBe(false);
	});

	it("decides on the provider alone when the evidence names no model", () => {
		expect(isApproved(policy({ models: ["claude-*"] }), "anthropic", "")).toBe(true);
	});
});

describe("grouping use outside the policy", () => {
	const use = (overrides: Partial<UseEvidence>): UseEvidence => ({
		kind: "usage",
		name: "claude-code",
		vendor: "anthropic",
		model: "claude-opus-5",
		user: "ana",
		host: "ana-mbp",
		responses: 1,
		tokens: 100,
		first: "2026-09-21 10:00:00.000",
		last: "2026-09-21 10:00:00.000",
		...overrides,
	});

	it("reports nothing while the check is off", () => {
		expect(unapprovedFrom(policy({ enabled: false }), [use({ vendor: "deepseek" })])).toEqual({
			enabled: false,
			items: [],
			summary: { items: 0, people: 0, machines: 0 },
		});
	});

	it("groups by tool and model, says why, and counts people and machines", () => {
		const report = unapprovedFrom(policy({ models: ["claude-sonnet-*"] }), [
			use({}),
			use({ user: "ben", host: "ben-pc", last: "2026-09-25 09:00:00.000" }),
			use({ model: "claude-sonnet-5" }),
			use({ kind: "network", name: "python3", vendor: "deepseek", model: "", responses: 0, tokens: 0 }),
		]);
		expect(report.summary).toEqual({ items: 2, people: 2, machines: 2 });
		expect(report.items[0]).toMatchObject({
			name: "claude-code",
			model: "claude-opus-5",
			reason: "model",
			people: ["ana", "ben"],
			machines: ["ana-mbp", "ben-pc"],
			responses: 2,
			tokens: 200,
			lastSeen: "2026-09-25 09:00:00.000",
		});
		expect(report.items[1]).toMatchObject({ kind: "network", vendor: "deepseek", reason: "provider" });
	});
});

describe("reading what the machines reported", () => {
	const TENANT = "db-1";

	beforeEach(() => {
		read.mockReset();
		read.mockImplementation(async ({ query }: { query: string }) => {
			// SHIELD: the approved-models check's own decisions.
			if (query.includes("guard_name = 'approved-models'")) {
				return { data: [{ client: "chatgpt.com", model: "deepseek-chat", user_name: "cleo", host_name: "cleo-mbp", responses: 4, first: "a", last: "b" }] };
			}
			if (query.includes("shield360_collector_usage")) {
				return { data: [{ tool: "cursor", model: "claude-sonnet-5", user_name: "ana", host_name: "ana-mbp", responses: 3, tokens: 900, first: "a", last: "b" }] };
			}
			return {
				data: [
					{ provider: "deepseek", process: "python3", user_name: "ben", host_name: "ben-pc", has_key: 1, first: "a", last: "b" },
					// A browser's visit is the web list's, not a direct connection.
					{ provider: "deepseek", process: "Google Chrome Helper", user_name: "ben", host_name: "ben-pc", has_key: 0, first: "a", last: "b" },
					// An address Google shares with everything proves nothing without a key.
					{ provider: "google", process: "Slack", user_name: "ben", host_name: "ben-pc", has_key: 0, first: "a", last: "b" },
				],
			};
		});
	});

	it("does not query anything while the check is off", async () => {
		await unapprovedUse(TENANT, window, policy({ enabled: false }));
		expect(read).not.toHaveBeenCalled();
	});

	it("scopes every query to the tenant", async () => {
		await unapprovedUse(TENANT, window, policy());
		expect(read).toHaveBeenCalledTimes(3);
		for (const [{ query }] of read.mock.calls) expect(query).toContain(tenantPredicate(TENANT));
	});

	it("names the tool as the provider, and leaves out browsers and unproven addresses", async () => {
		const report = await unapprovedUse(TENANT, window, policy());
		expect(report.items.map((i) => [i.kind, i.name, i.vendor, i.reason])).toEqual([
			["usage", "cursor", "cursor", "provider"],
			// SHIELD: what the approved-models check stopped or warned about counts too, so the panel agrees with the inbox.
			["guard", "chatgpt.com", "deepseek", "provider"],
			["network", "python3", "deepseek", "provider"],
		]);
	});
});

describe("who used it, by name", () => {
	const TENANT = "db-1";
	const { dataCollector } = jest.requireMock("@/lib/platform/common") as { dataCollector: jest.Mock };

	beforeEach(() => {
		read.mockReset();
		read.mockImplementation(async ({ query }: { query: string }) =>
			query.includes("guard_name = 'approved-models'")
				? { data: [{ client: "openrouter", model: "deepseek-chat", user_name: "cleo.ashdown", host_name: "NWD-MBP-004", responses: 4, first: "a", last: "b" }] }
				: { data: [] }
		);
		dataCollector.mockReset();
	});

	it("gives each person's directory display name, read for the tenant", async () => {
		dataCollector.mockResolvedValue({
			data: [
				{ user_name: "cleo.ashdown", department: "Engineering", display_name: "Cleo Ashdown" },
				{ user_name: "someone.else", department: "", display_name: "Someone Else" },
			],
		});
		const report = await unapprovedUse(TENANT, window, policy());
		expect(report.items[0].people).toEqual(["cleo.ashdown"]);
		expect(report.names).toEqual({ "cleo.ashdown": "Cleo Ashdown" });
		expect(dataCollector.mock.calls[0][0].query).toContain(tenantPredicate(TENANT));
	});

	it("still reports, by user name, when the directory cannot be read", async () => {
		dataCollector.mockRejectedValue(new Error("down"));
		const report = await unapprovedUse(TENANT, window, policy());
		expect(report.items).toHaveLength(1);
		expect(report.names).toEqual({});
	});
});
