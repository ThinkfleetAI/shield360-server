import { maskTarget } from "@/lib/platform/response-rules/mask";
import type { LiveAccess, LivePartState } from "@/lib/security/live/shared";

// SHIELD: network flows — an Edge instance's sampled intrusion detection
// records (ids.flow) and DNS lookups (dns.query), merged into one view:
// which inside address talked to which outside name or address, by
// protocol, with counts over the window. Pure: built per viewer from the
// cached raw read (read.ts: edgeFlowsDetailQuery). Full addresses, inside
// and outside, only for viewers who may see client addresses; everyone else
// gets the network (the same rule as the firewall flows and the stream).

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => {
	const x = Number(v);
	return Number.isFinite(x) ? x : 0;
};

export type FlowSource = "ids" | "dns";
export const FLOW_SOURCE_OF: Record<string, FlowSource> = { "ids.flow": "ids", "dns.query": "dns" };

export type DetailFlowRow = {
	/** The inside address, or its network for viewers who may not see addresses; "" when the record names none. */
	inside: string;
	/** The outside name (DNS name, TLS server name, HTTP host), else the outside address as the viewer may see it. */
	outside: string;
	protocol: string;
	flows: number;
	/** Which records the row merges, most first. */
	sources: FlowSource[];
	/** What the row's events are found by (the events page filters): never a full address the viewer may not see. */
	drill: { name?: string; inside?: string; client?: string };
};

export type DetailFlows = { state: LivePartState; records: number; rows: DetailFlowRow[] };

/** At most this many rows in the panel. */
export const FLOW_ROWS = 20;

export function composeFlows(raw: Row[] | null, access: Pick<LiveAccess, "clientIps">): DetailFlows {
	const merged = new Map<string, DetailFlowRow & { by: Map<FlowSource, number> }>();
	let records = 0;
	for (const r of raw ?? []) {
		const source = FLOW_SOURCE_OF[str(r.rule)];
		const count = num(r.flows);
		if (!source || count <= 0) continue;
		records += count;
		const insideRaw = str(r.inside);
		const inside = insideRaw ? (access.clientIps ? insideRaw : maskTarget("client_ip", insideRaw)) : "";
		const name = str(r.name).toLowerCase();
		const ip = str(r.ip);
		const network = str(r.network);
		const address = access.clientIps && ip ? ip : network || (ip ? maskTarget("client_ip", ip) : "");
		const outside = name || address;
		if (!outside) continue;
		const protocol = str(r.protocol).toLowerCase();
		const key = [inside, outside, protocol].join("\u0001");
		const row = merged.get(key) ?? {
			inside,
			outside,
			protocol,
			flows: 0,
			sources: [],
			by: new Map<FlowSource, number>(),
			drill: {
				...(name ? { name } : network || (access.clientIps && ip) ? { client: access.clientIps && ip ? ip : network } : {}),
				...(insideRaw && access.clientIps ? { inside: insideRaw } : {}),
			},
		};
		row.flows += count;
		row.by.set(source, (row.by.get(source) ?? 0) + count);
		merged.set(key, row);
	}
	const rows = Array.from(merged.values())
		.sort((a, b) => b.flows - a.flows || a.inside.localeCompare(b.inside) || a.outside.localeCompare(b.outside))
		.slice(0, FLOW_ROWS)
		.map(({ by, ...row }) => ({
			...row,
			sources: Array.from(by.entries())
				.sort((a, b) => b[1] - a[1])
				.map(([s]) => s),
		}));
	return { state: raw === null ? "failed" : "ok", records, rows };
}
