// SHIELD: dataset registry — where registered datasets meet the data lineage.
//
// Pure. Two directions:
//
//   declaredFlows   each registered dataset (not retired) linked to an AI
//                   system becomes a lineage flow from the dataset (a source)
//                   to the system, labeled with how it feeds it (trains,
//                   fine-tunes, evaluates, grounds, prompts). The flow is
//                   declared, not observed: no events, outcomes or times of
//                   use, and the graph draws it as such.
//   suggestDatasets data sources the lineage observed feeding agents and apps
//                   that look like datasets (dictionary tables agents read,
//                   connected systems and Shield360's documents and contexts
//                   reached through the MCP gateway, vector stores seen in
//                   traces) and that no registered dataset corresponds to yet.
//                   Suggestions only: nothing is registered until a person does.

import { emptyOutcomes, nodeId, type LineageFlow, type LineageNodeRef } from "@/lib/platform/data-lineage/types";
import { classesOf, coversSource, type Dataset, type DatasetPurpose } from "./types";

const REGISTRY = "registry" as const;

/** The lineage flows the registry declares: one per dataset and AI system it is linked to. */
export function declaredFlows(datasets: Dataset[]): LineageFlow[] {
	const out: LineageFlow[] = [];
	for (const d of datasets) {
		if (d.status === "retired") continue;
		const source: LineageNodeRef = { type: "registered_dataset", name: d.name };
		const corresponds = Array.from(new Set([...d.lineageSources, ...d.dictionaryTables.map((t) => nodeId({ type: "dataset", name: t }))])).sort();
		for (const s of d.systems) {
			const consumer: LineageNodeRef = { type: "ai_system", name: s.name };
			out.push({
				id: [REGISTRY, nodeId(source), nodeId(consumer), "-"].join("|"),
				origin: REGISTRY,
				source,
				consumer,
				destination: null,
				classes: classesOf(d.dataClasses, d.sensitiveKinds),
				// Declared kinds carry no event counts.
				kinds: Object.fromEntries(d.sensitiveKinds.map((k) => [k, 0])),
				events: 0,
				rows: 0,
				people: 0,
				outcomes: emptyOutcomes(),
				firstSeen: d.createdAt,
				lastSeen: d.updatedAt,
				declared: true,
				usage: d.usage,
				...(corresponds.length ? { corresponds } : {}),
			});
		}
	}
	return out;
}

/** Names of stores that hold embeddings or documents for retrieval, as traces report a database system. */
const VECTOR_STORE = /(pinecone|chroma|qdrant|weaviate|milvus|pgvector|lancedb|faiss|vespa|marqo|vectordb|vector|redisearch|opensearch|elasticsearch|mongodb.?atlas|turbopuffer|astra)/i;

export type DatasetSuggestion = {
	/** The lineage source it was seen as, a node id ("dataset:customers"). */
	sourceId: string;
	source: LineageNodeRef;
	/** What it most likely is for. */
	purpose: DatasetPurpose;
	/** Why it is suggested: a dictionary table agents read, a connected system, a vector store. */
	reason: "dictionary_table" | "connected_system" | "vector_store";
	/** Who used it: agents and apps, by name, at most a few. */
	consumers: string[];
	events: number;
	lastSeen: string;
};

const MAX_CONSUMERS = 5;

/** Observed sources that look like datasets no registered dataset corresponds to, busiest first. */
export function suggestDatasets(flows: LineageFlow[], registered: Pick<Dataset, "dictionaryTables" | "lineageSources">[], limit = 50): DatasetSuggestion[] {
	const bySource = new Map<string, DatasetSuggestion & { consumerSet: Set<string> }>();
	for (const f of flows) {
		if (f.declared || !f.source) continue;
		let reason: DatasetSuggestion["reason"] | null = null;
		if (f.source.type === "dataset" && f.origin === "data_gateway") reason = "dictionary_table";
		else if (f.source.type === "connected_system" && f.origin === "mcp_gateway") reason = "connected_system";
		else if (f.source.type === "database" && VECTOR_STORE.test(f.source.name)) reason = "vector_store";
		if (!reason) continue;
		const sourceId = nodeId(f.source);
		if (registered.some((d) => coversSource(d, sourceId))) continue;
		const s = bySource.get(sourceId) ?? { sourceId, source: f.source, purpose: "rag" as DatasetPurpose, reason, consumers: [], consumerSet: new Set<string>(), events: 0, lastSeen: "" };
		s.consumerSet.add(f.consumer.name);
		s.events += f.events;
		if (f.lastSeen > s.lastSeen) s.lastSeen = f.lastSeen;
		bySource.set(sourceId, s);
	}
	return Array.from(bySource.values())
		.map(({ consumerSet, ...s }) => ({ ...s, consumers: Array.from(consumerSet).sort().slice(0, MAX_CONSUMERS) }))
		.sort((a, b) => b.events - a.events || a.sourceId.localeCompare(b.sourceId))
		.slice(0, limit);
}
