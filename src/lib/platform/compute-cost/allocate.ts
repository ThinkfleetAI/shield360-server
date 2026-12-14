// SHIELD: compute cost — the arithmetic, from rows already read: each
// cluster's rate, each pod's charge, each app's sum, the Idle line, the
// managed services and machines named after an app, what no app or cluster
// is named after, and the right-sizing suggestions. Pure, so every figure can
// be tested by hand.

import {
	CPU_HEADROOM,
	GIB,
	LIST_RATES,
	MEMORY_HEADROOM,
	MIN_CPU_REQUEST,
	MIN_MEMORY_REQUEST,
	MAX_PEAK_PODS,
	MIN_MONTHLY_SAVING,
	OVER_FACTOR,
	SERVERS_KEY,
	SPIKY_FACTOR,
	UNNAMED_CLUSTER,
	money,
	monthlyOf,
	type AppComputeCost,
	type AppSource,
	type ClusterCost,
	type ComputeBasis,
	type ComputeCostReport,
	type RateOverride,
	type Rates,
	type ServerCost,
	type SizingFlag,
	type SizingRow,
	type WorkloadCost,
	type UnassignedCost,
} from "./shared";

export { UNNAMED_CLUSTER };

export type PodInput = {
	uid: string;
	pod: string;
	namespace: string;
	node: string;
	cluster: string;
	/** The workload's name, and whether it was only inferred from the pod's name. */
	workload: { name: string; inferred: boolean } | null;
	hours: number;
	/** Core-hours charged: per hour, the larger of requested and used. */
	cpuChargedHours: number;
	/** Byte-hours charged. */
	memChargedHours: number;
	cpuUsedHours: number;
	memUsedHours: number;
	/** Per pod, the largest hourly total over its containers; 0 when none was set or reported. */
	cpuRequest: number;
	memRequest: number;
	hasRequests: boolean;
	cpuP95: number | null;
	memP50: number | null;
	memMax: number | null;
};

export type NodeInput = { node: string; cluster: string; hours: number; cpuHours: number; memHours: number };

/** A host the host collector reports: its core-hours and byte-hours in the window. */
export type HostInput = { host: string; hours: number; coreHours: number; memHours: number; cores: number; memBytes: number };

/** A cloud bill project's node compute cost per hour (from complete days). */
export type BillInput = { project: string; perHour: number };

/** One bill line per project and service that is not machine compute, per hour. */
export type ServiceBillInput = { project: string; service: string; perHour: number };

export type AllocateInput = {
	window: { start: Date; end: Date };
	hours: number;
	pods: PodInput[];
	nodes: NodeInput[];
	/** Pod name → the service its spans report. */
	services: Map<string, string>;
	/** Machine compute per bill project. */
	bills: BillInput[];
	/** Everything else on the bill, per project and service. AI services are left out before this: the AI ledger counts them. */
	serviceBills?: ServiceBillInput[];
	/** Hosts outside Kubernetes. */
	hosts?: HostInput[];
	/** Host name → every service its spans report. */
	hostServices?: Map<string, string[]>;
	/** What the project set, per cluster and for SERVERS_KEY. */
	overrides?: RateOverride[];
	truncated: boolean;
};

const MAX_SIZING_ROWS = 100;
const MAX_UNASSIGNED = 20;
const MAX_SERVICES_SHOWN = 5;

const clusterOf = (name: string) => name.trim() || UNNAMED_CLUSTER;
const lower = (v: string) => v.trim().toLowerCase();

/** An AKS node resource group, MC_<group>_<cluster>_<region>, names this cluster. */
function aksGroupOf(project: string): string | null {
	const m = /^mc_.+_(.+)_[a-z0-9]+$/i.exec(project);
	return m ? m[1].toLowerCase() : null;
}

/**
 * The bill project that is this cluster's: the one the project set, else its
 * name (any case), else an AKS node resource group naming it.
 */
export function billFor(cluster: string, bills: BillInput[], billProject: string | null = null): BillInput | null {
	if (billProject) return bills.find((b) => lower(b.project) === lower(billProject)) ?? null;
	if (cluster === UNNAMED_CLUSTER) return null;
	const name = cluster.toLowerCase();
	return bills.find((b) => b.project.toLowerCase() === name) ?? bills.find((b) => aksGroupOf(b.project) === name) ?? null;
}

const listCost = (cpuHours: number, memByteHours: number, r: Rates) => cpuHours * r.cpuCoreHour + (memByteHours / GIB) * r.memGiBHour;

/** A rate the project set, when both halves are. */
function setRates(o: RateOverride | undefined): Rates | null {
	return o && o.cpuCoreHour !== null && o.memGiBHour !== null ? { cpuCoreHour: o.cpuCoreHour, memGiBHour: o.memGiBHour } : null;
}

/** The app a pod belongs to: the service its spans report, else its workload, else its own name. */
export function appOf(pod: PodInput, services: Map<string, string>): { app: string; source: AppSource } {
	const service = services.get(pod.pod);
	if (service) return { app: service, source: "traces" };
	if (pod.workload) return { app: pod.workload.name, source: pod.workload.inferred ? "pod" : "workload" };
	return { app: pod.pod, source: "pod" };
}

type AppAcc = {
	source: AppSource;
	clusters: Set<string>;
	namespaces: Set<string>;
	pods: number;
	cpu: number;
	mem: number;
	used: number;
	servicesCost: number;
	serversCost: number;
	services: Map<string, number>;
};

const newApp = (source: AppSource): AppAcc => ({
	source,
	clusters: new Set(),
	namespaces: new Set(),
	pods: 0,
	cpu: 0,
	mem: 0,
	used: 0,
	servicesCost: 0,
	serversCost: 0,
	services: new Map(),
});

const topServices = (m: Map<string, number>) =>
	Array.from(m.entries())
		.sort((a, b) => b[1] - a[1])
		.slice(0, MAX_SERVICES_SHOWN)
		.map(([service, amount]) => ({ service, amount: money(amount) }));

/**
 * A pod or node row with no cluster name takes the cluster its node reported
 * under elsewhere in the window: a node belongs to one cluster, so rows sent
 * before the collector named the cluster fold into it rather than showing as
 * a second, unnamed cluster. Only a node seen under exactly one name is used.
 */
export function nameClustersByNode(input: AllocateInput): AllocateInput {
	const seen = new Map<string, Set<string>>();
	const note = (node: string, cluster: string) => {
		const n = node.trim();
		const c = cluster.trim();
		if (!n || !c) return;
		const set = seen.get(n) ?? new Set<string>();
		set.add(c);
		seen.set(n, set);
	};
	for (const n of input.nodes) note(n.node, n.cluster);
	for (const p of input.pods) note(p.node, p.cluster);
	const named = (node: string, cluster: string) => {
		if (cluster.trim()) return cluster;
		const set = seen.get(node.trim());
		return set && set.size === 1 ? Array.from(set)[0] : cluster;
	};
	return {
		...input,
		nodes: input.nodes.map((n) => (n.cluster.trim() ? n : { ...n, cluster: named(n.node, n.cluster) })),
		pods: input.pods.map((p) => (p.cluster.trim() ? p : { ...p, cluster: named(p.node, p.cluster) })),
	};
}

export function allocate(raw: AllocateInput): ComputeCostReport {
	const input = nameClustersByNode(raw);
	const { hours } = input;
	const overrides = new Map((input.overrides ?? []).map((o) => [o.cluster, o]));
	const clusterNames = new Set<string>([...input.pods.map((p) => clusterOf(p.cluster)), ...input.nodes.map((n) => clusterOf(n.cluster))]);

	// ---- clusters: rate, capacity, idle
	const rates = new Map<string, Rates>();
	const clusterBillProject = new Map<string, string>();
	const clusters: ClusterCost[] = [];
	for (const cluster of Array.from(clusterNames).sort()) {
		const nodes = input.nodes.filter((n) => clusterOf(n.cluster) === cluster);
		const pods = input.pods.filter((p) => clusterOf(p.cluster) === cluster);
		const capacityList = nodes.reduce((sum, n) => sum + listCost(n.cpuHours, n.memHours, LIST_RATES), 0);
		const capacityKnown = capacityList > 0;
		const override = overrides.get(cluster);
		const bill = billFor(cluster, input.bills, override?.billProject ?? null);
		if (bill) clusterBillProject.set(lower(bill.project), cluster);
		else if (override?.billProject) clusterBillProject.set(lower(override.billProject), cluster);
		let r: Rates = { ...LIST_RATES };
		let basis: ComputeBasis = "list";
		const own = setRates(override);
		if (own) {
			r = own;
			basis = "set";
		} else if (bill && capacityKnown && hours > 0 && bill.perHour > 0) {
			// The bill sets the rate only when it can be laid over a known capacity.
			const scale = bill.perHour / (capacityList / hours);
			r = { cpuCoreHour: LIST_RATES.cpuCoreHour * scale, memGiBHour: LIST_RATES.memGiBHour * scale };
			basis = "billed";
		}
		rates.set(cluster, r);
		const allocated = pods.reduce((sum, p) => sum + listCost(p.cpuChargedHours, p.memChargedHours, r), 0);
		const capacity = capacityKnown
			? listCost(
					nodes.reduce((s, n) => s + n.cpuHours, 0),
					nodes.reduce((s, n) => s + n.memHours, 0),
					r
				)
			: null;
		clusters.push({
			cluster,
			basis,
			rates: { cpuCoreHour: Math.round(r.cpuCoreHour * 1e6) / 1e6, memGiBHour: Math.round(r.memGiBHour * 1e6) / 1e6 },
			billProject: basis === "billed" && bill ? bill.project : null,
			capacityKnown,
			requestsKnown: pods.some((p) => p.hasRequests),
			capacity: capacity === null ? null : money(capacity),
			allocated: money(allocated),
			idle: capacity === null ? null : money(Math.max(0, capacity - allocated)),
			overhead: 0,
			nodes: nodes.length,
			pods: pods.length,
		});
	}

	// ---- pods into apps, and the right-sizing groups
	const apps = new Map<string, AppAcc>();
	type SizeAcc = {
		workload: string;
		namespace: string;
		cluster: string;
		app: string;
		pods: number;
		podNames: string[];
		podHours: number;
		cpuRequest: number;
		memRequest: number;
		hasRequests: boolean;
		cpuP95: number | null;
		memP50: number | null;
		memMax: number | null;
		/** SHIELD: cost behind everything — what the workload's pods were charged. */
		cost: number;
	};
	const sizing = new Map<string, SizeAcc>();
	const maxOf = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));

	for (const pod of input.pods) {
		const cluster = clusterOf(pod.cluster);
		const r = rates.get(cluster) ?? LIST_RATES;
		const { app, source } = appOf(pod, input.services);
		const acc = apps.get(app) ?? newApp(source);
		acc.clusters.add(cluster);
		if (pod.namespace) acc.namespaces.add(pod.namespace);
		acc.pods += 1;
		acc.cpu += pod.cpuChargedHours * r.cpuCoreHour;
		acc.mem += (pod.memChargedHours / GIB) * r.memGiBHour;
		acc.used += listCost(pod.cpuUsedHours, pod.memUsedHours, r);
		// A name the traces gave wins over a guessed one for the whole app.
		if (source === "traces") acc.source = "traces";
		apps.set(app, acc);

		const workload = pod.workload?.name || pod.pod;
		const key = `${cluster}/${pod.namespace}/${workload}`;
		const s = sizing.get(key) ?? {
			workload,
			namespace: pod.namespace,
			cluster,
			app,
			pods: 0,
			podNames: [],
			podHours: 0,
			cpuRequest: 0,
			memRequest: 0,
			hasRequests: false,
			cpuP95: null,
			memP50: null,
			memMax: null,
			cost: 0,
		};
		s.pods += 1;
		s.cost += pod.cpuChargedHours * r.cpuCoreHour + (pod.memChargedHours / GIB) * r.memGiBHour;
		if (s.podNames.length < MAX_PEAK_PODS) s.podNames.push(pod.pod);
		s.podHours += pod.hours;
		s.cpuRequest = Math.max(s.cpuRequest, pod.cpuRequest);
		s.memRequest = Math.max(s.memRequest, pod.memRequest);
		s.hasRequests = s.hasRequests || pod.hasRequests;
		s.cpuP95 = maxOf(s.cpuP95, pod.cpuP95);
		s.memP50 = maxOf(s.memP50, pod.memP50);
		s.memMax = maxOf(s.memMax, pod.memMax);
		sizing.set(key, s);
	}

	// Apps that run only on hosts outside Kubernetes are apps too, so a bill
	// project can be named after them.
	const nodeNames = new Set(input.nodes.map((n) => n.node));
	const podNames = new Set(input.pods.map((p) => p.pod));
	const outsideHosts = (input.hosts ?? []).filter((h) => !nodeNames.has(h.host) && !podNames.has(h.host));
	for (const host of outsideHosts) {
		for (const name of input.hostServices?.get(host.host) ?? []) if (name && !apps.has(name)) apps.set(name, newApp("traces"));
	}

	// ---- what a bill project names: an app (its name, or a namespace only one app runs in) or a cluster
	const appByName = new Map<string, string>();
	const namespaceApps = new Map<string, Set<string>>();
	apps.forEach((a, name) => {
		appByName.set(lower(name), name);
		a.namespaces.forEach((ns) => {
			const set = namespaceApps.get(lower(ns)) ?? new Set<string>();
			set.add(name);
			namespaceApps.set(lower(ns), set);
		});
	});
	const appFor = (project: string): string | null => {
		const key = lower(project);
		const byName = appByName.get(key);
		if (byName) return byName;
		const inNamespace = namespaceApps.get(key);
		return inNamespace && inNamespace.size === 1 ? Array.from(inNamespace)[0] : null;
	};
	const clusterFor = (project: string): string | null => {
		const key = lower(project);
		const set = clusterBillProject.get(key);
		if (set) return set;
		const byName = Array.from(clusterNames).find((c) => c !== UNNAMED_CLUSTER && lower(c) === key);
		if (byName) return byName;
		const aks = aksGroupOf(project);
		return aks ? Array.from(clusterNames).find((c) => lower(c) === aks) ?? null : null;
	};

	const unassigned = new Map<string, { amount: number; services: Map<string, number> }>();
	const addUnassigned = (project: string, service: string, amount: number) => {
		const u = unassigned.get(project) ?? { amount: 0, services: new Map<string, number>() };
		u.amount += amount;
		u.services.set(service, (u.services.get(service) ?? 0) + amount);
		unassigned.set(project, u);
	};

	// Managed services: an app's own, a cluster's overhead, or unassigned.
	const overhead = new Map<string, number>();
	for (const line of input.serviceBills ?? []) {
		const amount = line.perHour * hours;
		if (amount <= 0) continue;
		const app = appFor(line.project);
		if (app) {
			const a = apps.get(app)!;
			a.servicesCost += amount;
			a.services.set(line.service, (a.services.get(line.service) ?? 0) + amount);
			continue;
		}
		const cluster = clusterFor(line.project);
		if (cluster) {
			overhead.set(cluster, (overhead.get(cluster) ?? 0) + amount);
			continue;
		}
		addUnassigned(line.project, line.service, amount);
	}
	for (const c of clusters) c.overhead = money(overhead.get(c.cluster) ?? 0);

	// Machines: a bill project named after an app is that app's servers; one
	// that is a cluster's is its nodes (already in the rate); the rest are
	// unassigned.
	const servers: ServerCost[] = [];
	const billedApps = new Set<string>();
	for (const bill of input.bills) {
		if (clusterFor(bill.project)) continue;
		const amount = bill.perHour * hours;
		if (amount <= 0) continue;
		const app = appFor(bill.project);
		if (!app) {
			addUnassigned(bill.project, "compute", amount);
			continue;
		}
		apps.get(app)!.serversCost += amount;
		billedApps.add(app);
		servers.push({ name: bill.project, kind: "bill", basis: "billed", apps: [app], cost: money(amount), cores: null, memoryBytes: null, inBill: false });
	}

	// Hosts outside Kubernetes: not a node, not a pod. Each is charged at the
	// servers rate to the services its traces report, evenly; a host whose app
	// already has billed machines is shown but not charged again.
	const serverRates = setRates(overrides.get(SERVERS_KEY));
	const hostRates = serverRates ?? LIST_RATES;
	for (const host of outsideHosts) {
		const cost = listCost(host.coreHours, host.memHours, hostRates);
		if (cost <= 0) continue;
		const names = (input.hostServices?.get(host.host) ?? []).filter(Boolean).sort();
		const inBill = names.length > 0 && names.every((n) => billedApps.has(n));
		if (names.length && !inBill) {
			for (const name of names) apps.get(name)!.serversCost += cost / names.length;
		} else if (!names.length) {
			addUnassigned(host.host, "server", cost);
		}
		servers.push({
			name: host.host,
			kind: "host",
			basis: serverRates ? "set" : "list",
			apps: names,
			cost: money(cost),
			cores: host.cores || null,
			memoryBytes: host.memBytes || null,
			inBill,
		});
	}
	servers.sort((a, b) => b.cost - a.cost);

	// ---- rows
	const appRows: AppComputeCost[] = Array.from(apps.entries())
		.map(([app, a]) => {
			const compute = a.cpu + a.mem;
			const cost = compute + a.servicesCost + a.serversCost;
			return {
				app,
				source: a.source,
				clusters: Array.from(a.clusters).sort(),
				namespaces: Array.from(a.namespaces).sort(),
				pods: a.pods,
				cost: money(cost),
				cpuCost: money(a.cpu),
				memoryCost: money(a.mem),
				servicesCost: money(a.servicesCost),
				serversCost: money(a.serversCost),
				monthly: monthlyOf(cost, hours),
				efficiency: compute > 0 ? Math.round(Math.min(1, a.used / compute) * 1000) / 1000 : null,
				services: topServices(a.services),
			};
		})
		// An app known only from a host that cost it nothing is not a row.
		.filter((a) => a.pods > 0 || a.cost > 0)
		.sort((a, b) => b.cost - a.cost);

	const sizingRows: SizingRow[] = [];
	// SHIELD: cost behind everything — every workload's cost, flagged or not.
	const workloads: WorkloadCost[] = [];
	sizing.forEach((s, key) => {
		const r = rates.get(s.cluster) ?? LIST_RATES;
		workloads.push({ key, cluster: s.cluster, namespace: s.namespace, workload: s.workload, app: s.app, pods: s.pods, cost: money(s.cost), basis: clusters.find((c) => c.cluster === s.cluster)?.basis ?? "list" });
		const cpuSuggested = s.cpuP95 === null ? null : Math.max(MIN_CPU_REQUEST, s.cpuP95 * CPU_HEADROOM);
		const memorySuggested = s.memMax === null ? null : Math.max(MIN_MEMORY_REQUEST, s.memMax * MEMORY_HEADROOM);
		const cpuRequest = s.hasRequests && s.cpuRequest > 0 ? s.cpuRequest : null;
		const memoryRequest = s.hasRequests && s.memRequest > 0 ? s.memRequest : null;
		const cpuDelta = cpuRequest !== null && cpuSuggested !== null ? Math.max(0, cpuRequest - cpuSuggested) : 0;
		const memDelta = memoryRequest !== null && memorySuggested !== null ? Math.max(0, memoryRequest - memorySuggested) : 0;
		// Per pod-hour, what the smaller requests would no longer be charged.
		const saving = s.podHours * (cpuDelta * r.cpuCoreHour + (memDelta / GIB) * r.memGiBHour);
		const monthlySaving = monthlyOf(saving, hours);
		const flags: SizingFlag[] = [];
		const overCpu = cpuRequest !== null && cpuSuggested !== null && cpuRequest >= OVER_FACTOR * cpuSuggested;
		const overMem = memoryRequest !== null && memorySuggested !== null && memoryRequest >= OVER_FACTOR * memorySuggested;
		if ((overCpu || overMem) && monthlySaving >= MIN_MONTHLY_SAVING) flags.push("over");
		if ((cpuRequest !== null && s.cpuP95 !== null && s.cpuP95 > cpuRequest) || (memoryRequest !== null && s.memMax !== null && s.memMax > memoryRequest)) {
			flags.push("under");
		}
		if (s.memP50 !== null && s.memP50 > 0 && s.memMax !== null && s.memMax >= SPIKY_FACTOR * s.memP50) flags.push("spiky");
		if (!flags.length) return;
		sizingRows.push({
			key,
			workload: s.workload,
			namespace: s.namespace,
			cluster: s.cluster,
			app: s.app,
			pods: s.pods,
			podNames: s.podNames,
			cpuRequest,
			cpuP95: s.cpuP95,
			cpuSuggested: cpuSuggested === null ? null : Math.round(cpuSuggested * 1000) / 1000,
			memoryRequest,
			memoryTypical: s.memP50,
			memoryPeak: s.memMax,
			memorySuggested: memorySuggested === null ? null : Math.round(memorySuggested),
			monthlySaving: flags.includes("over") ? monthlySaving : 0,
			flags,
		});
	});
	sizingRows.sort((a, b) => b.monthlySaving - a.monthlySaving || Number(b.flags.includes("under")) - Number(a.flags.includes("under")) || a.key.localeCompare(b.key));

	const unassignedRows: UnassignedCost[] = Array.from(unassigned.entries())
		.map(([project, u]) => ({ project, amount: money(u.amount), services: topServices(u.services) }))
		.sort((a, b) => b.amount - a.amount);

	const cost = appRows.reduce((s, a) => s + a.cost, 0);
	const idle = clusters.reduce((s, c) => s + (c.idle ?? 0), 0);
	const overheadTotal = clusters.reduce((s, c) => s + c.overhead, 0);
	return {
		window: { start: input.window.start.toISOString(), end: input.window.end.toISOString() },
		hours: Math.round(hours * 100) / 100,
		currency: "USD",
		clusters,
		apps: appRows,
		sizing: sizingRows.slice(0, MAX_SIZING_ROWS),
		workloads: workloads.sort((a, b) => b.cost - a.cost),
		servers,
		unassigned: unassignedRows.slice(0, MAX_UNASSIGNED),
		totals: {
			cost: money(cost),
			idle: money(idle),
			overhead: money(overheadTotal),
			unassigned: money(unassignedRows.reduce((s, u) => s + u.amount, 0)),
			monthly: monthlyOf(cost + idle + overheadTotal, hours),
			monthlySaving: money(sizingRows.reduce((s, r) => s + r.monthlySaving, 0)),
		},
		empty: input.pods.length === 0 && servers.length === 0,
		truncated: input.truncated,
	};
}
