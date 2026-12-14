import { normalizeVendor } from "@/lib/platform/collector/ai-catalog";
import type { Pseudonymiser } from "../privacy";
import { runAnalystTask } from "../service";
import { isAiCategory, isFindingConfidence, type AiCategory, type FindingConfidence } from "../types";
import type { Candidate } from "./hints";

// The classification's model half: only the names the hints could not
// decide, and only what is needed to judge them — the domain, application or
// MCP server's name and aggregate counts. Never a URL, a path, a query or a
// person: the brief is built from the candidate's name and numbers alone, and
// the name is passed through the run's pseudonymiser in case it holds one.

export const MAX_AMBIGUOUS_PER_SCAN = 25;
const MAX_OUTPUT_TOKENS = 1_200;
const TIMEOUT_MS = 45_000;

export const CLASSIFY_SYSTEM_PROMPT = [
	"You are Shield360's AI analyst. Each line below is a website domain, a desktop application or an MCP server that people in an organization started using this week, with how much it was used, or an application installed on their computers (type installed_app: its name and its bundle ID or executable, with the computers it is on).",
	"For each, say whether it is an AI service or product (a chatbot, a model API, an AI coding, image, audio or video tool), which company makes it, and its category.",
	'Answer with a JSON array only, one object per line in the same order: {"id": <the id>, "ai": true or false, "vendor": "<company, lower case, or empty>", "category": "chat" | "api" | "coding" | "image" | "audio" | "video" | "agent_tool" | "other", "confidence": "low" | "medium" | "high"}.',
	"Judge from the name you are given and what you know of it. If you do not recognize it, answer ai false with low confidence. No prose.",
].join(" ");

const UNITS: Record<Candidate["kind"], string> = { domain: "visits", app: "seconds", mcp_server: "calls", installed_app: "computers" };

/** What the model is sent: one JSON object per name, with an id, the kind, the name and the counts. */
export function classificationBrief(items: Candidate[], p: Pseudonymiser): string {
	return items
		.map((c, i) =>
			JSON.stringify({
				id: i + 1,
				type: c.kind,
				// SHIELD: an installed app by its own name and its identifier.
				name: p.text(c.kind === "installed_app" && c.displayName ? `${c.displayName} (${c.name})` : c.name),
				activity: c.activity,
				unit: UNITS[c.kind],
				people: c.people,
				machines: c.machines,
			})
		)
		.join("\n");
}

export type ModelVerdict = { ai: boolean; vendor: string; category: AiCategory; confidence: FindingConfidence };

const VENDOR = /^[a-z0-9][a-z0-9 ._-]{0,63}$/i;

/** The model's answers by id; anything malformed is left out (and so left undecided). */
export function parseClassificationAnswer(text: string, count: number): Map<number, ModelVerdict> {
	const out = new Map<number, ModelVerdict>();
	const start = text.indexOf("[");
	const end = text.lastIndexOf("]");
	if (start < 0 || end <= start) return out;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text.slice(start, end + 1));
	} catch {
		return out;
	}
	if (!Array.isArray(parsed)) return out;
	for (const item of parsed) {
		if (!item || typeof item !== "object") continue;
		const o = item as Record<string, unknown>;
		const id = Number(o.id);
		if (!Number.isInteger(id) || id < 1 || id > count || out.has(id) || typeof o.ai !== "boolean") continue;
		const vendor = typeof o.vendor === "string" && VENDOR.test(o.vendor.trim()) ? normalizeVendor(o.vendor.trim()) : "";
		out.set(id, {
			ai: o.ai,
			vendor,
			category: isAiCategory(o.category) ? o.category : "other",
			confidence: isFindingConfidence(o.confidence) ? o.confidence : "low",
		});
	}
	return out;
}

/**
 * Asks the model about the ambiguous names, in one bounded call. Null when
 * the analyst could not run (off, no model, over budget) or the call failed:
 * the names stay undecided and are asked about on a later scan.
 */
export async function classifyAmbiguous(
	target: { organisationId: string; databaseConfigId: string },
	items: Candidate[],
	now: Date
): Promise<Map<number, ModelVerdict> | null> {
	if (!items.length) return new Map();
	const result = await runAnalystTask({
		organisationId: target.organisationId,
		databaseConfigId: target.databaseConfigId,
		feature: "analyst.classification",
		subject: { type: "classification", id: target.databaseConfigId },
		now: () => now,
		maxSteps: 1,
		maxOutputTokens: MAX_OUTPUT_TOKENS,
		timeoutMs: TIMEOUT_MS,
		prepare: async ({ pseudonymiser }) => ({
			system: CLASSIFY_SYSTEM_PROMPT,
			brief: classificationBrief(items, pseudonymiser),
			wrapUp: "Answer now with the JSON array.",
			inputSummary: {
				names: items.length,
				domains: items.filter((c) => c.kind === "domain").length,
				apps: items.filter((c) => c.kind === "app").length,
				mcpServers: items.filter((c) => c.kind === "mcp_server").length,
				installedApps: items.filter((c) => c.kind === "installed_app").length,
			},
		}),
	});
	if (result.status !== "ok") return null;
	return parseClassificationAnswer(result.text, items.length);
}
