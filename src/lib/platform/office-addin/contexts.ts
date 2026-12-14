import { dataCollector } from "@/lib/platform/common";
import { SHIELD360_CONTEXTS_TABLE_NAME } from "@/lib/platform/context/table-details";
import { OFFICE_ADDIN_PROCEDURE_TAG, OFFICE_ADDIN_SOURCE_TAG } from "@/constants/office-addin";
import { parseChecklist } from "./checklist";

// SHIELD: Shield360 for Microsoft 365 — what the add-in reads from the
// Context hub. An administrator marks an active context with a tag:
//   approved-source  company text a content check may treat as the truth;
//   procedure        a checklist for a task, one step per line.
// Nothing new to configure: the Context hub already has the editor, the
// active/inactive switch and the audit trail.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LISTED = 500;
export const MAX_SOURCES = 20;
/** Characters of one source a check reads. */
export const MAX_SOURCE_CHARS = 20_000;
/** Characters of all sources together a check reads. */
export const MAX_SOURCES_CHARS = 60_000;
const MAX_PROCEDURES = 100;
const MAX_PROCEDURE_CHARS = 20_000;

export type ContextRow = { id: string; name: string; description: string; tags: string[]; content?: string };
export type ApprovedSource = { id: string; name: string; content: string };
export type Procedure = { id: string; name: string; description: string; steps: string[] };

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

export function tagsOf(raw: unknown): string[] {
	const parsed = parseJson(raw);
	return Array.isArray(parsed) ? parsed.map((t) => String(t).trim().toLowerCase()).filter(Boolean) : [];
}

async function activeContexts(tenantId: string): Promise<ContextRow[]> {
	const { data, err } = await dataCollector(
		{ query: `SELECT id, name, description, tags FROM ${SHIELD360_CONTEXTS_TABLE_NAME} WHERE status = 'ACTIVE' ORDER BY name LIMIT ${MAX_LISTED}` },
		"query",
		tenantId
	);
	if (err || !Array.isArray(data)) return [];
	return (data as Record<string, unknown>[]).map((row) => ({
		id: String(row.id || ""),
		name: String(row.name || ""),
		description: String(row.description || ""),
		tags: tagsOf(row.tags),
	}));
}

async function contentsOf(tenantId: string, ids: string[]): Promise<Map<string, string>> {
	const safe = ids.filter((id) => UUID.test(id));
	if (!safe.length) return new Map();
	const { data, err } = await dataCollector(
		{
			query: `SELECT id, content FROM ${SHIELD360_CONTEXTS_TABLE_NAME} WHERE status = 'ACTIVE' AND id IN (${safe.map((id) => `'${id}'`).join(", ")})`,
		},
		"query",
		tenantId
	);
	if (err || !Array.isArray(data)) return new Map();
	return new Map((data as Record<string, unknown>[]).map((row) => [String(row.id), String(row.content || "")]));
}

/** Fits sources into the check's budget: each capped, the total capped, in name order. */
export function budgetSources(sources: ApprovedSource[]): ApprovedSource[] {
	const out: ApprovedSource[] = [];
	let left = MAX_SOURCES_CHARS;
	for (const s of sources.slice(0, MAX_SOURCES)) {
		if (left <= 0) break;
		const content = s.content.slice(0, Math.min(MAX_SOURCE_CHARS, left));
		if (!content.trim()) continue;
		out.push({ ...s, content });
		left -= content.length;
	}
	return out;
}

/** The approved company sources of an environment, ready for a check. */
export async function approvedSources(tenantId: string): Promise<ApprovedSource[]> {
	const tagged = (await activeContexts(tenantId)).filter((c) => c.tags.includes(OFFICE_ADDIN_SOURCE_TAG) && UUID.test(c.id)).slice(0, MAX_SOURCES);
	const contents = await contentsOf(tenantId, tagged.map((c) => c.id));
	return budgetSources(tagged.map((c) => ({ id: c.id, name: c.name, content: contents.get(c.id) || "" })));
}

/** The procedure checklists of an environment. */
export async function procedures(tenantId: string): Promise<Procedure[]> {
	const tagged = (await activeContexts(tenantId)).filter((c) => c.tags.includes(OFFICE_ADDIN_PROCEDURE_TAG) && UUID.test(c.id)).slice(0, MAX_PROCEDURES);
	const contents = await contentsOf(tenantId, tagged.map((c) => c.id));
	return tagged
		.map((c) => ({ id: c.id, name: c.name, description: c.description, steps: parseChecklist((contents.get(c.id) || "").slice(0, MAX_PROCEDURE_CHARS)) }))
		.filter((p) => p.steps.length > 0);
}
