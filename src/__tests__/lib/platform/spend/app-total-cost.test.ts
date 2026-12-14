/**
 * @jest-environment node
 */
// SHIELD: cost to run each app — grouping services into apps, the shared
// cloud allocation, and that it reconciles to the bill to the cent.

import {
	PLATFORM_KEY,
	composeAppTotals,
	computeHref,
	isUntagged,
	productOfNamespace,
	productOfService,
	splitCents,
	type BillInput,
	type ComputeInput,
	type TotalCostInput,
} from "@/lib/platform/spend/app-total-cost-shared";

const DAY = { start: new Date("2026-12-01T00:00:00Z"), end: new Date("2026-12-02T00:00:00Z") };
const UNNAMED = "(unnamed)";

function compute(over: Partial<ComputeInput> = {}): ComputeInput {
	return {
		apps: [
			{ app: "base316-api", namespaces: ["base316-prod"], pods: 3, cost: 3, servicesCost: 0, serversCost: 0 },
			{ app: "base316-saas", namespaces: ["base316-prod"], pods: 2, cost: 1, servicesCost: 0, serversCost: 0 },
			{ app: "servflo-api", namespaces: ["servflo-prod"], pods: 2, cost: 2, servicesCost: 0, serversCost: 0 },
			{ app: "coredns", namespaces: ["kube-system"], pods: 2, cost: 1, servicesCost: 0, serversCost: 0 },
		],
		clusters: [{ cluster: UNNAMED, billProject: null, requestsKnown: false, capacityKnown: false, pods: 9 }],
		hours: 24,
		idle: 0,
		overhead: 0,
		empty: false,
		...over,
	};
}

function bill(lines: BillInput["lines"], over: Partial<BillInput> = {}): BillInput {
	return { connected: true, lines, aiServices: 0, from: "2026-11-24", to: "2026-11-30", billedDays: 7, billedTotal: 0, rate: true, ...over };
}

function input(over: Partial<TotalCostInput> = {}): TotalCostInput {
	return { window: DAY, compute: compute(), ai: [], bill: null, unnamedCluster: UNNAMED, ...over };
}

const row = (r: ReturnType<typeof composeAppTotals>, key: string) => r.apps.find((a) => a.key === key)!;
const c = (v: number) => Math.round(v * 100);

describe("grouping services into apps", () => {
	it("names an app by its namespace without the environment, and the cluster's own namespaces as platform", () => {
		expect(productOfNamespace("base316-prod")).toBe("base316");
		expect(productOfNamespace("ServFlo-Staging")).toBe("servflo");
		expect(productOfNamespace("flobyte")).toBe("flobyte");
		expect(productOfNamespace("kube-system")).toBe(PLATFORM_KEY);
		expect(productOfNamespace("amazon-cloudwatch")).toBe(PLATFORM_KEY);
		expect(productOfNamespace("kube-anything")).toBe(PLATFORM_KEY);
	});

	it("joins a service to the longest known app it is named after, else names one after it", () => {
		expect(productOfService("base316-api", ["base316", "base"])).toBe("base316");
		expect(productOfService("base316", ["base316"])).toBe("base316");
		expect(productOfService("base3160-api", ["base316"])).toBe("base3160-api");
		expect(productOfService("demo-worker-prod", [])).toBe("demo-worker");
		expect(productOfService("", ["base316"])).toBe("");
	});

	it("groups services into one row per app, with services, pods and namespaces inside", () => {
		const r = composeAppTotals(input({ ai: [{ app: "base316-saas", amount: 0.5, calls: 4 }, { app: "ispector-api", amount: 0.25, calls: 1 }] }));
		const base = row(r, "base316");
		expect(base.services.map((s) => s.service).sort()).toEqual(["base316-api", "base316-saas"]);
		expect(base.compute).toBe(4);
		expect(base.ai).toBe(0.5);
		expect(base.aiCalls).toBe(4);
		expect(base.namespaces).toEqual(["base316-prod"]);
		expect(row(r, PLATFORM_KEY).kind).toBe("platform");
		// An AI-only service is an app of its own; no AI calls is $0, not a missing row.
		expect(row(r, "ispector-api").compute).toBe(0);
		expect(row(r, "servflo").ai).toBe(0);
		expect(r.totals.ai).toBe(0.75);
	});

	it("joins an AI-only service to the app it is named after", () => {
		const r = composeAppTotals(input({ ai: [{ app: "base316-scheduler", amount: 1, calls: 2 }] }));
		expect(row(r, "base316").services.map((s) => s.service)).toContain("base316-scheduler");
		expect(row(r, "base316").ai).toBe(1);
	});

	it("keeps the Compute ledger's figures per service (the same numbers as Costs → Compute)", () => {
		const r = composeAppTotals(input());
		expect(row(r, "base316").services.find((s) => s.service === "base316-api")!.compute).toBe(3);
		expect(r.totals.compute).toBe(7);
		expect(r.compute.projected).toBe(false);
	});

	it("projects compute at its seven-day pace over a longer period, and says so", () => {
		const month = { start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-12-01T00:00:00Z") };
		const r = composeAppTotals(input({ window: month, compute: compute({ hours: 168 }) }));
		expect(r.compute.projected).toBe(true);
		// 3 over 168 hours, for 720 hours.
		expect(row(r, "base316").services.find((s) => s.service === "base316-api")!.compute).toBeCloseTo((3 * 720) / 168, 2);
	});

	it("links the compute figure to the Compute tab narrowed to the app's services", () => {
		expect(computeHref(["base316-api", "base316-saas"])).toBe("/costs?tab=compute&apps=base316-api%2Cbase316-saas");
	});
});

describe("shared cloud allocation", () => {
	it("splits cents exactly by weight (largest remainder)", () => {
		expect(splitCents(100, [1, 1, 1])).toEqual([34, 33, 33]);
		expect(splitCents(1, [3, 1])).toEqual([1, 0]);
		expect(splitCents(500, [0, 0])).toEqual([0, 0]);
		expect(splitCents(0, [1, 2])).toEqual([0, 0]);
		const parts = splitCents(9999, [7, 13, 29, 0.5]);
		expect(parts.reduce((s, v) => s + v, 0)).toBe(9999);
	});

	it("treats no tag, (untagged) and an AWS account number as untagged", () => {
		expect(isUntagged("")).toBe(true);
		expect(isUntagged("(untagged)")).toBe(true);
		expect(isUntagged("123456789012")).toBe(true);
		expect(isUntagged("base316")).toBe(false);
	});

	it("allocates the untagged bill, less the pods' compute, by compute share and reconciles to the cent", () => {
		const r = composeAppTotals(input({ bill: bill([{ project: "123456789012", service: "Amazon Elastic Compute Cloud - Compute", amount: 60 }, { project: "", service: "Amazon Elastic Load Balancing", amount: 10.01 }]) }));
		// Pool = 70.01 − 7 (pods) = 63.01, split 4 : 2 : 1 over base316, servflo and the platform.
		expect(r.bill.pool).toBe(63.01);
		expect(r.bill.amount).toBe(70.01);
		expect(row(r, "base316").sharedAllocated + row(r, "servflo").sharedAllocated + row(r, PLATFORM_KEY).sharedAllocated).toBeCloseTo(63.01, 2);
		expect(row(r, "base316").computeShare).toBeCloseTo(4 / 7, 3);
		expect(row(r, "base316").sharedAllocated).toBeCloseTo(36.01, 2);
		expect(r.bill.untagged).toBe(true);
		expect(c(r.bill.amount)).toBe(c(r.totals.compute) + c(r.totals.shared) + c(r.totals.unallocated));
		expect(r.totals.unallocated).toBe(0);
	});

	it("gives a line tagged with an app to that app, and never also to the pool", () => {
		const r = composeAppTotals(
			input({
				bill: bill([
					{ project: "servflo", service: "Amazon RDS", amount: 20 },
					{ project: "base316-prod", service: "Amazon S3", amount: 5 },
					{ project: "(untagged)", service: "EC2", amount: 14 },
				]),
			})
		);
		expect(row(r, "servflo").sharedTagged).toBe(20);
		expect(row(r, "base316").sharedTagged).toBe(5);
		expect(row(r, "base316").taggedLines).toEqual([{ project: "base316-prod", service: "Amazon S3", amount: 5 }]);
		// Pool = 14 − 7 = 7, split 4 : 2 : 1.
		expect(r.bill.pool).toBe(7);
		expect(row(r, "base316").sharedAllocated).toBe(4);
		expect(r.totals.shared).toBe(32);
		expect(r.bill.untagged).toBe(false);
		expect(c(r.bill.amount)).toBe(c(r.totals.compute) + c(r.totals.shared) + c(r.totals.unallocated));
	});

	it("does not count again a line the Compute tab already charges to a service", () => {
		const withServices = compute({
			apps: [{ app: "base316-api", namespaces: ["base316-prod"], pods: 1, cost: 12, servicesCost: 10, serversCost: 0 }],
		});
		const r = composeAppTotals(input({ compute: withServices, bill: bill([{ project: "base316-api", service: "Amazon RDS", amount: 10 }, { project: "", service: "EC2", amount: 5 }]) }));
		// Compute 12 (2 pods + 10 RDS); shared = the untagged 5 less the pods' 2.
		expect(row(r, "base316").compute).toBe(12);
		expect(row(r, "base316").sharedTagged).toBe(0);
		expect(row(r, "base316").shared).toBe(3);
		expect(r.totals.unallocated).toBe(0);
		expect(c(r.bill.amount)).toBe(c(r.totals.compute) + c(r.totals.shared) + c(r.totals.unallocated));
	});

	it("puts a line tagged with the cluster in the pool, and one tagged with something else in unallocated", () => {
		const named = compute({ clusters: [{ cluster: "thinkfleet", billProject: null, requestsKnown: true, capacityKnown: true, pods: 9 }] });
		const r = composeAppTotals(input({ compute: named, bill: bill([{ project: "thinkfleet", service: "EKS", amount: 17 }, { project: "marketing-site", service: "CloudFront", amount: 3 }]) }));
		expect(r.bill.pool).toBe(10);
		expect(r.bill.unallocated.taggedElsewhere).toBe(3);
		expect(r.totals.unallocated).toBe(3);
		expect(r.bill.taggedElsewhere[0]).toEqual({ project: "marketing-site", service: "CloudFront", amount: 3 });
		expect(c(r.bill.amount)).toBe(c(r.totals.compute) + c(r.totals.shared) + c(r.totals.unallocated));
	});

	it("leaves the pool unallocated when no app has compute", () => {
		const r = composeAppTotals(input({ compute: null, ai: [{ app: "base316-api", amount: 1, calls: 1 }], bill: bill([{ project: "", service: "EC2", amount: 9.99 }]) }));
		expect(r.totals.shared).toBe(0);
		expect(r.bill.unallocated.noCompute).toBe(9.99);
		expect(r.totals.unallocated).toBe(9.99);
		expect(r.compute.available).toBe(false);
	});

	it("takes an estimate above the untagged bill off unallocated instead of inventing negative shared costs", () => {
		const r = composeAppTotals(input({ bill: bill([{ project: "", service: "EC2", amount: 5 }]) }));
		expect(r.totals.shared).toBe(0);
		expect(r.bill.unallocated.overEstimate).toBe(2);
		expect(r.totals.unallocated).toBe(-2);
		expect(c(r.bill.amount)).toBe(c(r.totals.compute) + c(r.totals.shared) + c(r.totals.unallocated));
	});

	it("reconciles to the cent with awkward amounts", () => {
		const awkward = compute({
			apps: [
				{ app: "a-1", namespaces: ["a-prod"], pods: 1, cost: 0.333, servicesCost: 0, serversCost: 0 },
				{ app: "b-1", namespaces: ["b-prod"], pods: 1, cost: 0.333, servicesCost: 0, serversCost: 0 },
				{ app: "c-1", namespaces: ["c-prod"], pods: 1, cost: 0.334, servicesCost: 0, serversCost: 0 },
			],
		});
		const lines = Array.from({ length: 17 }, (_, i) => ({ project: "", service: `svc-${i}`, amount: 1.0049 + i / 997 }));
		const r = composeAppTotals(input({ compute: awkward, bill: bill(lines) }));
		const sharedCents = r.apps.reduce((s, a) => s + c(a.shared), 0);
		expect(sharedCents).toBe(c(r.totals.shared));
		expect(c(r.bill.amount)).toBe(c(r.totals.compute) + c(r.totals.shared) + c(r.totals.unallocated));
		expect(r.totals.unallocated).toBe(0);
	});

	it("shows shared as $0 with no bill connected, and nothing to reconcile", () => {
		const r = composeAppTotals(input({ bill: { ...bill([]), connected: false } }));
		expect(r.totals.shared).toBe(0);
		expect(r.totals.unallocated).toBe(0);
		expect(r.bill.connected).toBe(false);
		expect(r.totals.total).toBe(7);
	});

	it("totals each app and runs it to a month", () => {
		const r = composeAppTotals(input({ ai: [{ app: "servflo-api", amount: 1, calls: 1 }], bill: bill([{ project: "", service: "EC2", amount: 14 }]) }));
		const s = row(r, "servflo");
		// compute 2 + AI 1 + shared 2 (7 × 2/7) = 5 a day; 5 × 730 / 24.
		expect(s.total).toBe(5);
		expect(s.monthly).toBeCloseTo((5 * 730) / 24, 2);
		expect(r.apps[0].key).toBe("base316");
	});

	it("reports what the Compute ledger is missing", () => {
		const r = composeAppTotals(input());
		expect(r.compute.requestsMissing).toBe(true);
		expect(r.compute.capacityMissing).toBe(true);
		expect(r.compute.unnamedCluster).toBe(true);
	});
});
