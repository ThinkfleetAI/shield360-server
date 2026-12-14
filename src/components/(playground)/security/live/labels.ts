import getMessage from "@/constants/messages";
import { SLV_OTHER, type ClientGrouping, type LiveEdge, type LiveNode } from "@/lib/security/live/shared";
import type { NodeLabel } from "./connection-graph";
import { crawlerLabel } from "@/components/(playground)/security/crawlers/labels";

// SHIELD: live security views — what a node or an edge is called, on the
// graph, in the side panel, the table and for screen readers. Strings come
// from the messages file; nothing here is hard-coded copy.

const rate = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
export const fmtRate = (perSecond: number) => (perSecond > 0 && perSecond < 0.1 ? "<0.1" : rate.format(perSecond));
export const fmtCount = (n: number) => n.toLocaleString("en-US");

/** A node's name only. */
export function nodeTitle(node: Pick<LiveNode, "kind" | "key" | "label" | "members">, group: ClientGrouping = "network"): string {
	const m = getMessage();
	// SHIELD: live map replay — an "others" node the read folded has no count of its own.
	if (node.key === SLV_OTHER) return node.members === undefined ? m.SLV_OTHERS_SOME(m.SLV_KIND_LABELS[node.kind] ?? node.kind) : m.SLV_OTHERS(node.members, m.SLV_KIND_LABELS[node.kind] ?? node.kind);
	switch (node.kind) {
		case "client":
			if (node.key === "unknown" || !node.key) return group === "country" ? m.SLV_UNKNOWN_COUNTRY : m.SLV_UNKNOWN_CLIENT;
			return group === "kind" ? (m.SCC_CLIENT_KINDS[node.key] ?? node.key) : node.label;
		case "edge":
			return node.key ? node.label : m.SLV_EDGE_UNNAMED;
		case "gateway":
			return m.SLV_GATEWAY;
		case "app":
			return node.key ? node.label : m.SLV_UNKNOWN_APP;
		case "tool":
			return node.key ? node.label : m.SLV_UNKNOWN_TOOL;
		case "sink":
			return m.SLV_SINK_LABELS[node.key] ?? node.key;
		default:
			return node.label;
	}
}

/** SHIELD: our networks — "You", "Ours · Office", "Includes ours · Home" or "Shield360 infrastructure"; "" for anyone else. */
export function oursTag(node: Pick<LiveNode, "ours" | "you">): string {
	const m = getMessage();
	const parts: string[] = [];
	if (node.you) parts.push(m.OURNET_YOU);
	if (node.ours?.kind === "infra") parts.push(m.OURNET_INFRA);
	else if (node.ours) parts.push(node.ours.partial ? m.OURNET_INCLUDES(node.ours.name) : m.OURNET_OURS(node.ours.name));
	return parts.join(" · ");
}

export function nodeLabel(node: LiveNode, windowSeconds: number, group: ClientGrouping = "network"): NodeLabel {
	const m = getMessage();
	const tag = oursTag(node);
	if (tag) {
		const base = nodeLabel({ ...node, ours: undefined, you: undefined }, windowSeconds, group);
		return { title: base.title, sub: `${tag} · ${base.sub ?? ""}`, aria: `${base.aria} ${tag}.` };
	}
	const title = nodeTitle(node, group);
	const c = node.counts;
	const sub =
		node.kind === "sink" || node.kind === "outbound"
			? m.SLV_NODE_FINDINGS(c.findings, c.blocked)
			: m.SLV_NODE_RATE(fmtRate((c.requests || c.findings) / Math.max(1, windowSeconds)), c.blocked, c.attacks, node.kind === "agent" || node.kind === "tool" || node.kind === "gateway");
	// SHIELD: crawler handling — "Verified crawler: Googlebot" or "Spoofed: claims Googlebot" leads the node's second line.
	const crawler = node.crawler ? crawlerLabel(node.crawler) : "";
	const detail = `${node.detail ? ` · ${node.detail}` : ""}${crawler ? ` · ${crawler}` : ""}`;
	if (crawler && node.kind === "client") return { title, sub: `${crawler} · ${sub}`, aria: m.SLV_NODE_ARIA(m.SLV_KIND_LABELS[node.kind] ?? node.kind, `${title}${detail}`, sub, m.SLV_THREAT_LABELS[node.threat]) };
	if (node.unidentified) return { title, sub: `${m.SLV_APP_UNIDENTIFIED} · ${sub}`, aria: m.SLV_NODE_ARIA(m.SLV_KIND_LABELS[node.kind] ?? node.kind, `${title} (${m.SLV_APP_UNIDENTIFIED})`, sub, m.SLV_THREAT_LABELS[node.threat]) };
	return { title, sub: node.kind === "route" && node.detail ? `${node.detail} · ${sub}` : sub, aria: m.SLV_NODE_ARIA(m.SLV_KIND_LABELS[node.kind] ?? node.kind, `${title}${detail}`, sub, m.SLV_THREAT_LABELS[node.threat]) };
}

export function edgeLabel(e: LiveEdge, from: LiveNode | undefined, to: LiveNode | undefined, group: ClientGrouping = "network"): string {
	const m = getMessage();
	const a = from ? nodeTitle(from, group) : "";
	const b = to ? nodeTitle(to, group) : "";
	return m.SLV_EDGE_ARIA(a, b, fmtRate(e.perSecond), e.counts.blocked, e.counts.attacks, m.SLV_THREAT_LABELS[e.threat]);
}
