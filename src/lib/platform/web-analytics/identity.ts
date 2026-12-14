import { isIP } from "net";
import type { Confidence, IdentifierKind } from "./shared";

// SHIELD: web analytics — the identity graph's rules. Pure.
//
// A page view carries some of: a session id (always), the client's address
// or network (always, as data retention allows), and, only with the
// visitor's analytics consent, a visitor id and a browser fingerprint. Edge
// will add its own request fingerprint and security session (edge_fp,
// edge_sid). Every pair seen together on one page view is an edge of the
// graph, stored in both directions, with how sure the link is:
//
//   visitor_id - session      certain  the browser said so (one cookie, one tab)
//   edge_sid   - session      certain  (when Edge reads the visitor cookie)
//   edge_sid   - visitor_id   certain
//   browser_fp - session      high     the same browser sent both
//   browser_fp - visitor_id   high     fingerprints collide across identical devices
//   browser_fp - ip           high     a fingerprint and an address together
//   edge_fp    - ip           high
//   anything   - ip           low      an address alone: offices, carriers and VPNs share one
//
// The identity of a visitor is worked out when it is read, from the links
// in the range, at most two hops from what was asked for (read.ts).

/** How sure a link between two identifiers seen together is. Symmetric. */
export function linkConfidence(a: IdentifierKind, b: IdentifierKind): Confidence {
	const is = (x: IdentifierKind, y: IdentifierKind) => (a === x && b === y) || (a === y && b === x);
	if (is("visitor_id", "session") || is("edge_sid", "session") || is("edge_sid", "visitor_id")) return "certain";
	if (is("browser_fp", "ip") || is("edge_fp", "ip")) return "high";
	if (a === "ip" || b === "ip") return "low";
	if (is("browser_fp", "session") || is("browser_fp", "visitor_id") || is("edge_fp", "session") || is("edge_fp", "browser_fp") || is("edge_fp", "edge_sid")) return "high";
	return "low";
}

export type Identifiers = Partial<Record<IdentifierKind, string>>;
export type Link = { aKind: IdentifierKind; aValue: string; bKind: IdentifierKind; bValue: string; confidence: Confidence };

const ORDER: IdentifierKind[] = ["visitor_id", "edge_sid", "session", "browser_fp", "edge_fp", "ip"];

/** Every link among the identifiers of one page view, in both directions. */
export function linksOf(ids: Identifiers): Link[] {
	const present = ORDER.filter((k) => typeof ids[k] === "string" && ids[k]);
	const out: Link[] = [];
	for (let i = 0; i < present.length; i += 1) {
		for (let j = i + 1; j < present.length; j += 1) {
			const a = present[i];
			const b = present[j];
			const confidence = linkConfidence(a, b);
			out.push({ aKind: a, aValue: ids[a] as string, bKind: b, bValue: ids[b] as string, confidence });
			out.push({ aKind: b, aValue: ids[b] as string, bKind: a, bValue: ids[a] as string, confidence });
		}
	}
	return out;
}

// ---------------------------------------------------------------------------
// Client addresses.

/** Eight 16-bit groups of an IPv6 address, or null. Accepts "::" and an embedded IPv4 tail. */
function ipv6Groups(text: string): number[] | null {
	let s = text.toLowerCase();
	const zone = s.indexOf("%");
	if (zone !== -1) s = s.slice(0, zone);
	let tail: number[] = [];
	const lastColon = s.lastIndexOf(":");
	const end = s.slice(lastColon + 1);
	if (end.includes(".")) {
		if (isIP(end) !== 4) return null;
		const o = end.split(".").map(Number);
		tail = [(o[0] << 8) | o[1], (o[2] << 8) | o[3]];
		s = `${s.slice(0, lastColon + 1)}0:0`;
	}
	const halves = s.split("::");
	if (halves.length > 2) return null;
	const parse = (part: string) => (part ? part.split(":").map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)) : []);
	const head = parse(halves[0]);
	const rest = halves.length === 2 ? parse(halves[1]) : [];
	const fill = 8 - head.length - rest.length;
	if (halves.length === 1 ? fill !== 0 : fill < 1) return null;
	const groups = [...head, ...Array(halves.length === 2 ? fill : 0).fill(0), ...rest];
	if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g))) return null;
	if (tail.length) {
		groups[6] = tail[0];
		groups[7] = tail[1];
	}
	return groups;
}

/** IPv6 groups written as Go's netip writes them: lower case, the first longest run of two or more zero groups as "::". */
function formatIpv6(groups: number[]): string {
	let best = -1;
	let bestLen = 0;
	for (let i = 0; i < 8; ) {
		if (groups[i] !== 0) {
			i += 1;
			continue;
		}
		let j = i;
		while (j < 8 && groups[j] === 0) j += 1;
		if (j - i > bestLen && j - i >= 2) {
			best = i;
			bestLen = j - i;
		}
		i = j;
	}
	const hex = groups.map((g) => g.toString(16));
	if (best === -1) return hex.join(":");
	return `${hex.slice(0, best).join(":")}::${hex.slice(best + bestLen).join(":")}`;
}

/** An IPv4 address, or the IPv4 inside an IPv4-mapped IPv6 address; null otherwise. */
function ipv4Of(address: string): string | null {
	if (isIP(address) === 4) return address;
	const groups = isIP(address) === 6 ? ipv6Groups(address) : null;
	if (groups && groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join(".");
	return null;
}

/** The address in canonical form (an IPv4-mapped address as IPv4), or null when it is not one. */
export function canonicalIp(address: string | null | undefined): string | null {
	if (!address || address.length > 64) return null;
	const v4 = ipv4Of(address);
	if (v4) return v4;
	if (isIP(address) !== 6) return null;
	const groups = ipv6Groups(address);
	return groups ? formatIpv6(groups) : null;
}

/**
 * The client's network as Edge reports it (shield360.edge.client.network):
 * the /24 of an IPv4 address or the /48 of an IPv6 one, so the two join.
 */
export function networkOf(address: string | null | undefined): string | null {
	if (!address) return null;
	const v4 = ipv4Of(address);
	if (v4) {
		const o = v4.split(".");
		return `${o[0]}.${o[1]}.${o[2]}.0/24`;
	}
	if (isIP(address) !== 6) return null;
	const groups = ipv6Groups(address);
	if (!groups) return null;
	return `${formatIpv6([groups[0], groups[1], groups[2], 0, 0, 0, 0, 0])}/48`;
}

/** A network as networkOf writes it: an IPv4 /24 or an IPv6 /48. */
export function isNetwork(value: string): boolean {
	const slash = value.lastIndexOf("/");
	if (slash === -1) return false;
	const ip = value.slice(0, slash);
	const bits = value.slice(slash + 1);
	if (bits === "24") return isIP(ip) === 4 && networkOf(ip) === value;
	if (bits === "48") return isIP(ip) === 6 && networkOf(ip) === value;
	return false;
}

export type IpStorage = "address" | "network";

/**
 * What is kept of the client's address. The network always (a consent-free
 * security signal, truncated like Edge's default); the full address only
 * when the environment's data retention does not mask personal data — the
 * organization opted in. Nothing sensitive is stored unless opted in.
 */
export function clientIpFor(address: string | null, storage: IpStorage): { ip: string; network: string } {
	const canonical = canonicalIp(address);
	const network = networkOf(canonical) ?? "";
	return { ip: storage === "address" && canonical ? canonical : "", network };
}

/** The identifier an address stands for in the graph: the full address when kept, else the network. */
export const ipIdentifier = (client: { ip: string; network: string }): string => client.ip || client.network;

/** A visitor id as the ingest keeps it: a UUID, lower case. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A browser fingerprint: short lower-case hex. */
export const FINGERPRINT = /^[0-9a-f]{8,32}$/;
export const SESSION = /^[0-9a-f]{32}$/;
