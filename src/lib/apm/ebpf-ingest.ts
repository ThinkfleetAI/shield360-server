// SHIELD: service map from the host (eBPF layer 1) — the controller poll's
// host_services and service_connections, coerced into the tables' rows.
//
// The poll body is untrusted (any holder of the project's API key can send
// one): every field is typed, stripped of control characters and cut to a
// bounded length, lists are capped, numbers range-checked, and a destination
// that is not a private address is stored as "public" whatever the
// controller sent. Pure: no imports.

export const MAX_HOST_SERVICES = 500;
export const MAX_SERVICE_CONNECTIONS = 2000;
const MAX_LISTEN = 32;
const MAX_FIELD = 256;
const UINT32_MAX = 4_294_967_295;

export type HostServiceRow = {
	cluster_id: string;
	controller_instance_id: string;
	node_name: string;
	workload_key: string;
	service_name: string;
	namespace: string;
	deployment_name: string;
	pod_name: string;
	container_name: string;
	language_runtime: string;
	exe_name: string;
	telemetry: string;
	listen_ips: string[];
	listen_ports: number[];
	listen_protocols: string[];
	processes: number;
	inbound_peak: number;
	first_seen: string;
	last_seen: string;
};

export type ServiceConnectionRow = {
	window_start: string;
	window_end: string;
	cluster_id: string;
	controller_instance_id: string;
	node_name: string;
	src_workload_key: string;
	src_service: string;
	dst_workload_key: string;
	dst_service: string;
	dst_ip: string;
	dst_port: number;
	protocol: string;
	observations: number;
	peak: number;
	samples: number;
};

// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/g;
const str = (v: unknown, max = MAX_FIELD): string => (typeof v === "string" ? v.replace(CONTROL, "").slice(0, max) : "");
const token = (v: unknown): string => {
	const s = str(v, 32).toLowerCase();
	return /^[a-z0-9_.+-]*$/.test(s) ? s : "";
};
const count = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? Math.min(v, UINT32_MAX) : 0);
const port = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 65535 ? v : 0);
const TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
/** A "YYYY-MM-DD HH:MM:SS" UTC time no more than a day off now; otherwise now. */
function time(v: unknown, now: Date): string {
	const fallback = now.toISOString().slice(0, 19).replace("T", " ");
	if (typeof v !== "string" || !TIME.test(v)) return fallback;
	const t = Date.parse(`${v.replace(" ", "T")}Z`);
	return Number.isFinite(t) && Math.abs(t - now.getTime()) <= 86_400_000 ? v : fallback;
}

function parseIPv4(s: string): number[] | null {
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
	if (!m) return null;
	const parts = m.slice(1).map(Number);
	return parts.every((n) => n <= 255) ? parts : null;
}

/** A private, loopback, link-local or carrier-grade NAT address: the only kind the map keeps. */
export function isPrivateAddress(ip: string): boolean {
	const v4 = parseIPv4(ip);
	if (v4) {
		const [a, b] = v4;
		return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
	}
	const lower = ip.toLowerCase();
	if (!/^[0-9a-f:]+$/.test(lower) || !lower.includes(":")) return false;
	return lower === "::1" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:");
}

/** A destination as stored: a private address as is, anything else "public". */
export function destinationOf(ip: unknown): string {
	const s = str(ip, 64);
	return isPrivateAddress(s) ? s : "public";
}

type Context = { clusterId: string; instanceId: string; nodeName: string; now: Date };

export function parseHostServices(raw: unknown, ctx: Context): HostServiceRow[] {
	if (!Array.isArray(raw)) return [];
	const rows: HostServiceRow[] = [];
	const seen = new Set<string>();
	for (const item of raw.slice(0, MAX_HOST_SERVICES)) {
		if (!item || typeof item !== "object") continue;
		const s = item as Record<string, unknown>;
		const workload = str(s.workload_key, 512);
		if (!workload || seen.has(workload)) continue;
		seen.add(workload);
		const listen = (Array.isArray(s.listen) ? s.listen : [])
			.slice(0, MAX_LISTEN)
			.map((l) => (l && typeof l === "object" ? (l as Record<string, unknown>) : {}))
			.map((l) => ({ ip: str(l.ip, 64), port: port(l.port), protocol: token(l.protocol) }))
			.filter((l) => l.port > 0 && (isPrivateAddress(l.ip) || l.ip === "0.0.0.0" || l.ip === "::"));
		rows.push({
			cluster_id: ctx.clusterId,
			controller_instance_id: ctx.instanceId,
			node_name: ctx.nodeName,
			workload_key: workload,
			service_name: str(s.service_name) || workload,
			namespace: str(s.namespace),
			deployment_name: str(s.deployment_name),
			pod_name: str(s.pod_name),
			container_name: str(s.container_name),
			language_runtime: token(s.language_runtime),
			// The base name only: anything after a separator is dropped.
			exe_name: str(s.exe_name, 128).split(/[\\/]/).pop() || "",
			telemetry: s.telemetry === "sdk" || s.telemetry === "none" ? s.telemetry : "",
			listen_ips: listen.map((l) => l.ip),
			listen_ports: listen.map((l) => l.port),
			listen_protocols: listen.map((l) => l.protocol),
			processes: count(s.processes),
			inbound_peak: count(s.inbound_peak),
			first_seen: time(s.first_seen, ctx.now),
			last_seen: time(s.last_seen, ctx.now),
		});
	}
	return rows;
}

export function parseServiceConnections(raw: unknown, windowRaw: unknown, ctx: Context): ServiceConnectionRow[] {
	if (!Array.isArray(raw)) return [];
	const w = windowRaw && typeof windowRaw === "object" ? (windowRaw as Record<string, unknown>) : {};
	const windowEnd = time(w.end, ctx.now);
	const windowStart = time(w.start, ctx.now) <= windowEnd ? time(w.start, ctx.now) : windowEnd;
	const samples = count(w.samples);
	const rows: ServiceConnectionRow[] = [];
	for (const item of raw.slice(0, MAX_SERVICE_CONNECTIONS)) {
		if (!item || typeof item !== "object") continue;
		const c = item as Record<string, unknown>;
		const src = str(c.src_workload_key, 512);
		const dstPort = port(c.dst_port);
		const observations = count(c.observations);
		if (!src || !dstPort || !observations) continue;
		rows.push({
			window_start: windowStart,
			window_end: windowEnd,
			cluster_id: ctx.clusterId,
			controller_instance_id: ctx.instanceId,
			node_name: ctx.nodeName,
			src_workload_key: src,
			src_service: str(c.src_service) || src,
			dst_workload_key: str(c.dst_workload_key, 512),
			dst_service: str(c.dst_service),
			dst_ip: destinationOf(c.dst_ip),
			dst_port: dstPort,
			protocol: token(c.protocol),
			observations,
			peak: count(c.peak),
			samples,
		});
	}
	return rows;
}
