import type { InventoryAsset } from "./types";
import { COLLECTION_LINKS } from "@/lib/platform/collector/collection-links";

// Where else in Shield360 an asset is looked at. Kept free of server imports
// for the asset page.
//
//   #220 key hygiene            Costs → API keys
//   #222 approved list          Visibility → Setup, and the Visibility overview's
//                               "AI outside the approved list"
//   #224 agent access review    Agent access → Agents, and its MCP services

export type ViewLink = { id: "key_hygiene" | "approved_list" | "outside_list" | "access_review" | "gateway_services" | "agent" | "subscriptions"; href: string };

export function assetHref(key: string) {
	return `/compliance/ai-inventory/asset?key=${encodeURIComponent(key)}`;
}

export function relatedViews(asset: Pick<InventoryAsset, "key" | "type" | "approval" | "evidence">): ViewLink[] {
	const links: ViewLink[] = [];
	const [prefix, ...rest] = asset.key.split(":");
	if (asset.type === "api_key") links.push({ id: "key_hygiene", href: "/costs?tab=keys" });
	if (prefix === "gateway") links.push({ id: "access_review", href: "/agent-access" });
	if (prefix === "mcp") links.push({ id: "gateway_services", href: "/mcp" });
	if (prefix === "otel") links.push({ id: "agent", href: `/agents/${encodeURIComponent(rest.join(":"))}` });
	if (asset.evidence.some((e) => e.source === "subscription")) links.push({ id: "subscriptions", href: "/costs?tab=subscriptions" });
	// The approved list is about AI providers and models; a tool server is outside its scope.
	if (prefix !== "mcp") links.push({ id: "approved_list", href: COLLECTION_LINKS.approvedModels });
	if (asset.approval === "not_approved") links.push({ id: "outside_list", href: "/visibility" });
	return links;
}
