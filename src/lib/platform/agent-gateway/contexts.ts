import { dataCollector } from "@/lib/platform/common";
import { SHIELD360_CONTEXTS_TABLE_NAME } from "@/lib/platform/context/table-details";

// Contexts, as an agent reads them through the gateway: active ones only, of
// the tenant the agent belongs to, and only those it has been granted.
//
// A context can link documents from a document source (kept in its meta
// properties as `documents`). Linking is the administrator's decision to share
// that file with whoever may read the context, so reading a linked document
// needs the context grant, not a folder grant on the source.

export type LinkedDocument = { resourceId: string; fileId: string; name: string };

export type AgentContext = {
	id: string;
	name: string;
	description: string;
	tags: string[];
	content?: string;
	documents?: LinkedDocument[];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CONTENT = 200_000;

function parseJson(raw: unknown): unknown {
	if (typeof raw !== "string") return raw;
	try {
		return JSON.parse(raw);
	} catch {
		// Rows created before the insert stopped SQL-escaping hold \" for ".
		try {
			return JSON.parse(raw.replace(/\\(["\\])/g, "$1"));
		} catch {
			return undefined;
		}
	}
}

function tags(raw: unknown): string[] {
	const parsed = parseJson(raw);
	return Array.isArray(parsed) ? parsed.map(String) : [];
}

export function linkedDocuments(metaProperties: unknown): LinkedDocument[] {
	const meta = parseJson(metaProperties) as { documents?: unknown } | undefined;
	if (!meta || !Array.isArray(meta.documents)) return [];
	return meta.documents
		.filter((d): d is Record<string, unknown> => !!d && typeof d === "object")
		.map((d) => ({ resourceId: String(d.resourceId || ""), fileId: String(d.fileId || ""), name: String(d.name || "") }))
		.filter((d) => d.resourceId && d.fileId);
}

/**
 * The contexts an agent may see. `allowed` is the granted ids, or "*" for all.
 */
export async function listAgentContexts(tenantId: string, allowed: Set<string> | "*"): Promise<AgentContext[]> {
	if (allowed !== "*" && allowed.size === 0) return [];
	const ids = allowed === "*" ? [] : Array.from(allowed).filter((id) => UUID.test(id));
	if (allowed !== "*" && ids.length === 0) return [];
	const filter = allowed === "*" ? "" : `AND id IN (${ids.map((id) => `'${id}'`).join(", ")})`;
	const { data, err } = await dataCollector(
		{
			query: `SELECT id, name, description, tags FROM ${SHIELD360_CONTEXTS_TABLE_NAME}
				WHERE status = 'ACTIVE' ${filter} ORDER BY name LIMIT 500`,
		},
		"query",
		tenantId
	);
	if (err || !Array.isArray(data)) return [];
	return (data as Record<string, unknown>[]).map((row) => ({
		id: String(row.id),
		name: String(row.name || ""),
		description: String(row.description || ""),
		tags: tags(row.tags),
	}));
}

export async function readAgentContext(
	tenantId: string,
	allowed: Set<string> | "*",
	id: string
): Promise<AgentContext | null> {
	if (!UUID.test(id)) return null;
	if (allowed !== "*" && !allowed.has(id)) return null;
	const { data, err } = await dataCollector(
		{
			query: `SELECT id, name, description, tags, content, meta_properties FROM ${SHIELD360_CONTEXTS_TABLE_NAME}
				WHERE id = '${id}' AND status = 'ACTIVE' LIMIT 1`,
		},
		"query",
		tenantId
	);
	const row = !err && Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
	if (!row) return null;
	const documents = linkedDocuments(row.meta_properties);
	return {
		id: String(row.id),
		name: String(row.name || ""),
		description: String(row.description || ""),
		tags: tags(row.tags),
		content: String(row.content || "").slice(0, MAX_CONTENT),
		...(documents.length ? { documents } : {}),
	};
}
