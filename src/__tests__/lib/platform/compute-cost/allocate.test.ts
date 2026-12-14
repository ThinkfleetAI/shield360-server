import { allocate, appOf, billFor, type AllocateInput, type PodInput } from "@/lib/platform/compute-cost/allocate";
import { GIB, LIST_RATES, UNNAMED_CLUSTER } from "@/lib/platform/compute-cost/shared";

const window = { start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-11-02T00:00:00Z") };

function pod(over: Partial<PodInput> = {}): PodInput {
	return {
		uid: "u1",
		pod: "api-7d9f8b6c5-x2kq4",
		namespace: "shop",
		node: "n1",
		cluster: "prod",
		workload: { name: "api", inferred: false },
		hours: 24,
		cpuChargedHours: 24,
		memChargedHours: 24 * GIB,
		cpuUsedHours: 12,
		memUsedHours: 12 * GIB,
		cpuRequest: 1,
		memRequest: GIB,
		hasRequests: true,
		cpuP95: 0.6,
		memP50: 0.4 * GIB,
		memMax: 0.6 * GIB,
		...over,
	};
}

function input(over: Partial<AllocateInput> = {}): AllocateInput {
	return {
		window,
		hours: 24,
		pods: [pod()],
		nodes: [{ node: "n1", cluster: "prod", hours: 24, cpuHours: 4 * 24, memHours: 16 * GIB * 24 }],
		services: new Map(),
		bills: [],
		truncated: false,
		...over,
	};
}

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.011);

describe("compute cost allocation", () => {
	it("charges a pod for its larger of requested and used at list price, and the rest of the node is idle", () => {
		const report = allocate(input());
		const cluster = report.clusters[0];
		expect(cluster.basis).toBe("list");
		const podCost = 24 * LIST_RATES.cpuCoreHour + 24 * LIST_RATES.memGiBHour;
		const capacity = 96 * LIST_RATES.cpuCoreHour + 16 * 24 * LIST_RATES.memGiBHour;
		near(cluster.allocated, podCost);
		near(cluster.capacity!, capacity);
		near(cluster.idle!, capacity - podCost);
		expect(report.apps).toHaveLength(1);
		expect(report.apps[0]).toMatchObject({ app: "api", source: "workload", pods: 1 });
		near(report.apps[0].monthly, podCost * (730 / 24));
		// Half the CPU and half the memory it was charged for were used.
		expect(report.apps[0].efficiency).toBeCloseTo(0.5, 2);
	});

	it("prices from the bill when a bill project matches the cluster, scaling both rates", () => {
		const capacityPerHour = (96 * LIST_RATES.cpuCoreHour + 16 * 24 * LIST_RATES.memGiBHour) / 24;
		const report = allocate(input({ bills: [{ project: "PROD", perHour: capacityPerHour * 2 }] }));
		const cluster = report.clusters[0];
		expect(cluster.basis).toBe("billed");
		expect(cluster.billProject).toBe("PROD");
		expect(cluster.rates.cpuCoreHour).toBeCloseTo(LIST_RATES.cpuCoreHour * 2, 5);
		near(cluster.capacity!, capacityPerHour * 2 * 24);
	});

	it("keeps list price when the bill matches but no capacity reached Shield360, and shows no idle line", () => {
		const report = allocate(input({ nodes: [], bills: [{ project: "prod", perHour: 5 }] }));
		expect(report.clusters[0]).toMatchObject({ basis: "list", capacityKnown: false, capacity: null, idle: null, billProject: null });
	});

	it("folds rows sent before the cluster was named into the cluster their node reports under", () => {
		const report = allocate(
			input({
				pods: [pod(), pod({ uid: "u2", pod: "api-old", cluster: "", hasRequests: false })],
				nodes: [
					{ node: "n1", cluster: "prod", hours: 12, cpuHours: 48, memHours: 16 * GIB * 12 },
					{ node: "n1", cluster: "", hours: 12, cpuHours: 48, memHours: 16 * GIB * 12 },
				],
			})
		);
		expect(report.clusters.map((c) => c.cluster)).toEqual(["prod"]);
		expect(report.clusters[0]).toMatchObject({ pods: 2, requestsKnown: true, capacityKnown: true });
	});

	it("keeps an unnamed row unnamed when its node is unknown or seen under two clusters", () => {
		const report = allocate(
			input({
				pods: [pod(), pod({ uid: "u2", pod: "x", node: "n9", cluster: "" }), pod({ uid: "u3", pod: "y", node: "n2", cluster: "" })],
				nodes: [
					{ node: "n1", cluster: "prod", hours: 24, cpuHours: 96, memHours: 16 * GIB * 24 },
					{ node: "n2", cluster: "a", hours: 24, cpuHours: 96, memHours: 16 * GIB * 24 },
					{ node: "n2", cluster: "b", hours: 24, cpuHours: 96, memHours: 16 * GIB * 24 },
				],
			})
		);
		expect(report.clusters.map((c) => c.cluster)).toContain(UNNAMED_CLUSTER);
	});

	it("matches an AKS node resource group to its cluster", () => {
		expect(billFor("shop-aks", [{ project: "MC_shop-rg_shop-aks_westeurope", perHour: 1 }])?.project).toBe("MC_shop-rg_shop-aks_westeurope");
		expect(billFor("other", [{ project: "MC_shop-rg_shop-aks_westeurope", perHour: 1 }])).toBeNull();
		expect(billFor(UNNAMED_CLUSTER, [{ project: "(unnamed)", perHour: 1 }])).toBeNull();
	});

	it("names an app by its traces first, then its workload, then its pod", () => {
		const p = pod();
		expect(appOf(p, new Map([[p.pod, "shop-api"]]))).toEqual({ app: "shop-api", source: "traces" });
		expect(appOf(p, new Map())).toEqual({ app: "api", source: "workload" });
		expect(appOf(pod({ workload: { name: "api", inferred: true } }), new Map())).toEqual({ app: "api", source: "pod" });
		expect(appOf(pod({ workload: null }), new Map())).toEqual({ app: "api-7d9f8b6c5-x2kq4", source: "pod" });
	});

	it("suggests smaller requests for an over-requested workload and prices the saving", () => {
		const report = allocate(input({ pods: [pod({ cpuRequest: 4, cpuChargedHours: 96, cpuP95: 0.5, memRequest: 8 * GIB, memChargedHours: 8 * GIB * 24, memMax: GIB, memP50: 0.8 * GIB })] }));
		const row = report.sizing[0];
		expect(row.flags).toContain("over");
		expect(row.cpuSuggested).toBeCloseTo(0.6, 3);
		expect(row.memorySuggested).toBe(Math.round(GIB * 1.15));
		const perHour = (4 - 0.6) * LIST_RATES.cpuCoreHour + (8 - 1.15) * LIST_RATES.memGiBHour;
		near(row.monthlySaving, perHour * 730);
		near(report.totals.monthlySaving, row.monthlySaving);
	});

	it("flags a workload that uses more than it reserves, and one whose memory spikes", () => {
		const report = allocate(input({ pods: [pod({ cpuRequest: 0.2, cpuP95: 0.5, memP50: 0.2 * GIB, memMax: 0.9 * GIB })] }));
		expect(report.sizing[0].flags).toEqual(expect.arrayContaining(["under", "spiky"]));
		expect(report.sizing[0].monthlySaving).toBe(0);
	});

	it("says nothing about a well-sized workload, and cannot call anything over-requested without requests", () => {
		expect(allocate(input()).sizing).toEqual([]);
		const noRequests = allocate(input({ pods: [pod({ hasRequests: false, cpuRequest: 0, memRequest: 0, cpuP95: 0.01 })] }));
		expect(noRequests.clusters[0].requestsKnown).toBe(false);
		expect(noRequests.sizing.every((r) => !r.flags.includes("over"))).toBe(true);
	});

	it("groups pods with no cluster name under the unnamed key and reports an empty project as empty", () => {
		expect(allocate(input({ pods: [pod({ cluster: "" })], nodes: [] })).clusters[0].cluster).toBe(UNNAMED_CLUSTER);
		expect(allocate(input({ pods: [], nodes: [] })).empty).toBe(true);
	});
});

describe("compute cost: rates, managed services and servers", () => {
	it("uses a rate the project set over the bill, and a bill project the project named over the cluster's name", () => {
		const capacityPerHour = (96 * LIST_RATES.cpuCoreHour + 16 * 24 * LIST_RATES.memGiBHour) / 24;
		const own = allocate(input({ bills: [{ project: "prod", perHour: capacityPerHour * 2 }], overrides: [{ cluster: "prod", cpuCoreHour: 0.05, memGiBHour: 0.01, billProject: null }] }));
		expect(own.clusters[0]).toMatchObject({ basis: "set", rates: { cpuCoreHour: 0.05, memGiBHour: 0.01 } });
		const named = allocate(input({ bills: [{ project: "eks-nodes", perHour: capacityPerHour * 3 }], overrides: [{ cluster: "prod", cpuCoreHour: null, memGiBHour: null, billProject: "EKS-NODES" }] }));
		expect(named.clusters[0]).toMatchObject({ basis: "billed", billProject: "eks-nodes" });
		expect(named.clusters[0].rates.cpuCoreHour).toBeCloseTo(LIST_RATES.cpuCoreHour * 3, 5);
	});

	it("charges managed services to the app or namespace their project names, a cluster's to its overhead, and the rest to unassigned", () => {
		const report = allocate(
			input({
				serviceBills: [
					{ project: "API", service: "Amazon RDS", perHour: 0.5 },
					{ project: "shop", service: "Amazon S3", perHour: 0.25 },
					{ project: "prod", service: "Amazon EKS", perHour: 0.1 },
					{ project: "marketing", service: "Amazon CloudFront", perHour: 1 },
				],
			})
		);
		const app = report.apps[0];
		near(app.servicesCost, (0.5 + 0.25) * 24);
		expect(app.services[0]).toEqual({ service: "Amazon RDS", amount: 12 });
		near(report.clusters[0].overhead, 2.4);
		expect(report.unassigned).toEqual([{ project: "marketing", amount: 24, services: [{ service: "Amazon CloudFront", amount: 24 }] }]);
		near(report.totals.overhead, 2.4);
		near(report.totals.unassigned, 24);
		// Unassigned spend stays out of the monthly figure; cluster services are in it.
		near(report.totals.monthly, ((report.totals.cost + report.totals.idle + 2.4) * 730) / 24);
	});

	it("does not map a namespace two apps share to either of them", () => {
		const report = allocate(
			input({
				pods: [pod(), pod({ uid: "u2", pod: "web-5c4d9f7b8-abcde", workload: { name: "web", inferred: false } })],
				serviceBills: [{ project: "shop", service: "Amazon S3", perHour: 1 }],
			})
		);
		expect(report.apps.every((a) => a.servicesCost === 0)).toBe(true);
		expect(report.unassigned[0].project).toBe("shop");
	});

	it("charges a bill project named after an app as that app's servers, and a host outside Kubernetes to its services", () => {
		const report = allocate(
			input({
				bills: [{ project: "billing-worker", perHour: 0.2 }],
				hosts: [
					{ host: "vm-1", hours: 24, coreHours: 2 * 24, memHours: 8 * GIB * 24, cores: 2, memBytes: 8 * GIB },
					{ host: "n1", hours: 24, coreHours: 96, memHours: 0, cores: 4, memBytes: 0 },
					{ host: "vm-2", hours: 24, coreHours: 24, memHours: 0, cores: 1, memBytes: 0 },
				],
				hostServices: new Map([
					["vm-1", ["billing-worker", "reports"]],
					["vm-2", []],
				]),
				services: new Map([["billing-worker-pod", "billing-worker"]]),
				pods: [pod(), pod({ uid: "u3", pod: "billing-worker-pod", workload: null })],
			})
		);
		const worker = report.apps.find((a) => a.app === "billing-worker")!;
		const reports = report.apps.find((a) => a.app === "reports")!;
		const vm1 = 2 * 24 * LIST_RATES.cpuCoreHour + 8 * 24 * LIST_RATES.memGiBHour;
		// The worker's billed machines, plus half of vm-1; reports gets the other half.
		near(worker.serversCost, 0.2 * 24 + vm1 / 2);
		near(reports.serversCost, vm1 / 2);
		expect(report.servers.map((s) => s.name).sort()).toEqual(["billing-worker", "vm-1", "vm-2"]);
		// A node is not a server, and a host with no service is unassigned.
		expect(report.servers.find((s) => s.name === "n1")).toBeUndefined();
		expect(report.unassigned.find((u) => u.project === "vm-2")?.services[0].service).toBe("server");
	});

	it("shows a host whose only app already has billed machines without charging it again", () => {
		const report = allocate(
			input({
				bills: [{ project: "api", perHour: 1 }],
				hosts: [{ host: "vm-9", hours: 24, coreHours: 48, memHours: 0, cores: 2, memBytes: 0 }],
				hostServices: new Map([["vm-9", ["api"]]]),
			})
		);
		expect(report.servers.find((s) => s.name === "vm-9")).toMatchObject({ inBill: true });
		near(report.apps[0].serversCost, 24);
	});

	it("prices hosts at the servers rate when one is set", () => {
		const report = allocate(
			input({
				hosts: [{ host: "vm-1", hours: 10, coreHours: 10, memHours: 0, cores: 1, memBytes: 0 }],
				hostServices: new Map([["vm-1", ["batch"]]]),
				overrides: [{ cluster: "(servers)", cpuCoreHour: 0.1, memGiBHour: 0.01, billProject: null }],
			})
		);
		expect(report.servers[0]).toMatchObject({ basis: "set", cost: 1 });
	});
});
