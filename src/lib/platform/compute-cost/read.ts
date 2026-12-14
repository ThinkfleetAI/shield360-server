import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { num, read } from "@/lib/infrastructure/read";
import { inferWorkload, workloadOf } from "@/lib/infrastructure/kube-read";
import { VENDOR_COSTS_TABLE } from "@/lib/platform/spend/table-details";
import { CLOUD_AI_SERVICE, CLOUD_SOURCES } from "@/lib/platform/spend/types";
import { consoleLog } from "@/utils/log";
import { cachedJson } from "@/lib/cache/shared-json-cache";
import { allocate, type BillInput, type HostInput, type NodeInput, type PodInput, type ServiceBillInput } from "./allocate";
import { customerNames } from "@/lib/platform/end-customers/revenue";
import { getComputeRates } from "./rates";
import { comparePeak, type PeakReport } from "./peak";
import { splitByRequests, type RequestRow, type RequestTotal } from "./split";
import {
	MAX_COST_HOSTS,
	MAX_COST_NODES,
	MAX_COST_PODS,
	buildHostHoursQuery,
	buildInFlightQuery,
	buildNodeHoursQuery,
	buildPeakReadingsQuery,
	buildPodHoursQuery,
	buildPodPercentilesQuery,
	buildPodServicesQuery,
	buildRequestSplitQuery,
	buildRequestTotalsQuery,
	buildUsualRequestsQuery,
	clampCompute,
} from "./sql";
import { PEAKS_PER_POD, type ComputeCostReport } from "./shared";

// SHIELD: compute cost — the reads behind Costs → Compute, from the project's
// own ClickHouse (the config the caller is in): pod, node and host hours, pod
// percentiles, the pods' and hosts' services from traces, the clouds' bill by
// project and service, and the project's own rates. A database no metric has
// reached yet reads as empty.

type Row = Record<string, unknown>;

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const n0 = (v: unknown) => num(v) ?? 0;
const nullable = (v: unknown) => {
	const x = num(v);
	return x === null || Number.isNaN(x) ? null : x;
};

/**
 * Cloud services that bill for the machines Kubernetes nodes run on. Fixed
 * text only. AWS's "EC2 - Other" (volumes, NAT gateways, transfer) and the
 * managed control planes are not node capacity and stay out of the rate.
 */
const COMPUTE_SERVICES = "(?i)elastic compute cloud|virtual machines|compute engine";
/** Complete days of bill the rates are read from. */
export const BILL_DAYS = 7;

const day = (d: Date) => d.toISOString().slice(0, 10);

export type BillLines = { compute: BillInput[]; services: ServiceBillInput[] };

/**
 * The bill per hour over the last BILL_DAYS complete days before the window
 * ends (the bill lags by about a day), by project: machine compute summed per
 * project, everything else per project and service. AI services are left
 * out: the AI cost ledger counts them, and counting them here too would make
 * the two disagree.
 */
export async function readBillLines(tenantId: string, end: Date): Promise<BillLines> {
	const t = tenantPredicate(tenantId);
	const last = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - 1));
	const first = new Date(last.getTime() - (BILL_DAYS - 1) * 86_400_000);
	const query = `SELECT project, item, match(item, '${COMPUTE_SERVICES}') AS compute, sum(amount) AS amount, uniqExact(day) AS days FROM ${VENDOR_COSTS_TABLE} FINAL
		WHERE ${t} AND ${CLOUD_SOURCES} AND day >= '${day(first)}' AND day <= '${day(last)}' AND project != ''
		GROUP BY project, item ORDER BY amount DESC LIMIT 5000`;
	if (!query.includes(t)) throw new Error("A compute bill query was about to run without its tenant filter.");
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	if (err) {
		if (!/UNKNOWN_TABLE|doesn't exist/i.test(String(err))) consoleLog(`Compute bill query failed: ${String(err).slice(0, 300)}`);
		return { compute: [], services: [] };
	}
	const compute = new Map<string, number>();
	const services: ServiceBillInput[] = [];
	const rows = Array.isArray(data) ? (data as Row[]) : [];
	// Every line is spread over the days the bill covers (the most any line
	// has), so a charge on one day is not taken for a daily rate, and a bill
	// connected three days ago is not divided by seven.
	const coveredDays = Math.min(BILL_DAYS, Math.max(1, ...rows.map((r) => n0(r.days))));
	const hoursOfBill = coveredDays * 24;
	for (const r of rows) {
		const project = str(r.project);
		const item = str(r.item);
		const perHour = n0(r.amount) / hoursOfBill;
		if (!project || perHour <= 0 || CLOUD_AI_SERVICE.test(item)) continue;
		if (r.compute === true || r.compute === 1 || r.compute === "1") compute.set(project, (compute.get(project) ?? 0) + perHour);
		else services.push({ project, service: item || "(no service)", perHour });
	}
	return { compute: Array.from(compute.entries()).map(([project, perHour]) => ({ project, perHour })), services };
}

function toPod(r: Row, percentiles: Map<string, Row>): PodInput {
	const uid = str(r.uid);
	const pod = str(r.pod);
	const named = workloadOf(r);
	const inferred = named ? null : inferWorkload(pod);
	const workload = named ? { name: named.name, inferred: false } : inferred ? { name: inferred.name, inferred: true } : null;
	const p = percentiles.get(uid);
	return {
		uid,
		pod,
		namespace: str(r.namespace),
		node: str(r.node),
		cluster: str(r.cluster),
		workload,
		hours: n0(r.hours),
		cpuChargedHours: n0(r.cpuChargedHours),
		memChargedHours: n0(r.memChargedHours),
		cpuUsedHours: n0(r.cpuUsedHours),
		memUsedHours: n0(r.memUsedHours),
		cpuRequest: n0(r.cpuRequest),
		memRequest: n0(r.memRequest),
		hasRequests: r.hasRequests === true || r.hasRequests === 1 || r.hasRequests === "1",
		cpuP95: p ? nullable(p.cpuP95) : null,
		memP50: p ? nullable(p.memP50) : null,
		memMax: p ? nullable(p.memMax) : null,
	};
}

/** How long a compute-cost report is reused: its data is hourly, and building it reads tens of millions of metric rows. */
export const COMPUTE_COST_CACHE_MS = 10 * 60 * 1000;
const roundDown = (d: Date) => new Date(Math.floor(d.getTime() / COMPUTE_COST_CACHE_MS) * COMPUTE_COST_CACHE_MS);

/**
 * The compute cost report for a window, shared for COMPUTE_COST_CACHE_MS by
 * every caller and pod (Finance, the command centers, cost of code, entity
 * cost, investigations). The window's ends are rounded down to that step, so
 * repeated loads of "the last 30 days" hit the same entry; the key holds the
 * tenant, so tenants never share one. Rate changes show within the step.
 */
export async function readComputeCosts(tenantId: string, window: { start: Date; end: Date }): Promise<ComputeCostReport> {
	const start = roundDown(window.start);
	const end = roundDown(window.end);
	const key = `compute-cost:v1:${tenantId}:${start.getTime()}:${end.getTime()}`;
	return cachedJson(key, COMPUTE_COST_CACHE_MS, () => buildComputeCosts(tenantId, { start, end }));
}

async function buildComputeCosts(tenantId: string, window: { start: Date; end: Date }): Promise<ComputeCostReport> {
	const w = clampCompute({ since: window.start, until: window.end });
	const requestRows = (rows: Row[]): RequestRow[] =>
		rows.map((r) => ({ app: str(r.app), key: str(r.key), requests: n0(r.requests), durationNs: n0(r.durationNs) })).filter((r) => r.app);
	const [podRows, percentileRows, nodeRows, hostRows, serviceRows, bill, overrides, totalRows, routeRows, customerRows] = await Promise.all([
		read(tenantId, buildPodHoursQuery(w)),
		read(tenantId, buildPodPercentilesQuery(w)),
		read(tenantId, buildNodeHoursQuery(w)),
		read(tenantId, buildHostHoursQuery(w)).catch(() => [] as Row[]),
		read(tenantId, buildPodServicesQuery(w)).catch(() => [] as Row[]),
		readBillLines(tenantId, w.until),
		getComputeRates(tenantId),
		// The split is extra: a project whose traces cannot be read still gets its costs.
		read(tenantId, buildRequestTotalsQuery(w)).catch(() => [] as Row[]),
		read(tenantId, buildRequestSplitQuery(w, "route")).catch(() => [] as Row[]),
		read(tenantId, buildRequestSplitQuery(w, "customer")).catch(() => [] as Row[]),
	]);
	const percentiles = new Map(percentileRows.map((r) => [str(r.uid), r]));
	const pods = podRows.slice(0, MAX_COST_PODS).map((r) => toPod(r, percentiles));
	const nodes: NodeInput[] = nodeRows.slice(0, MAX_COST_NODES).map((r) => ({
		node: str(r.node),
		cluster: str(r.cluster),
		hours: n0(r.hours),
		cpuHours: n0(r.cpuHours),
		memHours: n0(r.memHours),
	}));
	const hosts: HostInput[] = hostRows.slice(0, MAX_COST_HOSTS).map((r) => ({
		host: str(r.host),
		hours: n0(r.hours),
		coreHours: n0(r.coreHours),
		memHours: n0(r.memHours),
		cores: n0(r.cores),
		memBytes: n0(r.mem),
	}));
	const services = new Map<string, string>();
	const hostServices = new Map<string, string[]>();
	for (const r of serviceRows) {
		const key = str(r.pod);
		if (!key) continue;
		if (str(r.service)) services.set(key, str(r.service));
		if (Array.isArray(r.services)) hostServices.set(key, (r.services as unknown[]).map(str).filter(Boolean));
	}
	const report = allocate({
		window: { start: w.since, end: w.until },
		hours: (w.until.getTime() - w.since.getTime()) / 3_600_000,
		pods,
		nodes,
		services,
		bills: bill.compute,
		serviceBills: bill.services,
		hosts,
		hostServices,
		overrides,
		truncated: podRows.length > MAX_COST_PODS || nodeRows.length > MAX_COST_NODES || hostRows.length > MAX_COST_HOSTS,
	});
	const totals: RequestTotal[] = totalRows.map((r) => ({ app: str(r.app), requests: n0(r.requests), durationNs: n0(r.durationNs) }));
	const customers = requestRows(customerRows);
	const names = customers.some((c) => c.key) ? await customerNames(tenantId).catch(() => new Map<string, string>()) : new Map<string, string>();
	report.requests = splitByRequests({ apps: report.apps, hours: report.hours, totals, routes: requestRows(routeRows), customers, names });
	return report;
}

/** "What runs at the peak" for one workload's pods, over the window (clamped to seven days). */
export async function readPeak(tenantId: string, window: { start: Date; end: Date }, pods: string[]): Promise<PeakReport> {
	const w = clampCompute({ since: window.start, until: window.end });
	const [readings, usualRows] = await Promise.all([
		read(tenantId, buildPeakReadingsQuery(w, pods, PEAKS_PER_POD)),
		read(tenantId, buildUsualRequestsQuery(w, pods)),
	]);
	const peaks = readings
		.map((r) => ({ pod: str(r.pod), atMs: n0(r.atMs), memoryBytes: n0(r.memory), median: n0(r.median) }))
		.filter((r) => r.pod && r.atMs > 0);
	const counts = (rows: Row[]) => rows.map((r) => ({ key: str(r.key), requests: n0(r.requests) })).filter((c) => c.key);
	const atPeak = peaks.length ? await read(tenantId, buildInFlightQuery(peaks)) : [];
	const medianByPod = new Map(peaks.map((p) => [p.pod, p.median]));
	return comparePeak(
		peaks.map((p) => ({ pod: p.pod, at: new Date(p.atMs).toISOString(), memoryBytes: p.memoryBytes })),
		Array.from(medianByPod.values()).filter((v) => v > 0),
		counts(atPeak),
		counts(usualRows)
	);
}
