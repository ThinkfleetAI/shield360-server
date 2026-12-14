// SHIELD: our networks — which clients on the live connection map are the
// organization's own: the viewer's own address ("You"), the organization's
// named networks (Office, Home, NAT egress, monitoring; edited in Rules →
// Protection settings) and Shield360's own infrastructure where it is known
// for certain (the addresses the operator configures in
// SHIELD360_INFRA_CIDRS: cluster NAT egress, health-check sources). Nothing
// is guessed from cloud ranges: 3.x, 16.x and 18.x are shared AWS space.
//
// Pure and client-safe. A client node is a network (a /24 or a /48); an entry
// narrower than the node marks it as "includes ours", never the whole node as
// ours.

import { isAddressOrCidr } from "@/lib/platform/edge/waf-settings";
import { cidrsOverlap, ipInCidr } from "@/lib/security/rules/evaluate";

export const NETWORKS_API = "/api/security/networks";
export const OUR_NETWORK_LIMITS = { entries: 100, name: 64, infra: 32 } as const;

export type OurNetwork = { id: string; name: string; cidr: string };
/** What made a client node ours. `partial`: the entry is narrower than the node (the node also holds others). */
export type OursMark = { kind: "infra"; cidr: string; partial?: boolean } | { kind: "network"; id: string; name: string; cidr: string; partial?: boolean };
/** What a request compares client networks against: the organization's entries, Shield360's infrastructure, the viewer's address. */
export type OursContext = { networks: OurNetwork[]; infra: string[]; viewer: string | null };

export const NODE_SIDES = ["all", "ours", "others"] as const;
export type NodeSide = (typeof NODE_SIDES)[number];
export const isNodeSide = (v: unknown): v is NodeSide => typeof v === "string" && (NODE_SIDES as readonly string[]).includes(v);

const prefixOf = (cidr: string) => {
	const [addr, len] = cidr.split("/");
	return len === undefined ? (addr.includes(":") ? 128 : 32) : Number(len);
};

/** A network as stored: trimmed, lower case, a bare address made a full-length range. Null when not one, or a whole address family. */
export function normalizeCidr(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const v = value.trim().toLowerCase();
	if (!v || v.length > 49 || !isAddressOrCidr(v)) return null;
	const cidr = v.includes("/") ? v : `${v}/${v.includes(":") ? 128 : 32}`;
	if (prefixOf(cidr) === 0) return null;
	return cidr;
}

const NAME = /^[^\u0000-\u001f<>]{1,64}$/;

/** POST { name, cidr }: a named network, or the field that is wrong. */
export function parseNetworkBody(body: unknown): { ok: true; name: string; cidr: string } | { ok: false; field: string } {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "body" };
	const b = body as Record<string, unknown>;
	const name = typeof b.name === "string" ? b.name.trim() : "";
	if (!NAME.test(name)) return { ok: false, field: "name" };
	const cidr = normalizeCidr(b.cidr);
	if (!cidr) return { ok: false, field: "cidr" };
	return { ok: true, name, cidr };
}

/** SHIELD360_INFRA_CIDRS: Shield360's own egress and health-check sources, as the operator configured them. */
export function infraCidrs(value: string | undefined | null): string[] {
	return (value ?? "")
		.split(",")
		.map(normalizeCidr)
		.filter((c): c is string => !!c)
		.slice(0, OUR_NETWORK_LIMITS.infra);
}

/** Whether `inner` lies wholly inside `outer`. */
const within = (inner: string, outer: string) => prefixOf(inner) >= prefixOf(outer) && ipInCidr(inner.split("/")[0], outer);

/**
 * What makes one client network ours, or null. Shield360's infrastructure
 * first, then the organization's most specific entry that overlaps it.
 */
export function oursOf(network: string, ctx: OursContext | null | undefined): OursMark | null {
	const node = normalizeCidr(network);
	if (!ctx || !node) return null;
	for (const cidr of ctx.infra) if (cidrsOverlap(node, cidr)) return { kind: "infra", cidr, ...(within(node, cidr) ? {} : { partial: true }) };
	const hit = ctx.networks.filter((n) => cidrsOverlap(node, n.cidr)).sort((a, b) => prefixOf(b.cidr) - prefixOf(a.cidr) || a.name.localeCompare(b.name))[0];
	return hit ? { kind: "network", id: hit.id, name: hit.name, cidr: hit.cidr, ...(within(node, hit.cidr) ? {} : { partial: true }) } : null;
}

/** Whether the viewer's own address is in this client network. */
export function isViewerIn(network: string, ctx: OursContext | null | undefined): boolean {
	const node = normalizeCidr(network);
	return !!ctx?.viewer && !!node && ipInCidr(ctx.viewer, node);
}

/** Whether a client network passes the map's Ours / Others / All choice. */
export function onSide(network: string, side: NodeSide, ctx: OursContext | null | undefined): boolean {
	if (side === "all") return true;
	const ours = !!oursOf(network, ctx) || isViewerIn(network, ctx);
	return side === "ours" ? ours : !ours;
}

/** The network an address would be added as by "Add my current IP": the address itself. */
export const myAddressCidr = (address: string | null): string | null => (address ? normalizeCidr(address) : null);
