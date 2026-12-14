import { bigIntToIp, canonicalCidr, canonicalDomain, canonicalIp, canonicalUrl, ipToBigInt } from "./parse";
import type { IndicatorType, InvolvedKind, MatchField } from "./shared";

// SHIELD: threat intel — matching in memory. The environment's live
// indicators are loaded once per pass into lookup sets; the values seen in a
// bounded window of its own traffic (at most matchValues of each kind) are
// then checked against them, so the cost is one indexed read of indicators
// and one small aggregate of traffic, whatever the number of indicators:
//
//   address   exact address, then each network prefix length that occurs
//             among the network indicators (at most 33 or 129 lookups)
//   network   a reported network (Edge's /24 or /48 when it does not report
//             full addresses) matches a network indicator that contains it
//   domain    the host and each parent domain (a.b.evil.example → evil.example)
//   url       exact, after normalisation
//   hash      exact
//
// Pure: no database, no network.

export type IndexedIndicator = { id: string; type: IndicatorType; value: string; confidence: number; source: string };

export type IndicatorIndex = {
	ips: Map<string, IndexedIndicator[]>;
	/** Prefix length → network address → indicators. */
	nets4: Map<number, Map<string, IndexedIndicator[]>>;
	nets6: Map<number, Map<string, IndexedIndicator[]>>;
	domains: Map<string, IndexedIndicator[]>;
	urls: Map<string, IndexedIndicator[]>;
	hashes: Map<string, IndexedIndicator[]>;
	size: number;
};

const add = <K>(map: Map<K, IndexedIndicator[]>, key: K, ind: IndexedIndicator) => {
	const list = map.get(key);
	if (list) list.push(ind);
	else map.set(key, [ind]);
};

export function buildIndex(indicators: readonly IndexedIndicator[]): IndicatorIndex {
	const index: IndicatorIndex = { ips: new Map(), nets4: new Map(), nets6: new Map(), domains: new Map(), urls: new Map(), hashes: new Map(), size: 0 };
	for (const ind of indicators) {
		index.size++;
		switch (ind.type) {
			case "ip":
				add(index.ips, ind.value, ind);
				break;
			case "cidr": {
				const [net, len] = ind.value.split("/");
				const bits = Number(len);
				const family = net.includes(":") ? index.nets6 : index.nets4;
				let byNet = family.get(bits);
				if (!byNet) family.set(bits, (byNet = new Map()));
				add(byNet, net, ind);
				break;
			}
			case "domain":
				add(index.domains, ind.value, ind);
				break;
			case "url":
				add(index.urls, ind.value, ind);
				break;
			default:
				add(index.hashes, ind.value, ind);
		}
	}
	return index;
}

/** The network address of `ip` at `prefix` bits. */
function networkOf(value: bigint, bits: 32 | 128, prefix: number): string {
	const host = BigInt(bits - prefix);
	return bigIntToIp((value >> host) << host, bits);
}

/** Indicators an address is covered by: itself, or a network containing it. */
export function lookupAddress(index: IndicatorIndex, raw: string): IndexedIndicator[] {
	const ip = canonicalIp(raw);
	if (!ip) return [];
	const out = [...(index.ips.get(ip) ?? [])];
	const n = ipToBigInt(ip);
	if (!n) return out;
	const nets = n.bits === 32 ? index.nets4 : index.nets6;
	for (const [prefix, byNet] of nets) {
		const hit = byNet.get(networkOf(n.value, n.bits, prefix));
		if (hit) out.push(...hit);
	}
	return out;
}

/** Network indicators that contain a whole reported network ("203.0.113.0/24"). */
export function lookupNetwork(index: IndicatorIndex, raw: string): IndexedIndicator[] {
	const cidr = canonicalCidr(raw.includes("/") ? raw : `${raw}/${raw.includes(":") ? 128 : 32}`);
	if (!cidr) return [];
	if (!cidr.includes("/")) return lookupAddress(index, cidr);
	const [net, len] = cidr.split("/");
	const n = ipToBigInt(net);
	if (!n) return [];
	const reported = Number(len);
	const nets = n.bits === 32 ? index.nets4 : index.nets6;
	const out: IndexedIndicator[] = [];
	for (const [prefix, byNet] of nets) {
		if (prefix > reported) continue;
		const hit = byNet.get(networkOf(n.value, n.bits, prefix));
		if (hit) out.push(...hit);
	}
	return out;
}

/** Indicators for a host name: the host and each parent domain with at least two labels. */
export function lookupDomain(index: IndicatorIndex, raw: string): IndexedIndicator[] {
	const host = canonicalDomain(raw.replace(/:\d+$/, ""));
	if (!host) {
		// A bare address in a host field.
		return canonicalIp(raw) ? lookupAddress(index, raw) : [];
	}
	const out: IndexedIndicator[] = [];
	const labels = host.split(".");
	for (let i = 0; i <= labels.length - 2; i++) {
		const hit = index.domains.get(labels.slice(i).join("."));
		if (hit) out.push(...hit);
	}
	return out;
}

export function lookupUrl(index: IndicatorIndex, raw: string): IndexedIndicator[] {
	const url = canonicalUrl(raw);
	if (!url) return [];
	const out = [...(index.urls.get(url) ?? [])];
	try {
		out.push(...lookupDomain(index, new URL(url).hostname));
	} catch {
		// canonicalUrl parsed it already.
	}
	return out;
}

export function lookupHash(index: IndicatorIndex, raw: string): IndexedIndicator[] {
	return index.hashes.get(raw.trim().toLowerCase()) ?? [];
}

/**
 * One value seen in the environment's data, with how often and when last.
 * SHIELD: threat intel outcome-first — optionally the app, agent or computer
 * involved and how many of `count` were blocked, when the read knows.
 */
export type Observation = { field: Exclude<MatchField, "lookup">; value: string; count: number; lastAt: Date; involved?: string; involvedKind?: InvolvedKind; blocked?: number };

export type Hit = { indicator: IndexedIndicator; field: Observation["field"]; observed: string; count: number; lastAt: Date; involved?: string; involvedKind?: InvolvedKind; blocked?: number };

/** Every indicator each observation is covered by; one hit per indicator and field, counts summed. */
export function matchObservations(index: IndicatorIndex, observations: readonly Observation[]): Hit[] {
	if (!index.size) return [];
	const hits = new Map<string, Hit>();
	for (const o of observations) {
		const found =
			o.field === "edge_client" ? lookupAddress(index, o.value) : o.field === "edge_network" ? lookupNetwork(index, o.value) : lookupDomain(index, o.value);
		for (const indicator of found) {
			const key = `${indicator.id}|${o.field}`;
			const prior = hits.get(key);
			if (prior) {
				prior.count += o.count;
				if (o.lastAt > prior.lastAt) prior.lastAt = o.lastAt;
				if (o.blocked !== undefined) prior.blocked = (prior.blocked ?? 0) + o.blocked;
				if (!prior.involved && o.involved) Object.assign(prior, { involved: o.involved, involvedKind: o.involvedKind });
			} else
				hits.set(key, {
					indicator,
					field: o.field,
					observed: o.value,
					count: o.count,
					lastAt: o.lastAt,
					...(o.involved ? { involved: o.involved, involvedKind: o.involvedKind } : {}),
					...(o.blocked !== undefined ? { blocked: o.blocked } : {}),
				});
		}
	}
	return Array.from(hits.values());
}

/** Any value against the index, by what it looks like (the playbooks' threat-intel lookup and the lookup route). */
export function lookupAny(index: IndicatorIndex, raw: string): IndexedIndicator[] {
	const v = raw.trim();
	if (!v) return [];
	if (/^https?:\/\//i.test(v)) return lookupUrl(index, v);
	if (canonicalIp(v)) return lookupAddress(index, v);
	if (v.includes("/")) return lookupNetwork(index, v);
	if (/^[0-9a-f]{32}$|^[0-9a-f]{40}$|^[0-9a-f]{64}$/i.test(v)) return lookupHash(index, v);
	return lookupDomain(index, v);
}
