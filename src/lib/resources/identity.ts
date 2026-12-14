// SHIELD: resource merging — one identity for a running thing that several
// sources describe. Pure and client-safe: no imports.
//
// Telemetry about the same pod, host, container, function, service or
// process arrives from several places: an SDK, the collector or its node
// agent, eBPF (OBI, Tetragon), Edge, Kubernetes metadata, browser monitoring
// and the device collector. Each arrives with its own resource attributes (a
// "fragment"). This file says which fragments are the same resource, from
// OpenTelemetry semantic-convention attributes only, with no setup.
//
// Identity per resource type, strongest first. A strong identifier names one
// thing on its own; a weak one is only a name.
//
//   pod        strong  k8s.pod.uid
//              weak    k8s.cluster.name / k8s.namespace.name / k8s.pod.name
//   container  strong  container.id
//              weak    k8s.pod.uid / k8s.container.name, else host / container.name
//   host       strong  host.id, k8s.node.uid, cluster / k8s.node.name (only with a cluster)
//              weak    host.name, else k8s.node.name
//   function   strong  cloud.resource_id, faas.id, faas.instance
//              weak    faas.name
//   service    strong  service.namespace / service.name / deployment.environment
//              (an unknown_service name is never an identity)
//   process    strong  host / process.pid / process.creation.time
//              weak    host / process.pid (pids are reused)
//
// How fragments merge (mergeFragments):
//
//   1. Fragments that share any strong identifier are one resource, and so,
//      transitively, is anything else sharing one of theirs.
//   2. A fragment with only a weak identifier joins a resource only when the
//      match is unique: exactly one resource carries that name in a
//      compatible cloud context (cloud.provider and cloud.account.id agree,
//      or one side does not say). Two names in different clouds, or a name
//      that two resources with different strong identifiers both carry, never
//      merge. Such a fragment stands as its own resource and is marked
//      ambiguous when more than one resource could have been meant.
//   3. A weak match never joins two resources that already have strong
//      identifiers: strong identity always wins.
//
// The result does not depend on the order fragments arrive in. Merged
// attributes keep every value each source reported: a conflict is shown, not
// settled by picking one.

export const RESOURCE_TYPES = ["service", "host", "pod", "container", "function", "process"] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

/** Where a fragment came from, as people know the sources. */
export const RESOURCE_SOURCES = ["sdk", "collector", "kubernetes", "ebpf", "edge", "browser", "device"] as const;
export type ResourceSource = (typeof RESOURCE_SOURCES)[number];

export type Attrs = Readonly<Record<string, string>>;

export type Identity = {
	type: ResourceType;
	/** Strong identifiers, `rule=value`, primary first. */
	strong: string[];
	/** The weak identifier (a name), when there is one. */
	weak: string | null;
	/** Cloud provider and account, when known; weak matches must agree on them. */
	context: { provider: string; account: string };
	/** What people call it. */
	label: string;
};

const val = (a: Attrs, key: string) => (typeof a[key] === "string" ? a[key].trim() : "");
const first = (a: Attrs, ...keys: string[]) => {
	for (const k of keys) {
		const v = val(a, k);
		if (v) return v;
	}
	return "";
};

/** deployment.environment as Services and APM name it: missing, local and default_environment read as default. */
export function environmentOf(a: Attrs): string {
	const env = first(a, "deployment.environment.name", "deployment.environment");
	if (!env || env.toLowerCase() === "local" || env === "default_environment") return "default";
	return env;
}

const cluster = (a: Attrs) => first(a, "k8s.cluster.uid", "k8s.cluster.name");

/** The host a fragment runs on, as one identifier (strong when it can be), for processes and containers. */
function hostRef(a: Attrs): string {
	const id = val(a, "host.id");
	if (id) return `host.id=${id}`;
	const node = val(a, "k8s.node.uid");
	if (node) return `k8s.node.uid=${node}`;
	return first(a, "host.name", "k8s.node.name");
}

/**
 * The identity of the `type` resource a fragment's attributes describe, or
 * null when they do not describe one (no identifying attribute at all).
 * One fragment can describe several resources at once (a pod on a host), so
 * identity is always asked for one type.
 */
export function identify(type: ResourceType, a: Attrs): Identity | null {
	const context = { provider: val(a, "cloud.provider").toLowerCase(), account: val(a, "cloud.account.id") };
	const strong: string[] = [];
	let weak: string | null = null;
	let label = "";

	if (type === "pod") {
		const uid = val(a, "k8s.pod.uid");
		const name = val(a, "k8s.pod.name");
		const ns = val(a, "k8s.namespace.name");
		if (uid) strong.push(`k8s.pod.uid=${uid}`);
		if (name && ns) weak = `pod=${cluster(a)}/${ns}/${name}`;
		label = name || uid;
	} else if (type === "container") {
		const id = val(a, "container.id");
		const podUid = val(a, "k8s.pod.uid");
		const k8sName = val(a, "k8s.container.name");
		const name = val(a, "container.name");
		if (id) strong.push(`container.id=${id}`);
		if (podUid && k8sName) weak = `container=${podUid}/${k8sName}`;
		else if (name && hostRef(a)) weak = `container=${hostRef(a)}/${name}`;
		label = name || k8sName || id.slice(0, 12);
	} else if (type === "host") {
		const id = val(a, "host.id");
		const nodeUid = val(a, "k8s.node.uid");
		const node = val(a, "k8s.node.name");
		const c = cluster(a);
		if (id) strong.push(`host.id=${id}`);
		if (nodeUid) strong.push(`k8s.node.uid=${nodeUid}`);
		if (node && c) strong.push(`k8s.node=${c}/${node}`);
		const name = first(a, "host.name", "k8s.node.name");
		if (name) weak = `host.name=${name.toLowerCase()}`;
		label = name || id;
	} else if (type === "function") {
		const rid = val(a, "cloud.resource_id");
		const fid = val(a, "faas.id");
		const instance = val(a, "faas.instance");
		const name = val(a, "faas.name");
		if (rid) strong.push(`cloud.resource_id=${rid}`);
		if (fid) strong.push(`faas.id=${fid}`);
		if (instance) strong.push(`faas.instance=${instance}`);
		if (name) weak = `faas.name=${val(a, "cloud.region")}/${name}`;
		label = name || rid || fid;
	} else if (type === "service") {
		const name = val(a, "service.name");
		if (name && !name.startsWith("unknown_service")) strong.push(`service=${val(a, "service.namespace")}/${name}/${environmentOf(a)}`);
		label = name;
	} else {
		const pid = val(a, "process.pid");
		const host = hostRef(a);
		const started = first(a, "process.creation.time", "process.start_time");
		if (pid && host && started) strong.push(`process=${host}/${pid}/${started}`);
		if (pid && host) weak = `process=${host}/${pid}`;
		label = first(a, "process.executable.name", "process.command") || pid;
	}

	if (!strong.length && !weak) return null;
	return { type, strong, weak, context, label };
}

const has = (a: Attrs, key: string) => val(a, key) !== "";
/** The collector receivers that read Kubernetes itself (the kubelet, the API server, its events). */
const KUBERNETES_SCOPE = /kubeletstats|k8scluster|k8sevents|k8sobjects|k8s_events/;
/** Any other collector receiver. */
const COLLECTOR_SCOPE = /receiver|hostmetrics|filelog|journald|docker/;

/**
 * Which sources a fragment came from, from its own markers: eBPF (OBI's
 * shield360.telemetry.source, Tetragon's log.source), Edge, browser
 * monitoring, the device collector's enrolled id, an SDK's telemetry.sdk.name,
 * and Kubernetes (the kubelet, cluster and events receivers). Anything else a
 * collector receiver produced is "collector". `scopes` are the instrumentation
 * scope names the fragment's records carried.
 */
export function sourcesOf(a: Attrs, scopes: readonly string[] = []): ResourceSource[] {
	const out = new Set<ResourceSource>();
	const sdk = val(a, "telemetry.sdk.name").toLowerCase();
	const logSource = val(a, "log.source").toLowerCase();
	if (val(a, "shield360.telemetry.source") === "ebpf" || logSource === "tetragon" || /^(obi|beyla|opentelemetry-ebpf)/.test(sdk)) out.add("ebpf");
	else if (sdk === "shield360-edge" || logSource === "waf") out.add("edge");
	else if (val(a, "shield360.source") === "browser" || val(a, "telemetry.sdk.language") === "webjs") out.add("browser");
	else if (has(a, "shield360.collector.id")) out.add("device");
	else if (sdk) out.add("sdk");
	if (logSource === "k8s_event") out.add("kubernetes");
	for (const scope of scopes) {
		const s = scope.toLowerCase();
		if (KUBERNETES_SCOPE.test(s)) out.add("kubernetes");
		else if (!sdk && COLLECTOR_SCOPE.test(s)) out.add("collector");
	}
	if (!out.size) out.add("collector");
	return RESOURCE_SOURCES.filter((s) => out.has(s));
}

// ── Merging ─────────────────────────────────────────────────────────────

export type Fragment = {
	attrs: Attrs;
	sources: ResourceSource[];
	lastSeen: string | null;
	/** Records it stands for. */
	count?: number;
};

export type MergedValue = { value: string; sources: ResourceSource[] };
export type MergedAttribute = { key: string; values: MergedValue[]; conflict: boolean };

export type Resource = {
	/** Stable: the smallest strong identifier, else the weak one. */
	id: string;
	type: ResourceType;
	label: string;
	/** Every name it was reported under (host.name, k8s.node.name, pod name, ...). */
	names: string[];
	identifiers: string[];
	sources: ResourceSource[];
	attributes: MergedAttribute[];
	/** The services (service.name) whose telemetry it carried. */
	services: string[];
	fragments: number;
	lastSeen: string | null;
	/** Some fragments joined by name alone (a unique weak match). */
	matchedByName: boolean;
	/** A name-only fragment that more than one resource could have been. */
	ambiguous: boolean;
};

/** The most values one attribute keeps, and the longest value. */
export const MAX_VALUES_PER_ATTRIBUTE = 5;
export const MAX_VALUE_LENGTH = 256;
/** The most services a resource lists. */
export const MAX_SERVICES = 20;

/** Attributes that name the resource, shown first. */
const IDENTIFYING = new Set([
	"service.namespace",
	"service.name",
	"deployment.environment",
	"host.id",
	"host.name",
	"k8s.node.uid",
	"k8s.node.name",
	"k8s.cluster.name",
	"k8s.cluster.uid",
	"k8s.namespace.name",
	"k8s.pod.uid",
	"k8s.pod.name",
	"container.id",
	"container.name",
	"cloud.provider",
	"cloud.account.id",
	"cloud.resource_id",
	"faas.id",
	"faas.instance",
	"faas.name",
	"process.pid",
]);

/**
 * The attributes that describe a resource of each type, by key prefix. A
 * fragment also carries what it runs on and what runs in it (a pod's
 * fragment names its node; a node agent's names each pod), which belong to
 * those resources, not this one, and would read as conflicts here.
 */
const ATTRIBUTE_SCOPE: Record<ResourceType, readonly string[]> = {
	host: ["host.", "os.", "cloud.provider", "cloud.platform", "cloud.region", "cloud.availability_zone", "cloud.account.id", "k8s.cluster.", "k8s.node."],
	pod: ["k8s.pod.", "k8s.namespace.", "k8s.deployment.", "k8s.statefulset.", "k8s.daemonset.", "k8s.replicaset.", "k8s.job.", "k8s.cronjob.", "k8s.node.name", "k8s.cluster.", "cloud."],
	container: ["container.", "k8s.container.", "k8s.pod.uid", "k8s.pod.name"],
	function: ["faas.", "cloud."],
	service: ["service.namespace", "service.name", "service.version", "deployment."],
	process: ["process.", "host.id", "host.name"],
};

/** Whether `key` describes a `type` resource. */
export const describes = (type: ResourceType, key: string) => ATTRIBUTE_SCOPE[type].some((prefix) => (prefix.endsWith(".") ? key.startsWith(prefix) : key === prefix));

/** Keys never shown, whatever a sender put in them. */
const SENSITIVE_KEY = /pass(word)?|secret|token|api[._-]?key|authorization|cookie|credential|licen[cs]e[._-]?key|command_args|command_line/i;

const compatible = (x: Identity["context"], y: Identity["context"]) =>
	(!x.provider || !y.provider || x.provider === y.provider) && (!x.account || !y.account || x.account === y.account);

const compare = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
const later = (x: string | null, y: string | null) => (!x ? y : !y ? x : x > y ? x : y);

function namesOf(type: ResourceType, a: Attrs): string[] {
	if (type === "host") return [val(a, "host.name"), val(a, "k8s.node.name")].filter(Boolean);
	if (type === "pod") return [val(a, "k8s.pod.name")].filter(Boolean);
	if (type === "container") return [val(a, "container.name"), val(a, "k8s.container.name")].filter(Boolean);
	if (type === "function") return [val(a, "faas.name")].filter(Boolean);
	if (type === "service") return [val(a, "service.name")].filter(Boolean);
	return [val(a, "process.executable.name")].filter(Boolean);
}

/**
 * Merges the fragments that describe the same `type` resource. Fragments
 * that describe no such resource are left out. Deterministic: the same
 * fragments in any order give the same resources, in the same order (newest
 * first, then by id).
 */
export function mergeFragments(type: ResourceType, fragments: readonly Fragment[]): Resource[] {
	return groupResources(type, fragments).map((g) => g.resource);
}

/** mergeFragments, with the input positions of the fragments each resource merged. */
export function groupResources(type: ResourceType, fragments: readonly Fragment[]): { resource: Resource; members: number[] }[] {
	const items = fragments
		.map((f, at) => ({ f, at, id: identify(type, f.attrs) }))
		.filter((x): x is { f: Fragment; at: number; id: Identity } => x.id !== null)
		// Order-independence: process fragments in a canonical order.
		.sort((x, y) => compare(JSON.stringify([x.id.strong, x.id.weak, Object.entries(x.f.attrs).sort()]), JSON.stringify([y.id.strong, y.id.weak, Object.entries(y.f.attrs).sort()])));

	// 1. Union-find over strong identifiers.
	const parent = items.map((_, i) => i);
	const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
	const union = (i: number, j: number) => {
		const a = find(i);
		const b = find(j);
		if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
	};
	const byStrong = new Map<string, number>();
	items.forEach((x, i) => {
		for (const key of x.id.strong) {
			const seen = byStrong.get(key);
			if (seen === undefined) byStrong.set(key, i);
			else union(i, seen);
		}
	});

	// The weak names each group with a strong identifier carries.
	const strongByWeak = new Map<string, { root: number; context: Identity["context"] }[]>();
	items.forEach((x, i) => {
		if (!x.id.strong.length || !x.id.weak) return;
		const list = strongByWeak.get(x.id.weak) || [];
		const root = find(i);
		if (!list.some((e) => e.root === root && e.context.provider === x.id.context.provider && e.context.account === x.id.context.account)) list.push({ root, context: x.id.context });
		strongByWeak.set(x.id.weak, list);
	});

	// 2. Name-only fragments: join a strong group when exactly one fits;
	// otherwise group with the name-only fragments of the same name and
	// context, and say when the name was ambiguous.
	const byName = new Map<number, boolean>();
	const ambiguousRoots = new Set<number>();
	const weakGroups = new Map<string, number>();
	items.forEach((x, i) => {
		if (x.id.strong.length || !x.id.weak) return;
		const candidates = Array.from(new Set((strongByWeak.get(x.id.weak) || []).filter((e) => compatible(e.context, x.id.context)).map((e) => find(e.root))));
		if (candidates.length === 1) {
			union(i, candidates[0]);
			byName.set(i, true);
			return;
		}
		// Name-only fragments that agree on the cloud context are one resource;
		// a fragment that does not say joins the only context there is.
		const contexts = Array.from(
			new Set(
				items
					.filter((y) => !y.id.strong.length && y.id.weak === x.id.weak && (y.id.context.provider || y.id.context.account))
					.map((y) => `${y.id.context.provider}|${y.id.context.account}`)
			)
		).sort();
		const own = `${x.id.context.provider}|${x.id.context.account}`;
		const ctx = x.id.context.provider || x.id.context.account ? own : contexts.length === 1 ? contexts[0] : own;
		const key = `${x.id.weak}#${ctx}`;
		const seen = weakGroups.get(key);
		if (seen === undefined) weakGroups.set(key, i);
		else union(i, seen);
		if (candidates.length > 1 || (!x.id.context.provider && !x.id.context.account && contexts.length > 1)) ambiguousRoots.add(i);
	});

	// 3. Build each group.
	const groups = new Map<number, number[]>();
	items.forEach((_, i) => {
		const r = find(i);
		groups.set(r, [...(groups.get(r) || []), i]);
	});

	const out: { resource: Resource; members: number[] }[] = [];
	groups.forEach((members) => {
		const strongIds = Array.from(new Set(members.flatMap((i) => items[i].id.strong))).sort();
		const weakIds = Array.from(new Set(members.map((i) => items[i].id.weak).filter((w): w is string => !!w))).sort();
		const sources = RESOURCE_SOURCES.filter((s) => members.some((i) => items[i].f.sources.includes(s)));
		const names = Array.from(new Set(members.flatMap((i) => namesOf(type, items[i].f.attrs)))).sort();
		let lastSeen: string | null = null;
		for (const i of members) lastSeen = later(lastSeen, items[i].f.lastSeen);
		// The label of the freshest fragment that has one.
		const labelled = members
			.map((i) => items[i])
			.filter((x) => x.id.label)
			.sort((x, y) => compare(y.f.lastSeen || "", x.f.lastSeen || "") || compare(x.id.label, y.id.label));
		const resource: Resource = {
			id: `${type}:${strongIds[0] || weakIds[0]}`,
			type,
			label: labelled[0]?.id.label || "",
			names,
			identifiers: [...strongIds, ...weakIds],
			sources,
			attributes: mergeAttributes(members.map((i) => items[i].f), type),
			services: Array.from(new Set(members.map((i) => val(items[i].f.attrs, "service.name")).filter(Boolean))).sort().slice(0, MAX_SERVICES),
			fragments: members.length,
			lastSeen,
			matchedByName: members.some((i) => byName.get(i)),
			ambiguous: members.some((i) => ambiguousRoots.has(i)),
		};
		out.push({ resource, members: members.map((i) => items[i].at).sort((x, y) => x - y) });
	});
	return out.sort((x, y) => compare(y.resource.lastSeen || "", x.resource.lastSeen || "") || compare(x.resource.id, y.resource.id));
}

/**
 * Every attribute the fragments reported, with every distinct value and the
 * sources that reported it. Identifying attributes first, then by key.
 * With `type`, only the attributes that describe that type. Sensitive keys
 * are never shown; values are cut at MAX_VALUE_LENGTH.
 */
export function mergeAttributes(fragments: readonly Fragment[], type?: ResourceType): MergedAttribute[] {
	const byKey = new Map<string, Map<string, Set<ResourceSource>>>();
	for (const f of fragments) {
		for (const [key, raw] of Object.entries(f.attrs)) {
			if (typeof raw !== "string" || !raw.trim() || SENSITIVE_KEY.test(key) || (type && !describes(type, key))) continue;
			const value = raw.trim().slice(0, MAX_VALUE_LENGTH);
			const values = byKey.get(key) || new Map<string, Set<ResourceSource>>();
			const sources = values.get(value) || new Set<ResourceSource>();
			for (const s of f.sources) sources.add(s);
			values.set(value, sources);
			byKey.set(key, values);
		}
	}
	return Array.from(byKey.entries())
		.sort(([x], [y]) => Number(IDENTIFYING.has(y)) - Number(IDENTIFYING.has(x)) || compare(x, y))
		.map(([key, values]) => {
			const list = Array.from(values.entries())
				.map(([value, sources]) => ({ value, sources: RESOURCE_SOURCES.filter((s) => sources.has(s)) }))
				.sort((x, y) => y.sources.length - x.sources.length || compare(x.value, y.value));
			return { key, values: list.slice(0, MAX_VALUES_PER_ATTRIBUTE), conflict: list.length > 1 };
		});
}
