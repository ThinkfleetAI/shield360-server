import { maskTarget } from "@/lib/platform/response-rules/mask";
import type { RuntimeEventsAnswer, RuntimeFilters } from "@/lib/security/runtime-events/shared";

// SHIELD: full client addresses on Edge events. An Edge instance set to
// telemetry.client_ip: full reports each client's address and its network.
// Only people who may change the firewall (and so block an address) see the
// address; everyone else who may read runtime events sees the network, as
// with an instance on the default setting.

/** The events with every full client address removed. Networks are kept. */
export function withoutClientIps(data: RuntimeEventsAnswer): RuntimeEventsAnswer {
	if (data.source !== "waf") return data;
	// SHIELD: network events — an inside address (IDS, the machine that asked the DNS filter) shows as its network too.
	return { ...data, rows: data.rows.map((r) => (r.clientIp || r.insideAddress ? { ...r, clientIp: "", insideAddress: r.insideAddress ? maskTarget("client_ip", r.insideAddress) : "" } : r)) };
}

/**
 * The filters a reader without the address may use: a client filter that
 * names a single address is dropped, or the results would say whether that
 * address had been seen.
 */
export function withoutClientIpFilter(f: RuntimeFilters): RuntimeFilters {
	// SHIELD: network events — the inside address filter names a single address too.
	const { inside: _inside, ...kept } = f;
	if (!kept.client || kept.client.includes("/")) return kept;
	const { client: _client, ...rest } = kept;
	return rest;
}
