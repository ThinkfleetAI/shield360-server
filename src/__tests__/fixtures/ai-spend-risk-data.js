// The AI spend & risk report's data for one month, every section filled, for
// the builder's and the routes' tests. A .js file so jest's testMatch does not
// treat it as a suite.

const { monthPeriod } = require("@/lib/reports/ai-spend-risk/period");

function reportFixture(overrides = {}) {
	return {
		organisationName: "Acme Ltd",
		environmentName: "Acme / production",
		period: monthPeriod("2026-10", "Europe/London"),
		generatedAt: new Date("2026-11-02T06:43:00Z"),
		currency: "USD",
		spend: {
			total: 12500,
			previousTotal: 9000,
			estimated: 1500,
			billedShare: 0.88,
			parts: [
				{ key: "seats", amount: 6000, basis: "contract" },
				{ key: "api", amount: 5000, basis: "invoice" },
				{ key: "estimated", amount: 1500, basis: "estimate" },
			],
			byVendor: [{ label: "Anthropic", amount: 7000 }, { label: "OpenAI", amount: 5500 }],
			byTool: [{ label: "Claude Code", amount: 8000, responses: 40000 }, { label: "Cursor", amount: 4500, responses: 22000 }],
			byModel: [{ label: "claude-sonnet-4", amount: 9000, responses: 50000 }],
			byTeam: [{ label: "Engineering", amount: 11000 }, { label: "Not in the directory", amount: 1500 }],
			topSpenders: [
				{ key: "ana.lopez", department: "Engineering", amount: 3000, responses: 9000 },
				{ key: "bo.chen", department: "", amount: 2000, responses: 5000 },
			],
			people: 42,
			unpricedResponses: 12,
		},
		reconciliation: {
			connected: true,
			api: { actual: 5000, estimate: 4000, variance: 1000, variancePct: 0.2 },
			byVendor: [{ label: "OpenAI", actual: 5000, estimate: 4000, variance: 1000, variancePct: 0.2 }],
			reasons: { unseenKeySpend: 600, unseenKeys: 2, unkeyedSpend: 0, unpricedResponses: 12, untrackedValue: 0, unknownKeys: 0 },
		},
		seats: {
			products: [{ product: "ChatGPT Team", assigned: 30, active30: 22, idle: 8, unknown: 0, monthlyCost: 900 }],
			idleSeats: 8,
			idleMonthlyCost: 240,
			unassignedSeatCost: 120,
		},
		tools: {
			policyEnabled: true,
			total: 60,
			active: 41,
			byType: { tool: 20 },
			notApproved: 3,
			unreviewed: 5,
			rejectedInUse: 1,
			highRisk: 2,
			unapproved: [{ name: "DeepSeek Chat", type: "tool", vendor: "DeepSeek", status: "rejected", people: 4 }],
			shadow: [{ name: "Perplexity", vendor: "Perplexity", people: 6, value: 75 }],
		},
		accounts: { total: 50, company: 40, personal: 7, otherOrg: 1, unknown: 2, riskPeople: 6, riskMachines: 7, byTool: [{ tool: "ChatGPT", personal: 7, otherOrg: 1 }] },
		dataProtection: { events: 31, blocked: 10, redacted: 15, warned: 4, warnedSent: 2, people: 9, byKind: [{ kind: "api_key", events: 20, blocked: 10 }] },
		injection: { events: 3, blocked: 2, warned: 1, unenforced: 1, byCategory: [{ category: "instruction_override", events: 3, blocked: 2 }] },
		budgets: [
			{ name: "Engineering AI", scopeType: "team", period: "monthly", amount: 10000, spent: 11000, forecast: 12000, status: "over" },
			{ name: "Ana Lopez's agents", scopeType: "person", period: "monthly", amount: 500, spent: 300, forecast: 450, status: "on_track" },
		],
		coverage: { machines: { enrolled: 40, reporting: 37 }, browsers: { enrolled: 35, reporting: 30 }, proxies: { enrolled: 0, reporting: 0 }, silent: 2, stale: 3, guardOn: false },
		narrative: { text: "Spend rose with Claude Code adoption in Engineering.", writtenAt: "2026-10-27T08:00:00.000Z" },
		...overrides,
	};
}

module.exports = { reportFixture };
