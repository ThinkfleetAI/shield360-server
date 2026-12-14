/**
 * @jest-environment node
 *
 * SHIELD: chargeback allocation. Whatever the mappings and rules, cost
 * centres plus unallocated equal the ledgers' total to the cent; every line
 * says how it was placed; estimates are carried pro rata and never charged in
 * chargeback mode; a key bill is never counted twice; a negative pool is an
 * adjustment, not a credit.
 */
import { allocate, chargeOf, splitByWeights, type AllocationInput, type LedgerInput } from "@/lib/platform/finance/chargeback/allocate";
import type { FinanceLedger } from "@/lib/platform/finance/ledger";

function ledger(patch: Partial<FinanceLedger> = {}): FinanceLedger {
	return {
		window: { start: "2026-09-01T00:00:00.000Z", end: "2026-10-01T00:00:00.000Z", zone: "UTC" },
		currency: "USD",
		otherCurrencies: [],
		total: 1000,
		previousTotal: null,
		estimated: 100,
		billedShare: 0.9,
		parts: [],
		excluded: [],
		planValue: { covered: 0, untracked: 0, seatCost: 0 },
		waste: { unassignedSeatCost: 0, idleSeats: 0, idleSeatMonthlyCost: 0 },
		byVendor: [],
		byDepartment: [
			{ key: "Engineering", label: "Engineering", amount: 500, estimated: 0 },
			{ key: "Sales", label: "Sales", amount: 200, estimated: 0 },
		],
		byPerson: [],
		byKey: [{ key: "key_ci", label: "CI · OpenAI", amount: 120, estimated: 0 }],
		byApplication: [],
		byCustomer: [],
		unattributed: 300,
		freshness: { lastBillDay: "2026-09-30", unpricedResponses: 0, unpricedModels: [] },
		checks: { partsSumToTotal: true, vendorsSumToTotal: true, peopleSumToTotal: true, seatsMatchReport: true, applicationsMatchUsage: true, customersMatchApplications: true },
		...patch,
	};
}

const L = (patch: Partial<FinanceLedger> = {}, extra: Partial<LedgerInput> = {}): LedgerInput => ({ tenantId: "cfg_a", projectId: "proj_a", projectName: "A", environment: "production", ledger: ledger(patch), ...extra });
const CENTRES = [
	{ id: "cc_eng", name: "Engineering", code: "CC-1" },
	{ id: "cc_sales", name: "Sales", code: "CC-2" },
	{ id: "cc_it", name: "IT", code: "CC-3" },
];
const base = (patch: Partial<AllocationInput> = {}): AllocationInput => ({ ledgers: [L()], costCentres: CENTRES, mappings: [], rules: [], ...patch });
const sumOf = (r: ReturnType<typeof allocate>) => Math.round((r.allocated + r.unallocated) * 100) / 100;

describe("allocate", () => {
	it("with nothing mapped, everything is unallocated and still adds up", () => {
		const r = allocate(base());
		expect(r).toEqual(expect.objectContaining({ total: 1000, allocated: 0, unallocated: 1000 }));
		expect(r.checks.reconciles).toBe(true);
		expect(r.unallocatedLines.every((l) => l.how.length > 0)).toBe(true);
	});

	it("places department rows by department or team, else by project", () => {
		const r = allocate(
			base({
				mappings: [
					{ kind: "department", value: "engineering", costCentreId: "cc_eng" },
					{ kind: "team", value: "Sales", costCentreId: "cc_sales" },
					{ kind: "project", value: "proj_a", costCentreId: "cc_it" },
				],
			})
		);
		const by = Object.fromEntries(r.costCentres.map((c) => [c.id, c.amount]));
		expect(by).toEqual({ cc_eng: 500, cc_sales: 200, cc_it: 300 });
		expect(r.unallocated).toBe(0);
		expect(sumOf(r)).toBe(1000);
		const it = r.costCentres.find((c) => c.id === "cc_it")!;
		expect(it.lines[0].how).toMatch(/follows its project/);
	});

	it("takes a mapped key's bill from the shared part only, capped at what the part holds", () => {
		const r = allocate(base({ mappings: [{ kind: "api_key", value: "key_ci", costCentreId: "cc_it" }] }));
		expect(r.costCentres.find((c) => c.id === "cc_it")!.amount).toBe(120);
		expect(r.unallocated).toBe(880);
		const capped = allocate(base({ ledgers: [L({ unattributed: 50, byDepartment: [{ key: "Engineering", label: "Engineering", amount: 950, estimated: 0 }] })], mappings: [{ kind: "api_key", value: "key_ci", costCentreId: "cc_it" }] }));
		expect(capped.costCentres.find((c) => c.id === "cc_it")!.amount).toBe(50);
		expect(capped.notes.join(" ")).toMatch(/already inside the department figures/);
		expect(sumOf(capped)).toBe(1000);
	});

	it("splits the shared part evenly, by usage, or by fixed percentages leaving the rest unallocated", () => {
		const mappings = [
			{ kind: "department" as const, value: "Engineering", costCentreId: "cc_eng" },
			{ kind: "department" as const, value: "Sales", costCentreId: "cc_sales" },
		];
		const targets = [{ costCentreId: "cc_eng", percent: null }, { costCentreId: "cc_sales", percent: null }];
		const even = allocate(base({ mappings, rules: [{ id: "r1", name: "Even", projectId: null, method: "even", targets, enabled: true }] }));
		expect(Object.fromEntries(even.costCentres.map((c) => [c.id, c.amount]))).toEqual({ cc_eng: 650, cc_sales: 350, cc_it: 0 });

		const usage = allocate(base({ mappings, rules: [{ id: "r1", name: "Usage", projectId: null, method: "usage", targets, enabled: true }] }));
		// 500:200 of 300 → 214.29 and 85.71
		expect(Object.fromEntries(usage.costCentres.map((c) => [c.id, c.amount]))).toEqual({ cc_eng: 714.29, cc_sales: 285.71, cc_it: 0 });
		expect(sumOf(usage)).toBe(1000);

		const fixed = allocate(
			base({ mappings, rules: [{ id: "r1", name: "Fixed", projectId: null, method: "fixed", targets: [{ costCentreId: "cc_eng", percent: 50 }, { costCentreId: "cc_it", percent: 30 }], enabled: true }] })
		);
		expect(Object.fromEntries(fixed.costCentres.map((c) => [c.id, c.amount]))).toEqual({ cc_eng: 650, cc_sales: 200, cc_it: 90 });
		expect(fixed.unallocated).toBe(60);
		expect(fixed.unallocatedLines[0].how).toMatch(/20%/);
	});

	it("a project's own rule comes before the rule for all projects, and a disabled rule is ignored", () => {
		const rules = [
			{ id: "all", name: "All", projectId: null, method: "even" as const, targets: [{ costCentreId: "cc_sales", percent: null }], enabled: true },
			{ id: "mine", name: "Mine", projectId: "proj_a", method: "even" as const, targets: [{ costCentreId: "cc_it", percent: null }], enabled: true },
		];
		expect(allocate(base({ rules })).costCentres.find((c) => c.id === "cc_it")!.amount).toBe(300);
		expect(allocate(base({ rules: [{ ...rules[1], enabled: false }, rules[0]] })).costCentres.find((c) => c.id === "cc_sales")!.amount).toBe(300);
	});

	it("shows a negative shared part as an unallocated adjustment", () => {
		const r = allocate(base({ ledgers: [L({ unattributed: -40, byDepartment: [{ key: "Engineering", label: "Engineering", amount: 1040, estimated: 0 }] })], mappings: [{ kind: "department", value: "Engineering", costCentreId: "cc_eng" }] }));
		expect(r.costCentres.find((c) => c.id === "cc_eng")!.amount).toBe(1040);
		expect(r.unallocatedLines).toEqual([expect.objectContaining({ source: "adjustment", amount: -40 })]);
		expect(sumOf(r)).toBe(1000);
	});

	it("carries the estimated share pro rata; chargeback charges only the billed part", () => {
		const r = allocate(base({ mappings: [{ kind: "project", value: "proj_a", costCentreId: "cc_it" }] }));
		const it = r.costCentres.find((c) => c.id === "cc_it")!;
		expect(it).toEqual(expect.objectContaining({ amount: 1000, estimated: 100, billed: 900 }));
		expect(chargeOf(it, "chargeback")).toBe(900);
		expect(chargeOf(it, "showback")).toBe(1000);
	});

	it("adds several environments' ledgers and reconciles to their sum", () => {
		const r = allocate(base({ ledgers: [L(), L({ total: 333.33, unattributed: 333.33, byDepartment: [], byKey: [] }, { tenantId: "cfg_b", projectId: "proj_b", projectName: "B" })] }));
		expect(r.total).toBe(1333.33);
		expect(r.checks.reconciles).toBe(true);
		expect(r.ledgers).toHaveLength(2);
	});
});

describe("splitByWeights", () => {
	it("splits to the cent with nothing lost", () => {
		expect(splitByWeights(100, [1, 1, 1])).toEqual([33.34, 33.33, 33.33]);
		expect(splitByWeights(0.05, [1, 1])).toEqual([0.03, 0.02]);
		expect(splitByWeights(10, [0, 0])).toEqual([0, 0]);
	});
});
