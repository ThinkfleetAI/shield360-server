// SHIELD: cost to run each app — Costs → Apps. Types and the pure arithmetic
// that turns the three ledgers into one row per app. Nothing here reaches a
// database, the network or a secret, so it is safe in the browser and every
// figure can be tested by hand.
//
// An app here is a product (Base316, ServFlo, ...), made of the services that
// run in its namespace (`base316-prod` → `base316`) or share its name
// (`base316-api`). Its figures, for the period:
//
//   compute   the Compute ledger's cost for each of its services (pods ×
//             rate, plus bill lines the Compute tab already names after the
//             service): the same numbers as Costs → Compute. That ledger
//             reads at most its last seven days; a longer period is
//             projected at that pace and says so.
//   ai        the Apps AI ledger: tokens × the model's price from each of its
//             services' traces (app-cost.ts), the same rows the AI total uses.
//   shared    the cloud bill the Compute ledger did not charge to an app:
//               1. bill lines tagged with the app (cost allocation tag, or a
//                  project/account named after it) go to it directly;
//               2. untagged lines and lines tagged with the cluster, less the
//                  pods' compute (which is the part of the nodes' bill the
//                  pods used), form a pool split by each app's share of
//                  compute. Labeled "allocated".
//             AI services on the cloud bill (Bedrock, Vertex, ...) are left
//             out: the AI ledger counts them.
//
// It reconciles: the period's cloud bill (without AI services) = Σ compute +
// Σ shared + unallocated, to the cent. Unallocated is what no rule gives an
// app: lines tagged with something that is not an app or cluster, the pool
// when no app has compute to split it by, the gap between the Compute tab's
// seven-day average of the bill lines it names after apps and this period's
// bill, less any part of the pods' estimate above the untagged bill.

/** Hours in an average month, for the monthly run-rate (the Compute tab uses the same). */
export const HOURS_PER_MONTH = 730;
/** Bill lines shown for one app's tagged share or the unallocated part. */
export const MAX_LINES_SHOWN = 5;
/** Below this period length the bill is read as a daily rate from the last complete days. */
export const BILL_RATE_DAYS = 7;
/** The key of Kubernetes' own namespaces and add-ons: shown as one row, never as an app. */
export const PLATFORM_KEY = "(platform)";
/** The key of model calls whose spans name no service. */
export const UNNAMED_KEY = "";

/** Namespaces that run the cluster, not an app. */
const PLATFORM_NAMESPACES = new Set([
	"kube-system",
	"kube-public",
	"kube-node-lease",
	"default",
	"amazon-cloudwatch",
	"aws-observability",
	"amazon-guardduty",
	"cert-manager",
	"ingress-nginx",
	"karpenter",
	"external-dns",
	"external-secrets",
	"keda",
	"metrics-server",
	"monitoring",
	"calico-system",
	"tigera-operator",
	"gatekeeper-system",
]);
/** Namespace suffixes that name an environment, not a product (app-aliases.ts uses the same). */
const ENV_SUFFIX = /-(prod|production|staging|stage|qa|dev|development|test|preview)$/;

const lower = (v: string) => v.trim().toLowerCase();
const cents = (v: number) => Math.round(v * 100);
const fromCents = (v: number) => v / 100;

/** The app (product) a namespace belongs to: its name without an environment suffix; PLATFORM_KEY for the cluster's own. */
export function productOfNamespace(namespace: string): string {
	const ns = lower(namespace);
	if (!ns) return "";
	if (PLATFORM_NAMESPACES.has(ns) || ns.startsWith("kube-")) return PLATFORM_KEY;
	return ns.replace(ENV_SUFFIX, "") || ns;
}

/**
 * The app a service belongs to when nothing in Kubernetes says: the longest
 * known app whose name it is or starts (`base316-api` → `base316`), else its
 * own name without an environment suffix.
 */
export function productOfService(service: string, known: Iterable<string>): string {
	const s = lower(service);
	if (!s) return UNNAMED_KEY;
	let best = "";
	for (const key of Array.from(known)) {
		if (!key || key === PLATFORM_KEY) continue;
		if ((s === key || s.startsWith(`${key}-`)) && key.length > best.length) best = key;
	}
	return best || s.replace(ENV_SUFFIX, "") || s;
}

/** A bill project that names nothing: no tag, the tag's "(untagged)", or an AWS account number. */
export function isUntagged(project: string): boolean {
	const p = project.trim();
	return !p || p === "(untagged)" || p === "(none)" || /^\d{12}$/.test(p);
}

// ---- inputs (what the reads hand over; plain data)

/** One Compute-ledger app (AppComputeCost, the fields used here). */
export type ComputeAppInput = { app: string; namespaces: string[]; pods: number; cost: number; servicesCost: number; serversCost: number };

export type ComputeInput = {
	apps: ComputeAppInput[];
	/** Cluster names and the bill project each one's rate came from. */
	clusters: { cluster: string; billProject: string | null; requestsKnown: boolean; capacityKnown: boolean; pods: number }[];
	/** Hours the Compute ledger covered (at most seven days). */
	hours: number;
	idle: number;
	overhead: number;
	empty: boolean;
};

/** One service's priced model usage in the period (AI ledger). */
export type AiInput = { app: string; amount: number; calls: number };

/** One line of the cloud bill (not AI services), its amount for the period. */
export type BillLine = { project: string; service: string; amount: number };

export type BillInput = {
	connected: boolean;
	lines: BillLine[];
	/** AI services on the bill for the period: counted by the AI ledger, not here. */
	aiServices: number;
	/** First and last bill day read, and how many days had a bill. */
	from: string;
	to: string;
	billedDays: number;
	/** What those days billed, before a short period's rate is applied (AI services included): the Cloud tab's figure for them. */
	billedTotal: number;
	/** The period is shorter than BILL_RATE_DAYS, so its bill is the daily rate of the last days read. */
	rate: boolean;
};

export type TotalCostInput = {
	window: { start: Date; end: Date };
	compute: ComputeInput | null;
	ai: AiInput[] | null;
	bill: BillInput | null;
	/** The unnamed-cluster key the Compute ledger uses. */
	unnamedCluster: string;
};

// ---- the report

export type AppTotalService = {
	service: string;
	namespaces: string[];
	pods: number;
	compute: number;
	ai: number;
	aiCalls: number;
};

export type AppTotalRow = {
	/** Product key: a namespace without its environment, PLATFORM_KEY, or UNNAMED_KEY. */
	key: string;
	kind: "app" | "platform" | "unnamed";
	namespaces: string[];
	services: AppTotalService[];
	compute: number;
	ai: number;
	aiCalls: number;
	/** sharedTagged + sharedAllocated. */
	shared: number;
	/** Bill lines tagged with this app. */
	sharedTagged: number;
	/** Its share of the untagged pool, by compute share. */
	sharedAllocated: number;
	/** Its compute as a share of all apps' compute (0..1); null when no app has compute. */
	computeShare: number | null;
	taggedLines: BillLine[];
	total: number;
	monthly: number;
};

export type AppTotalReport = {
	window: { start: string; end: string };
	hours: number;
	currency: "USD";
	apps: AppTotalRow[];
	totals: { total: number; compute: number; ai: number; aiCalls: number; shared: number; sharedTagged: number; sharedAllocated: number; unallocated: number; monthly: number };
	compute: {
		available: boolean;
		empty: boolean;
		/** The period is longer than the Compute ledger reads; its figures are projected from `hours`. */
		projected: boolean;
		hours: number;
		requestsMissing: boolean;
		capacityMissing: boolean;
		unnamedCluster: boolean;
	};
	ai: { available: boolean };
	bill: {
		available: boolean;
		connected: boolean;
		rate: boolean;
		from: string;
		to: string;
		billedDays: number;
		billedTotal: number;
		/** The period's cloud bill without AI services: what reconciles. */
		amount: number;
		aiServices: number;
		/** Untagged and cluster lines less the pods' compute: what is split by compute share. */
		pool: number;
		/** No line is tagged with an app: every shared figure is allocated by compute share. */
		untagged: boolean;
		unallocated: { taggedElsewhere: number; noCompute: number; overEstimate: number; drift: number };
		taggedElsewhere: BillLine[];
	};
};

const sumBy = <T>(rows: T[], pick: (r: T) => number) => rows.reduce((s, r) => s + pick(r), 0);

const topLines = (lines: BillLine[]) =>
	[...lines]
		.sort((a, b) => b.amount - a.amount)
		.slice(0, MAX_LINES_SHOWN)
		.map((l) => ({ ...l, amount: fromCents(cents(l.amount)) }));

/**
 * Splits `amount` cents over `weights` so the parts are whole cents that add
 * up to it exactly (largest remainder). Every weight ≥ 0; all zero → all zero.
 */
export function splitCents(amount: number, weights: number[]): number[] {
	const total = weights.reduce((s, w) => s + Math.max(0, w), 0);
	if (amount <= 0 || total <= 0) return weights.map(() => 0);
	const exact = weights.map((w) => (Math.max(0, w) / total) * amount);
	const parts = exact.map((v) => Math.floor(v));
	let left = amount - parts.reduce((s, v) => s + v, 0);
	const order = exact.map((v, i) => ({ i, r: v - Math.floor(v) })).sort((a, b) => b.r - a.r || a.i - b.i);
	for (let k = 0; left > 0 && k < order.length; k++, left--) parts[order[k].i] += 1;
	return parts;
}

type Acc = { key: string; namespaces: Set<string>; services: Map<string, AppTotalService>; tagged: BillLine[] };

/** Builds the Apps tab's report from the three ledgers. Pure. */
export function composeAppTotals(input: TotalCostInput): AppTotalReport {
	const hours = Math.max(0, (input.window.end.getTime() - input.window.start.getTime()) / 3_600_000);
	const compute = input.compute;
	// The Compute ledger reads at most seven days: a longer period is its pace × the period.
	const projected = !!compute && compute.hours > 0 && hours - compute.hours > 1;
	const factor = projected && compute ? hours / compute.hours : 1;

	// ---- services into apps
	const apps = new Map<string, Acc>();
	const accOf = (key: string) => {
		const found = apps.get(key);
		if (found) return found;
		const acc: Acc = { key, namespaces: new Set(), services: new Map(), tagged: [] };
		apps.set(key, acc);
		return acc;
	};
	const serviceOf = (acc: Acc, name: string) => {
		const found = acc.services.get(name);
		if (found) return found;
		const s: AppTotalService = { service: name, namespaces: [], pods: 0, compute: 0, ai: 0, aiCalls: 0 };
		acc.services.set(name, s);
		return s;
	};

	const computeApps = compute?.apps ?? [];
	const serviceProduct = new Map<string, string>();
	// Products named by namespaces first, so a service with no namespace can join one by name.
	const namespaced = computeApps.map((a) => {
		const keys = a.namespaces.map(productOfNamespace).filter(Boolean);
		return { a, key: keys.find((k) => k !== PLATFORM_KEY) ?? keys[0] ?? null };
	});
	const known = new Set(namespaced.map((n) => n.key).filter((k): k is string => !!k));
	let podCents = 0;
	for (const { a, key } of namespaced) {
		const product = key ?? productOfService(a.app, known);
		serviceProduct.set(a.app, product);
		known.add(product);
		const acc = accOf(product);
		a.namespaces.forEach((ns) => acc.namespaces.add(ns));
		const s = serviceOf(acc, a.app);
		s.namespaces = Array.from(new Set([...s.namespaces, ...a.namespaces])).sort();
		s.pods += a.pods;
		s.compute += fromCents(cents(a.cost * factor));
		podCents += cents(Math.max(0, a.cost - a.servicesCost - a.serversCost) * factor);
	}
	for (const row of input.ai ?? []) {
		if (!(row.amount > 0) && !(row.calls > 0)) continue;
		const product = serviceProduct.get(row.app) ?? productOfService(row.app, known);
		const s = serviceOf(accOf(product), row.app);
		s.ai += row.amount;
		s.aiCalls += row.calls;
	}

	// ---- the bill, line by line
	const bill = input.bill;
	const lines = bill?.connected ? bill.lines.filter((l) => l.amount !== 0) : [];
	// What the Compute ledger names after an app: its own name, or a namespace only it runs in.
	const computeNamed = new Set(computeApps.map((a) => lower(a.app)));
	const nsApps = new Map<string, Set<string>>();
	for (const a of computeApps)
		for (const ns of a.namespaces) {
			const set = nsApps.get(lower(ns)) ?? new Set<string>();
			set.add(a.app);
			nsApps.set(lower(ns), set);
		}
	nsApps.forEach((set, ns) => {
		if (set.size === 1) computeNamed.add(ns);
	});
	const clusterNamed = new Set<string>();
	for (const c of compute?.clusters ?? []) {
		if (c.cluster && c.cluster !== input.unnamedCluster) clusterNamed.add(lower(c.cluster));
		if (c.billProject) clusterNamed.add(lower(c.billProject));
	}
	const productByName = new Map<string, string>();
	apps.forEach((acc, key) => {
		if (key === PLATFORM_KEY || key === UNNAMED_KEY) return;
		productByName.set(key, key);
		acc.namespaces.forEach((ns) => productByName.set(lower(ns), key));
	});
	const productForProject = (project: string) => {
		const p = lower(project);
		return productByName.get(p) ?? productByName.get(p.replace(ENV_SUFFIX, "")) ?? null;
	};

	let billCents = 0;
	let poolLineCents = 0;
	const elsewhere: BillLine[] = [];
	let elsewhereCents = 0;
	let anyTagged = false;
	for (const line of lines) {
		const c = cents(line.amount);
		billCents += c;
		if (isUntagged(line.project)) {
			poolLineCents += c;
			continue;
		}
		const p = lower(line.project);
		if (computeNamed.has(p)) {
			// The Compute tab already charges this line to the app (its services or servers column).
			anyTagged = true;
			continue;
		}
		if (clusterNamed.has(p)) {
			poolLineCents += c;
			continue;
		}
		const product = productForProject(line.project);
		if (product) {
			anyTagged = true;
			apps.get(product)!.tagged.push(line);
			continue;
		}
		elsewhereCents += c;
		elsewhere.push(line);
	}

	// ---- rows
	const accs = Array.from(apps.values());
	const computeCentsOf = (acc: Acc) => sumBy(Array.from(acc.services.values()), (s) => cents(s.compute));
	const computeCents = accs.map(computeCentsOf);
	const computeTotalCents = computeCents.reduce((s, v) => s + v, 0);
	const poolRaw = bill?.connected ? poolLineCents - podCents : 0;
	const poolCents = Math.max(0, poolRaw);
	const overCents = bill?.connected ? Math.max(0, -poolRaw) : 0;
	const allocated = computeTotalCents > 0 ? splitCents(poolCents, computeCents) : accs.map(() => 0);
	const noComputeCents = computeTotalCents > 0 ? 0 : poolCents;

	const rows: AppTotalRow[] = accs.map((acc, i) => {
		const services = Array.from(acc.services.values())
			.map((s) => ({ ...s, compute: fromCents(cents(s.compute)), ai: Math.round(s.ai * 1e6) / 1e6 }))
			.sort((a, b) => b.compute + b.ai - (a.compute + a.ai) || a.service.localeCompare(b.service));
		const taggedCents = sumBy(acc.tagged, (l) => cents(l.amount));
		const computeAmt = fromCents(computeCents[i]);
		const ai = Math.round(sumBy(services, (s) => s.ai) * 1e6) / 1e6;
		const shared = fromCents(taggedCents + allocated[i]);
		const total = Math.round((computeAmt + ai + shared) * 1e6) / 1e6;
		return {
			key: acc.key,
			kind: acc.key === PLATFORM_KEY ? "platform" : acc.key === UNNAMED_KEY ? "unnamed" : "app",
			namespaces: Array.from(acc.namespaces).sort(),
			services,
			compute: computeAmt,
			ai,
			aiCalls: sumBy(services, (s) => s.aiCalls),
			shared,
			sharedTagged: fromCents(taggedCents),
			sharedAllocated: fromCents(allocated[i]),
			computeShare: computeTotalCents > 0 ? Math.round((computeCents[i] / computeTotalCents) * 10000) / 10000 : null,
			taggedLines: topLines(acc.tagged),
			total,
			monthly: hours > 0 ? Math.round(((total * HOURS_PER_MONTH) / hours) * 100) / 100 : 0,
		};
	});
	rows.sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));

	const sharedCents = sumBy(rows, (r) => cents(r.shared));
	const unallocatedCents = bill?.connected ? billCents - computeTotalCents - sharedCents : 0;
	const totalAmount = sumBy(rows, (r) => r.total);
	const aiTotal = Math.round(sumBy(rows, (r) => r.ai) * 1e6) / 1e6;
	return {
		window: { start: input.window.start.toISOString(), end: input.window.end.toISOString() },
		hours: Math.round(hours * 100) / 100,
		currency: "USD",
		apps: rows,
		totals: {
			total: Math.round(totalAmount * 100) / 100,
			compute: fromCents(computeTotalCents),
			ai: aiTotal,
			aiCalls: sumBy(rows, (r) => r.aiCalls),
			shared: fromCents(sharedCents),
			sharedTagged: fromCents(sumBy(rows, (r) => cents(r.sharedTagged))),
			sharedAllocated: fromCents(sumBy(rows, (r) => cents(r.sharedAllocated))),
			unallocated: fromCents(unallocatedCents),
			monthly: hours > 0 ? Math.round(((totalAmount * HOURS_PER_MONTH) / hours) * 100) / 100 : 0,
		},
		compute: {
			available: !!compute,
			empty: !compute || compute.empty,
			projected,
			hours: compute?.hours ?? 0,
			requestsMissing: !!compute?.clusters.some((c) => c.pods > 0 && !c.requestsKnown),
			capacityMissing: !!compute?.clusters.some((c) => !c.capacityKnown),
			unnamedCluster: !!compute?.clusters.some((c) => c.cluster === input.unnamedCluster),
		},
		ai: { available: input.ai !== null },
		bill: {
			available: bill !== null,
			connected: !!bill?.connected,
			rate: !!bill?.rate,
			from: bill?.from ?? "",
			to: bill?.to ?? "",
			billedDays: bill?.billedDays ?? 0,
			billedTotal: bill ? fromCents(cents(bill.billedTotal)) : 0,
			amount: fromCents(billCents),
			aiServices: bill ? fromCents(cents(bill.aiServices)) : 0,
			pool: fromCents(poolCents),
			untagged: !!bill?.connected && !anyTagged,
			unallocated: {
				taggedElsewhere: fromCents(elsewhereCents),
				noCompute: fromCents(noComputeCents),
				overEstimate: fromCents(overCents),
				drift: fromCents(unallocatedCents - elsewhereCents - noComputeCents + overCents),
			},
			taggedElsewhere: topLines(elsewhere),
		},
	};
}

/** The Compute tab, showing only these services (validated where it is read). */
export function computeHref(services: string[]): string {
	const params = new URLSearchParams({ tab: "compute" });
	if (services.length) params.set("apps", services.join(","));
	return `/costs?${params.toString()}`;
}

/** At most this many services in a Compute-tab focus link. */
export const MAX_FOCUS_APPS = 50;
