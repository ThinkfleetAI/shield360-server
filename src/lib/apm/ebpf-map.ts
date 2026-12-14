import { HOST_SERVICES_TABLE, SERVICE_CONNECTIONS_TABLE } from "@/lib/apm/ebpf-schema";
import { nodeId, type MapEdge, type MapNode, type ServiceMap } from "@/lib/apm/shared";

// SHIELD: service map from the host (eBPF layer 1) — the controller's
// connections merged into the trace-based service map as one map. Every node
// and edge says where it came from (`sources`: traces, ebpf or both). An
// eBPF edge carries open connections (the most at once), not requests: the
// samples see sockets, not calls. Pure and client-safe.

export const EBPF_MAX_SERVICES = 5000;
export const EBPF_MAX_CONNECTIONS = 2000;

/** Protocols whose server is a database: the map shows them as database nodes, named as traces name them (db.system). */
export const DATABASE_PROTOCOLS = new Set(["postgresql", "mysql", "mssql", "oracle", "redis", "mongodb", "clickhouse", "cassandra", "elasticsearch", "memcached", "etcd"]);

export type EbpfService = { workloadKey: string; service: string; runtime: string; telemetry: string; listen: { ip: string; port: number; protocol: string }[] };
export type EbpfConnection = {
	srcService: string;
	dstService: string;
	dstWorkloadKey: string;
	dstIp: string;
	dstPort: number;
	protocol: string;
	observations: number;
	peak: number;
	samples: number;
};

const toSeconds = (d: Date) => Math.floor(d.getTime() / 1000);

/** The services the controllers saw in the window, one row per workload and controller. */
export function buildEbpfServicesQuery(since: Date, until: Date): { sql: string; params: Record<string, unknown> } {
	return {
		sql: [
			"SELECT workload_key, service_name, language_runtime, telemetry, listen_ips, listen_ports, listen_protocols",
			`FROM ${HOST_SERVICES_TABLE} FINAL`,
			"WHERE last_seen >= toDateTime({since:UInt32}) AND first_seen <= toDateTime({until:UInt32})",
			`LIMIT ${EBPF_MAX_SERVICES}`,
		].join("\n"),
		params: { since: toSeconds(since), until: toSeconds(until) },
	};
}

/** The connections in the window, folded across controllers and poll windows. */
export function buildEbpfConnectionsQuery(since: Date, until: Date): { sql: string; params: Record<string, unknown> } {
	return {
		sql: [
			"SELECT src_service, dst_service, dst_workload_key, dst_ip, dst_port, any(protocol) AS protocol,",
			"  sum(observations) AS observations, max(peak) AS peak, sum(samples) AS samples",
			`FROM ${SERVICE_CONNECTIONS_TABLE}`,
			"WHERE window_end >= toDateTime({since:UInt32}) AND window_end <= toDateTime({until:UInt32})",
			"GROUP BY src_service, dst_service, dst_workload_key, dst_ip, dst_port",
			"ORDER BY observations DESC",
			`LIMIT ${EBPF_MAX_CONNECTIONS}`,
		].join("\n"),
		params: { since: toSeconds(since), until: toSeconds(until) },
	};
}

const withSource = (sources: MapNode["sources"], s: "traces" | "ebpf"): NonNullable<MapNode["sources"]> => {
	const set = new Set(sources ?? []);
	set.add(s);
	return (["traces", "ebpf"] as const).filter((x) => set.has(x));
};

/**
 * The trace map with the host's connections added. A connection to a
 * service already on the map (by name) lights that edge as seen by both; a
 * database protocol goes to the database node traces name the same way; a
 * private address no service listens on is an external node (ip:port); an
 * internet destination is one external node per port.
 */
export function mergeEbpfMap(map: ServiceMap, services: EbpfService[], connections: EbpfConnection[]): ServiceMap {
	const nodes = new Map<string, MapNode>(map.nodes.map((n) => [n.id, { ...n, sources: n.sources ?? ["traces"] }]));
	const edges = new Map<string, MapEdge>(map.edges.map((e) => [`${e.source}>${e.target}`, { ...e, sources: e.sources ?? ["traces"] }]));

	// Who listens where (across every controller), and what each service is.
	const listeners = new Map<string, { service: string; protocol: string }>();
	const facts = new Map<string, { runtime: string; telemetry: string }>();
	for (const s of services) {
		if (!s.service) continue;
		for (const l of s.listen) {
			if (l.ip && l.ip !== "0.0.0.0" && l.ip !== "::" && l.port) listeners.set(`${l.ip}|${l.port}`, { service: s.service, protocol: l.protocol });
		}
		const prev = facts.get(s.service);
		facts.set(s.service, {
			runtime: prev?.runtime || s.runtime,
			// Any instance with an SDK counts: the service already sends traces.
			telemetry: prev?.telemetry === "sdk" || s.telemetry === "sdk" ? "sdk" : s.telemetry || prev?.telemetry || "",
		});
	}

	const ensure = (id: string, make: () => MapNode): MapNode => {
		const found = nodes.get(id);
		if (found) {
			found.sources = withSource(found.sources, "ebpf");
			return found;
		}
		const n = { ...make(), sources: ["ebpf"] as MapNode["sources"] };
		nodes.set(id, n);
		return n;
	};
	const serviceNode = (name: string) => ensure(nodeId("service", name), () => ({ id: nodeId("service", name), kind: "service", label: name, perSecond: null, errorRate: null, p95: null }));

	for (const c of connections) {
		if (!c.srcService || !c.dstPort) continue;
		const resolved = c.dstService ? { service: c.dstService, protocol: "" } : listeners.get(`${c.dstIp}|${c.dstPort}`);
		const protocol = c.protocol || resolved?.protocol || "";
		let target: MapNode;
		if (DATABASE_PROTOCOLS.has(protocol)) {
			target = ensure(nodeId("database", protocol), () => ({ id: nodeId("database", protocol), kind: "database", label: protocol, perSecond: null, errorRate: null, p95: null }));
		} else if (resolved?.service) {
			if (resolved.service === c.srcService) continue;
			target = serviceNode(resolved.service);
		} else if (c.dstIp === "public") {
			const label = `:${c.dstPort}`;
			target = ensure(nodeId("external", `public${label}`), () => ({ id: nodeId("external", `public${label}`), kind: "external", label, public: true, perSecond: null, errorRate: null, p95: null }));
		} else {
			const label = `${c.dstIp.includes(":") ? `[${c.dstIp}]` : c.dstIp}:${c.dstPort}`;
			target = ensure(nodeId("external", label), () => ({ id: nodeId("external", label), kind: "external", label, perSecond: null, errorRate: null, p95: null }));
		}
		const source = serviceNode(c.srcService);
		const key = `${source.id}>${target.id}`;
		const edge = edges.get(key);
		if (edge) {
			edge.sources = withSource(edge.sources, "ebpf");
			edge.connections = Math.max(edge.connections ?? 0, c.peak);
			edge.protocol = edge.protocol || protocol || undefined;
		} else {
			edges.set(key, { source: source.id, target: target.id, perSecond: 0, errorRate: 0, p95: null, sources: ["ebpf"], connections: c.peak, protocol: protocol || undefined });
		}
	}

	for (const n of nodes.values()) {
		if (n.kind !== "service") continue;
		const f = facts.get(n.label);
		if (!f) continue;
		if (f.runtime) n.runtime = f.runtime;
		if (f.telemetry === "sdk" || f.telemetry === "none") n.telemetry = f.telemetry;
	}
	return { ...map, nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** Where to set up the SDK for a runtime, as a docs page path. */
export function sdkSetupPage(runtime: string | undefined): string {
	switch (runtime) {
		case "go":
			return "latest/sdk/go-overview";
		case "dotnet":
			return "latest/sdk/dotnet-overview";
		case "nodejs":
		case "python":
		case "java":
			return "latest/sdk/zero-code-setup";
		default:
			return "latest/sdk/overview";
	}
}
