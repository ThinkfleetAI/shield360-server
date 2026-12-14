import getMessage from "@/constants/messages";
import { isDataClassKey, type LineageNodeRef } from "@/lib/platform/data-lineage/types";

// SHIELD: data lineage — how a node or a classification reads on screen.

/** A node's name as a reviewer reads it: channels, the browser and proxy audiences and Shield360's own stores by their words. */
export function nodeLabel(ref: LineageNodeRef | null): string {
	const m = getMessage();
	if (!ref) return m.DATA_LINEAGE_NOT_OBSERVED;
	if (ref.type === "channel") {
		const [channel, checked] = ref.name.split("/");
		return m.DATA_LINEAGE_CHANNEL_LABEL(m.DATA_LINEAGE_CHANNELS[channel] ?? channel, m.DATA_LINEAGE_CHECKED[checked] ?? checked ?? "");
	}
	if (ref.type === "ai_tool" && m.DATA_LINEAGE_CONSUMERS[ref.name]) return m.DATA_LINEAGE_CONSUMERS[ref.name];
	if (ref.type === "output") return m.DATA_LINEAGE_OUTPUTS[ref.name] ?? ref.name;
	if (ref.type === "connected_system" && m.DATA_LINEAGE_RESOURCES[ref.name]) return m.DATA_LINEAGE_RESOURCES[ref.name];
	return ref.name;
}

export function nodeTypeLabel(ref: LineageNodeRef | null): string {
	return ref ? (getMessage().DATA_LINEAGE_NODE_TYPES[ref.type] ?? ref.type) : "";
}

/** A data class or a sensitive-data kind by its label. */
export function classificationLabel(key: string): string {
	const m = getMessage();
	if (key === "unclassified") return m.DATA_LINEAGE_UNCLASSIFIED;
	if (isDataClassKey(key)) return m.DATA_GATEWAY_CLASS_LABELS[key] ?? key;
	return m.DATA_CATALOG_KIND_LABELS[key] ?? key;
}
