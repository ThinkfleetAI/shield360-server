import type { Window } from "@/lib/platform/collector/queries";
import { readLineageFlows } from "@/lib/platform/data-lineage/sources";
import type { LineageOrigin } from "@/lib/platform/data-lineage/types";
import { suggestDatasets, type DatasetSuggestion } from "./lineage";
import { listDatasets } from "./store";

// SHIELD: dataset registry — discovery assist. Only from what Shield360
// already records for the environment (lineage's data gateway, MCP gateway and
// trace reads): sources that look like datasets and that no registered dataset
// corresponds to. Nothing is registered or stored here.

export async function readSuggestions(tenantId: string, window: Window): Promise<{ suggestions: DatasetSuggestion[]; unavailable: LineageOrigin[] }> {
	const [lineage, datasets] = await Promise.all([readLineageFlows(tenantId, window, { origins: ["data_gateway", "mcp_gateway", "traces"] }), listDatasets(tenantId)]);
	return { suggestions: suggestDatasets(lineage.flows, datasets), unavailable: lineage.unavailable };
}
