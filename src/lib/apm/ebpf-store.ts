import { dataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { HOST_SERVICES_TABLE, SERVICE_CONNECTIONS_TABLE } from "@/lib/apm/ebpf-schema";
import type { HostServiceRow, ServiceConnectionRow } from "@/lib/apm/ebpf-ingest";
import { buildEbpfConnectionsQuery, buildEbpfServicesQuery, type EbpfConnection, type EbpfService } from "@/lib/apm/ebpf-map";

// SHIELD: service map from the host (eBPF layer 1) — writes from the
// controller poll and reads for the service map, in the data source's own
// ClickHouse database (the tenant boundary). A database the tables have not
// reached yet reads as empty.

export async function insertServiceMap(services: HostServiceRow[], connections: ServiceConnectionRow[], dbConfigId: string): Promise<{ err?: unknown }> {
	const writes: Promise<{ err?: unknown }>[] = [];
	if (services.length) writes.push(dataCollector({ table: HOST_SERVICES_TABLE, values: services }, "insert", dbConfigId));
	if (connections.length) writes.push(dataCollector({ table: SERVICE_CONNECTIONS_TABLE, values: connections }, "insert", dbConfigId));
	const results = await Promise.all(writes);
	return { err: results.find((r) => r?.err)?.err };
}

async function read(dbConfigId: string, q: { sql: string; params: Record<string, unknown> }): Promise<Record<string, unknown>[]> {
	const { data, err } = await dataCollector({ query: q.sql, query_params: q.params, clickhouse_settings: { max_execution_time: 15 } }, "query", dbConfigId);
	if (err) {
		if (isMissingTable(err)) return [];
		throw new Error(typeof err === "string" ? err : "service map read failed");
	}
	return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
}

/** The host services seen and their connections in the window. */
export async function readEbpfMap(dbConfigId: string, since: Date, until: Date): Promise<{ services: EbpfService[]; connections: EbpfConnection[] }> {
	const [services, connections] = await Promise.all([read(dbConfigId, buildEbpfServicesQuery(since, until)), read(dbConfigId, buildEbpfConnectionsQuery(since, until))]);
	return {
		services: services.map((r) => ({
			workloadKey: String(r.workload_key ?? ""),
			service: String(r.service_name ?? ""),
			runtime: String(r.language_runtime ?? ""),
			telemetry: String(r.telemetry ?? ""),
			listen: (Array.isArray(r.listen_ips) ? r.listen_ips : []).map((ip, i) => ({
				ip: String(ip),
				port: Number((r.listen_ports as unknown[])?.[i]) || 0,
				protocol: String((r.listen_protocols as unknown[])?.[i] ?? ""),
			})),
		})),
		connections: connections.map((r) => ({
			srcService: String(r.src_service ?? ""),
			dstService: String(r.dst_service ?? ""),
			dstWorkloadKey: String(r.dst_workload_key ?? ""),
			dstIp: String(r.dst_ip ?? ""),
			dstPort: Number(r.dst_port) || 0,
			protocol: String(r.protocol ?? ""),
			observations: Number(r.observations) || 0,
			peak: Number(r.peak) || 0,
			samples: Number(r.samples) || 0,
		})),
	};
}
