// SHIELD: how an inventory asset is named on a screen. The inventory keys and
// matches vendors by their id ("openai", "local"); a person reads the vendor's
// name ("OpenAI", "On this device"). Display only: keys, filters and exports
// keep the id. Client-safe.

import getMessage from "@/constants/messages";
import { AI_APPS, AI_BUILT_IN_APP_NAMES } from "@/lib/platform/collector/ai-catalog";
import { describeKey } from "./keys";

const squash = (value: string) => (value || "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** A tool key's id ("grammarlydesktop") as the product names itself ("Grammarly Desktop"), when the catalogue knows it. */
function toolName(id: string): string {
	// SHIELD: applications with AI built in are named too.
	const known = [...Object.keys(AI_APPS), ...Object.keys(AI_BUILT_IN_APP_NAMES)].find((app) => squash(app) === id);
	return known ?? id;
}

/** A name plain enough for an alert title: letters, digits, spaces and . _ ( ) + -, at most 60. */
const PLAIN_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._()+-]{0,59}$/u;

/** SHIELD: an asset's name for an alert (chat and email), or "" when it is not plain enough to send. */
export function alertSafeName(name: string | null | undefined): string {
	const value = (name || "").trim();
	return PLAIN_NAME.test(value) ? value : "";
}

/** A vendor id as a person reads it: a known vendor's name, else the id with a capital. */
export function vendorName(vendor: string | null | undefined): string {
	const id = (vendor || "").trim();
	if (!id) return "";
	const known = getMessage().INVENTORY_VENDOR_LABELS[id.toLowerCase()];
	if (known) return known;
	// Already written as a name ("Granola", "GitHub"): keep it.
	if (/[A-Z]/.test(id)) return id;
	return id.charAt(0).toUpperCase() + id.slice(1);
}

/** An asset's name as a screen shows it: a vendor by its name, anything else as the inventory names it. */
export function assetDisplayName(asset: { type?: string | null; name?: string | null; key?: string | null }): string {
	const type = asset.type || (asset.key ? describeKey(asset.key).type : "");
	if (!asset.name && asset.key && type === "tool") return toolName(describeKey(asset.key).name);
	const name = asset.name || (asset.key ? describeKey(asset.key).name : "");
	// SHIELD: a website as the collector names it ("lechat") reads as the product ("Le Chat").
	if (type === "tool") return getMessage().INVENTORY_SERVICE_LABELS[squash(name)] || name;
	return type === "vendor" ? vendorName(name) : name;
}
