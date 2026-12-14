// SHIELD: service map from the host (eBPF layer 1) — the two tables the
// controller's service map fills, in each tenant's own ClickHouse database.
// Created by clickhouse/migrations/create-service-map-tables-migration.ts;
// every statement is CREATE ... IF NOT EXISTS and reads nothing.
//
//   shield360_host_services        every service a controller saw on its
//                                  host: workload identity, runtime, the
//                                  addresses it listens on and whether it
//                                  already sends telemetry. One row per
//                                  workload and controller, the latest kept.
//   shield360_service_connections  one row per poll window, source and
//                                  destination: how many open connections
//                                  the samples saw. Private destinations as
//                                  addresses; internet ones as "public".
//
// Metadata only: no payloads, no command lines, no internet addresses.
// Kept 30 days.

export const HOST_SERVICES_TABLE = "shield360_host_services";
export const SERVICE_CONNECTIONS_TABLE = "shield360_service_connections";
export const SERVICE_MAP_TTL_DAYS = 30;

export const HOST_SERVICES_DDL = `CREATE TABLE IF NOT EXISTS ${HOST_SERVICES_TABLE} (
    cluster_id LowCardinality(String),
    controller_instance_id String,
    node_name String DEFAULT '',
    workload_key String,
    service_name String,
    namespace String DEFAULT '',
    deployment_name String DEFAULT '',
    pod_name String DEFAULT '',
    container_name String DEFAULT '',
    language_runtime LowCardinality(String) DEFAULT '',
    exe_name String DEFAULT '',
    telemetry LowCardinality(String) DEFAULT '',
    listen_ips Array(String),
    listen_ports Array(UInt16),
    listen_protocols Array(LowCardinality(String)),
    processes UInt32 DEFAULT 0,
    inbound_peak UInt32 DEFAULT 0,
    first_seen DateTime('UTC'),
    last_seen DateTime('UTC'),
    updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at)
ORDER BY (cluster_id, workload_key, controller_instance_id)
TTL last_seen + toIntervalDay(${SERVICE_MAP_TTL_DAYS})`;

export const SERVICE_CONNECTIONS_DDL = `CREATE TABLE IF NOT EXISTS ${SERVICE_CONNECTIONS_TABLE} (
    window_start DateTime('UTC'),
    window_end DateTime('UTC'),
    cluster_id LowCardinality(String),
    controller_instance_id String,
    node_name String DEFAULT '',
    src_workload_key String,
    src_service String,
    dst_workload_key String DEFAULT '',
    dst_service String DEFAULT '',
    dst_ip String,
    dst_port UInt16,
    protocol LowCardinality(String) DEFAULT '',
    observations UInt32,
    peak UInt32,
    samples UInt32
) ENGINE = MergeTree
PARTITION BY toYYYYMMDD(window_end)
ORDER BY (window_end, src_workload_key)
TTL window_end + toIntervalDay(${SERVICE_MAP_TTL_DAYS})
SETTINGS ttl_only_drop_parts = 1`;
