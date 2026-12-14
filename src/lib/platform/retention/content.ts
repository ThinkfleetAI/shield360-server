import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";
import { maskedKinds, type DataRetentionSettings } from "@/lib/platform/retention/model";
import { type CredentialContext, NO_CREDENTIALS } from "@/lib/platform/retention/credentials";
import { retainEventAttrs } from "@/lib/platform/retention/events";
import { maskPersonalData, maskText } from "@/lib/platform/retention/sensitive";
import { tokenizeAction } from "@/lib/platform/provenance/tokenize";

// SHIELD: data retention — taking content out of OTLP telemetry before it is
// stored.
//
// Content is recognised by attribute key, in families rather than one exact
// list, because every instrumentation spells it differently: OpenTelemetry
// GenAI (gen_ai.input.messages, gen_ai.prompt.0.content, …), OpenInference
// (input.value, llm.input_messages.0.message.content, …), OpenLLMetry,
// the Vercel AI SDK (ai.prompt, ai.response.text), vendors' own exporters
// (Claude Code's prompt and tool_parameters), and databases (db.statement).
// When a key could be content it is treated as content: dropping an attribute
// costs a detail on a trace, keeping one may keep someone's prompt for years.
// A number or a boolean is never content, so token counts and flags under
// content-looking keys survive.
//
// Two families, each with its own switch: prompts and responses (storeContent)
// and tool arguments, results, commands, queries and code (storeToolContent).
// Beyond attributes: span event attributes, the status message of AI spans
// (providers echo prompts in errors), and the body of AI log events (the
// GenAI event semantic conventions carry messages in the body). Span names
// are operation names and are left alone.
//
// SHIELD: activity provenance — agents' actions as tokenized text
// (coding_agent.action.text) are neither: they follow their own switch,
// storeActions ("Actions (tokenized)", on by default), are tokenized again
// here whatever the client did (credentials become [type:fp_…] tokens) and
// always have personal data masked. With the switch on, a span that carries
// a command or tool arguments but no action text (an older client, or one
// sending the command at metadata level) gets one made from them before the
// command is cut to its program and the arguments are dropped.
//
// Content that is kept has personal data masked when the setting asks for
// it. Shield360's own collector events arriving as log records get the same
// treatment as through the events route (events.ts).

export type ContentFamily = "prompt" | "tool";

/** SHIELD: content capture — the attributes captured contents travel in (capture/ingest.ts CAPTURE_ATTRIBUTE_PREFIX); dropped from every OTLP request. */
const CAPTURE_PREFIX = "shield360.capture.";

type AnyValue = Record<string, unknown>;
type KeyValue = { key?: unknown; value?: AnyValue };

// ---------------------------------------------------------------------------
// Classification

const TOOL_EXACT = new Set([
	"gen_ai.tool.call.arguments",
	"gen_ai.tool.call.result",
	"gen_ai.tool.arguments",
	"gen_ai.tool.result",
	"gen_ai.tool.input",
	"gen_ai.tool.output",
	"gen_ai.tool.definitions",
	"tool_input",
	"tool_result",
	"tool_output",
	"tool_response",
	"tool_parameters",
	"tool_arguments",
	"db.query.text",
	"db.statement",
	"db.query",
	"coding_agent.tool.command",
	"coding_agent.git.commit.message",
	"coding_agent.git.pull_request.title",
	"coding_agent.git.pr.title",
	"coding_agent.edit.diff",
	"code.snippet",
]);

const TOOL_PREFIXES = [
	"gen_ai.tool.call.arguments.",
	"gen_ai.tool.call.result.",
	"gen_ai.tool.definitions.",
	"llm.tools.",
	"tool_call.",
	"tool_calls.",
	"db.query.parameter.",
	"mcp.tool.arguments",
	"mcp.tool.result",
];

/** The last segment(s) of a key naming tool input or output, code or a query. */
const TOOL_SUFFIX =
	/(?:^|[._])(?:tool[._]?(?:call[._])?(?:arguments|args|input|inputs|output|outputs|result|results|parameters|params|response)|function[._](?:arguments|args)|diff|patch|source_code|sql|statement|query[._]text)$/i;

const PROMPT_EXACT = new Set([
	"gen_ai.input.messages",
	"gen_ai.output.messages",
	"gen_ai.system_instructions",
	"gen_ai.prompt",
	"gen_ai.completion",
	"gen_ai.content.prompt",
	"gen_ai.content.completion",
	"gen_ai.content.reasoning",
	"gen_ai.request.input",
	"gen_ai.request.messages",
	"gen_ai.response.output",
	"gen_ai.response.text",
	"gen_ai.response.messages",
	"gen_ai.choice",
	"gen_ai.user.message",
	"gen_ai.assistant.message",
	"gen_ai.system.message",
	"gen_ai.tool.message",
	"input",
	"output",
	"inputs",
	"outputs",
	"prompt",
	"prompts",
	"user_prompt",
	"system_prompt",
	"completion",
	"completions",
	"response",
	"messages",
	"query",
	"question",
	"answer",
	"input.value",
	"output.value",
	"llm.input_messages",
	"llm.output_messages",
	"llm.prompts",
	"llm.completions",
	"claude_code.prompt",
	"claude_code.input",
	"coding_agent.tool.agent_message",
	"coding_agent.llm.thought.text",
	"ai.prompt",
	"ai.prompt.messages",
	"ai.response.text",
	"ai.response.object",
	"ai.response.reasoning",
	"traceloop.entity.input",
	"traceloop.entity.output",
	"langfuse.observation.input",
	"langfuse.observation.output",
	"mlflow.spanInputs",
	"mlflow.spanOutputs",
]);

const PROMPT_PREFIXES = [
	"gen_ai.prompt.",
	"gen_ai.completion.",
	"gen_ai.content.",
	"gen_ai.input.messages.",
	"gen_ai.output.messages.",
	"gen_ai.request.messages.",
	"gen_ai.response.messages.",
	"gen_ai.system_instructions.",
	"llm.input_messages.",
	"llm.output_messages.",
	"llm.prompts.",
	"llm.completions.",
	"llm.prompt_template.",
	"input.",
	"output.",
	"ai.prompt.",
	"ai.response.text.",
	"claude_code.prompt.",
	"traceloop.entity.input.",
	"traceloop.entity.output.",
	"langfuse.observation.input.",
	"langfuse.observation.output.",
	"retrieval.documents.",
	"reranker.input_documents.",
	"reranker.output_documents.",
	"embedding.embeddings.",
];

/** The last segment of a key naming written text: a prompt, a message, a completion, reasoning. */
const PROMPT_SUFFIX =
	/(?:^|[._])(?:prompt|prompts|user_prompt|system_prompt|completion|completions|messages|content|contents|text|thought|thinking|reasoning|reasoning_content|instructions|input_text|output_text|response_text|transcript|question|answer)$/i;

/** Counts and measures under content-looking keys. Kept when their value is a number. */
const MEASURE = /(?:^|[._])(?:usage|token_count|tokens|count|cost|length|size)(?:[._]|$)/i;
const NUMERIC = /^-?\d+(?:\.\d+)?$/;

/** Is this value text (or text inside a list or map)? Numbers and flags are never content. */
function isTextual(value: AnyValue | undefined): boolean {
	if (!value || typeof value !== "object") return true;
	return !("intValue" in value || "doubleValue" in value || "boolValue" in value);
}

/**
 * The content family `key` belongs to, or null when it is not content.
 * `value`, when given, lets a number or flag under a content-looking key
 * through.
 */
export function contentFamilyOf(key: string, value?: AnyValue): ContentFamily | null {
	if (typeof key !== "string" || !key) return null;
	// SHIELD: activity provenance — tokenized actions have their own switch (isActionKey).
	if (isActionKey(key)) return null;
	if (key.startsWith("shield360.") || key.startsWith("coding_agent.guard.")) return null;
	if (value !== undefined && !isTextual(value)) return null;
	const family = classify(key);
	if (!family) return null;
	if (MEASURE.test(key)) {
		const s = value?.stringValue;
		if (typeof s === "string" && NUMERIC.test(s.trim())) return null;
	}
	return family;
}

function classify(key: string): ContentFamily | null {
	if (TOOL_EXACT.has(key) || TOOL_PREFIXES.some((p) => key.startsWith(p)) || TOOL_SUFFIX.test(key)) return "tool";
	if (PROMPT_EXACT.has(key) || PROMPT_PREFIXES.some((p) => key.startsWith(p)) || PROMPT_SUFFIX.test(key)) return "prompt";
	return null;
}

// ---------------------------------------------------------------------------
// SHIELD: activity provenance — tokenized actions.

/** The attribute an agent's tokenized action travels in. */
export const ACTION_TEXT_ATTRIBUTE = "coding_agent.action.text";

/** Is `key` a tokenized action (kept only with storeActions)? */
export function isActionKey(key: string): boolean {
	return key === ACTION_TEXT_ATTRIBUTE;
}

const TOOL_NAME_KEYS = ["gen_ai.tool.name", "coding_agent.tool.name", "tool.name", "mcp.tool.name"];
const TOOL_ARGUMENT_KEYS = ["gen_ai.tool.call.arguments", "gen_ai.tool.arguments", "gen_ai.tool.input", "mcp.tool.arguments", "tool_input", "tool_arguments"];

/**
 * The action a span describes, as sent: the command an agent ran, or a tool's
 * name with its arguments. "" when the span carries neither.
 */
export function rawActionOf(list: unknown): string {
	const command = kvString(list, COMMAND_ATTRIBUTE);
	if (command && command.trim()) return command;
	const args = TOOL_ARGUMENT_KEYS.map((k) => kvString(list, k)).find((v) => typeof v === "string" && v.trim());
	if (!args) return "";
	const tool = TOOL_NAME_KEYS.map((k) => kvString(list, k)).find((v) => typeof v === "string" && v.trim()) || "";
	const action = actionFromArguments(args);
	if (!action) return "";
	return tool ? `${tool} ${action}` : action;
}

/** Arguments that carry a body (what is written, a diff, a prompt), never the action itself. */
const BODY_ARGUMENTS = new Set(["content", "contents", "new_string", "old_string", "new_source", "old_source", "edits", "text", "body", "data", "patch", "diff", "file_text", "prompt", "messages", "input", "code", "source"]);
/** Arguments that are the action, preferred in this order. */
const ACTION_ARGUMENTS = ["command", "cmd", "file_path", "filePath", "path", "notebook_path", "url", "uri", "query", "pattern"];

/**
 * A tool's arguments as an action, the way the CLI hooks summarise them:
 * the command, path, URL or query when there is one, otherwise the
 * arguments with every body left out and each value cut short. Text that is
 * not a JSON object is cut short as it is.
 */
export function actionFromArguments(args: string): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(args);
	} catch {
		return args.slice(0, 256);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return typeof parsed === "string" ? parsed.slice(0, 256) : "";
	const obj = parsed as Record<string, unknown>;
	for (const key of ACTION_ARGUMENTS) {
		const value = obj[key];
		if (typeof value === "string" && value.trim()) return value.slice(0, 4096);
	}
	const kept: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(obj)) {
		if (BODY_ARGUMENTS.has(key.toLowerCase())) continue;
		kept[key] = typeof value === "string" ? value.slice(0, 256) : value && typeof value === "object" ? "…" : value;
	}
	const out = JSON.stringify(kept);
	return out === "{}" ? "" : out.slice(0, 4096);
}

/**
 * Tokenized actions in one attribute list, in place: kept (tokenized again,
 * personal data masked) with storeActions, dropped without it. With it, an
 * action is made from the command or tool arguments when none was sent.
 */
function retainActions(list: unknown, settings: DataRetentionSettings, summary: RetentionSummary, actionKey?: string, derive = false): void {
	if (!Array.isArray(list)) return;
	let found = false;
	for (let i = list.length - 1; i >= 0; i -= 1) {
		const kv = list[i] as KeyValue;
		if (typeof kv?.key !== "string" || !isActionKey(kv.key)) continue;
		const text = typeof kv.value?.stringValue === "string" ? tokenizeAction(kv.value.stringValue, actionKey) : "";
		if (!settings.storeActions || !text || found) {
			list.splice(i, 1);
			summary.removed += 1;
			continue;
		}
		found = true;
		if (text !== kv.value?.stringValue) {
			kv.value = { stringValue: text };
			summary.masked += 1;
		}
	}
	if (found || !settings.storeActions || !derive) return;
	const text = tokenizeAction(rawActionOf(list), actionKey);
	if (text) (list as KeyValue[]).push({ key: ACTION_TEXT_ATTRIBUTE, value: { stringValue: text } });
}

export function familyAllowed(family: ContentFamily, settings: DataRetentionSettings): boolean {
	return family === "prompt" ? settings.storeContent : settings.storeToolContent;
}

// ---------------------------------------------------------------------------
// In-flight content: handed to an observer before it is dropped (see in-flight.ts).

export type InFlightItem = {
	family: ContentFamily;
	/** The attribute key, or "body" / "status.message". */
	key: string;
	/** The OTLP value as it arrived (an AnyValue, or a string for a status message). */
	value: unknown;
	/** Where it came from: resource, span, span event or log record. */
	location: "resource" | "span" | "event" | "log";
	/**
	 * The decoded span, log record or resource it belongs to, so a tap can tell
	 * which pieces belong together. Only valid while the request is being
	 * handled: retention strips it before anything is delivered.
	 */
	owner?: object;
};

export type RetentionSummary = { removed: number; masked: number; bodies: number; statuses: number; events: number };

const emptySummary = (): RetentionSummary => ({ removed: 0, masked: 0, bodies: 0, statuses: 0, events: 0 });

// ---------------------------------------------------------------------------
// Values

/** Masks personal data in every string inside an AnyValue, in place. Returns how many changed. */
/** SHIELD: sensitive-value reveal — is any kind of personal data masked under `settings`? */
const masksPersonalData = (settings: DataRetentionSettings): boolean => maskedKinds(settings).length > 0;

function maskAnyValue(value: AnyValue | undefined, kinds: readonly string[], depth = 0): number {
	if (!value || typeof value !== "object" || depth > 16) return 0;
	let changed = 0;
	if (typeof value.stringValue === "string") {
		const out = maskPersonalData(value.stringValue, undefined, kinds);
		if (out !== value.stringValue) {
			value.stringValue = out;
			changed += 1;
		}
	}
	const array = (value.arrayValue as { values?: AnyValue[] } | undefined)?.values;
	if (Array.isArray(array)) for (const item of array) changed += maskAnyValue(item, kinds, depth + 1);
	const kvlist = (value.kvlistValue as { values?: KeyValue[] } | undefined)?.values;
	if (Array.isArray(kvlist)) for (const kv of kvlist) changed += maskAnyValue(kv?.value, kinds, depth + 1);
	return changed;
}

type Observe = ((item: InFlightItem) => void) | undefined;

/** A coding agent's shell command. Without tool content only the program is kept. */
export const COMMAND_ATTRIBUTE = "coding_agent.tool.command";
const MAX_COMMAND_HEAD = 64;

/** The first word of a command, masked and bounded; "" when there is none. */
export function commandHead(command: unknown): string {
	if (typeof command !== "string") return "";
	const head = command.trim().split(/\s+/)[0] || "";
	return maskText(head).slice(0, MAX_COMMAND_HEAD);
}

/** Takes content out of one attribute list in place. */
function retainAttributes(
	list: unknown,
	settings: DataRetentionSettings,
	location: InFlightItem["location"],
	summary: RetentionSummary,
	observe: Observe,
	owner?: object,
	actionKey?: string
): void {
	if (!Array.isArray(list)) return;
	// SHIELD: activity provenance — before the command is cut and arguments dropped.
	retainActions(list, settings, summary, actionKey, location === "span");
	for (let i = list.length - 1; i >= 0; i -= 1) {
		const kv = list[i] as KeyValue;
		if (typeof kv?.key !== "string") continue;
		// SHIELD: content capture — captured request contents travel only in their
		// own ingest (lib/platform/capture/ingest.ts), never in telemetry.
		if (kv.key.startsWith(CAPTURE_PREFIX)) {
			list.splice(i, 1);
			summary.removed += 1;
			continue;
		}
		const family = contentFamilyOf(kv.key, kv.value);
		if (!family) continue;
		observe?.({ family, key: kv.key, value: kv.value, location, owner });
		if (!familyAllowed(family, settings) && kv.key === COMMAND_ATTRIBUTE) {
			// As the CLI sends it below full capture: the program, not its arguments.
			const head = commandHead(kv.value?.stringValue);
			if (head) {
				if (head !== kv.value?.stringValue) {
					kv.value = { stringValue: head };
					summary.removed += 1;
				}
				continue;
			}
		}
		if (!familyAllowed(family, settings)) {
			list.splice(i, 1);
			summary.removed += 1;
		} else if (masksPersonalData(settings)) {
			summary.masked += maskAnyValue(kv.value, maskedKinds(settings));
		}
	}
}

function kvString(list: unknown, key: string): string | undefined {
	if (!Array.isArray(list)) return undefined;
	const hit = (list as KeyValue[]).find((kv) => kv?.key === key);
	const value = hit?.value?.stringValue;
	return typeof value === "string" ? value : undefined;
}

const AI_PREFIX = /^(?:gen_ai|llm|ai|claude_code|codex|cursor|coding_agent|openinference|traceloop|langfuse|mlflow|embedding|retrieval|reranker|tool)[._]/;

/** Does this span or record speak about an AI call (so its status or body may echo content)? */
function isAiItem(name: string, list: unknown): boolean {
	if (AI_PREFIX.test(name)) return true;
	if (!Array.isArray(list)) return false;
	return (list as KeyValue[]).some((kv) => typeof kv?.key === "string" && (AI_PREFIX.test(kv.key) || classify(kv.key) !== null));
}

/** Tool events (a tool's result, a tool decision) carry tool content; everything else, prompt content. */
const familyOfEvent = (name: string): ContentFamily => (/tool|mcp|command|bash|shell|edit|diff/i.test(name) ? "tool" : "prompt");

// ---------------------------------------------------------------------------
// Requests

type Item = Record<string, unknown>;
const items = (value: unknown): Item[] => (Array.isArray(value) ? (value as Item[]) : []);

function retainSpan(span: Item, settings: DataRetentionSettings, summary: RetentionSummary, observe: Observe, actionKey?: string) {
	const name = typeof span.name === "string" ? span.name : "";
	const ai = isAiItem(name, span.attributes);
	retainAttributes(span.attributes, settings, "span", summary, observe, span, actionKey);
	for (const event of items(span.events)) retainAttributes(event?.attributes, settings, "event", summary, observe, span, actionKey);
	const status = span.status as { message?: unknown } | undefined;
	if (ai && status && typeof status.message === "string" && status.message) {
		const family = familyOfEvent(name);
		observe?.({ family, key: "status.message", value: status.message, location: "span", owner: span });
		if (!familyAllowed(family, settings)) {
			delete status.message;
			summary.statuses += 1;
		} else if (masksPersonalData(settings)) {
			const out = maskPersonalData(status.message, undefined, maskedKinds(settings));
			if (out !== status.message) {
				status.message = out;
				summary.masked += 1;
			}
		}
	}
}

function retainLogRecord(record: Item, settings: DataRetentionSettings, summary: RetentionSummary, observe: Observe, credentials: CredentialContext = NO_CREDENTIALS, actionKey?: string) {
	const eventName = (typeof record.eventName === "string" && record.eventName) || kvString(record.attributes, "event.name") || "";
	// Shield360's own collector events: the events route's rules.
	if ((Object.values(COLLECTOR_EVENTS) as string[]).includes(eventName)) {
		retainCollectorEventRecord(eventName, record, settings, summary, credentials);
		return;
	}
	const ai = isAiItem(eventName, record.attributes);
	retainAttributes(record.attributes, settings, "log", summary, observe, record, actionKey);
	if (record.body === undefined || record.body === null) return;
	// SHIELD: application logs — an application's own log message is not AI
	// content: it is kept whatever the content switches say (a log product
	// that dropped messages would be useless), but personal data in it is
	// masked whenever the setting masks it, as in kept content. Secrets are
	// scrubbed from every body at enrichment (otlp/enrich/index.ts).
	if (!ai) {
		if (masksPersonalData(settings)) summary.masked += maskAnyValue(record.body as AnyValue, maskedKinds(settings));
		return;
	}
	const family = familyOfEvent(eventName);
	observe?.({ family, key: "body", value: record.body, location: "log", owner: record });
	if (!familyAllowed(family, settings)) {
		delete record.body;
		summary.bodies += 1;
	} else if (masksPersonalData(settings)) {
		summary.masked += maskAnyValue(record.body as AnyValue, maskedKinds(settings));
	}
}

function retainCollectorEventRecord(name: string, record: Item, settings: DataRetentionSettings, summary: RetentionSummary, credentials: CredentialContext) {
	const list = Array.isArray(record.attributes) ? (record.attributes as KeyValue[]) : [];
	const before: Record<string, unknown> = {};
	for (const kv of list) if (typeof kv?.key === "string" && typeof kv.value?.stringValue === "string") before[kv.key] = kv.value.stringValue;
	const after = retainEventAttrs(name, before, settings, credentials);
	if (after === before) return;
	const next: KeyValue[] = [];
	for (const kv of list) {
		if (typeof kv?.key !== "string" || !(kv.key in before)) {
			next.push(kv);
			continue;
		}
		if (!(kv.key in after)) continue;
		next.push(after[kv.key] === before[kv.key] ? kv : { key: kv.key, value: { stringValue: String(after[kv.key]) } });
	}
	// A key the rules add (none today) is appended.
	for (const [key, value] of Object.entries(after)) if (!(key in before)) next.push({ key, value: { stringValue: String(value) } });
	record.attributes = next;
	summary.events += 1;
}

const METRIC_KINDS = ["gauge", "sum", "histogram", "exponentialHistogram", "summary"] as const;

/**
 * Takes out of a decoded OTLP export request, in place, every piece of
 * content `settings` does not keep, and masks personal data in what it keeps
 * when asked. `observe`, when given, sees each piece of content before
 * anything is decided about it (in-flight evaluation).
 */
export function retainOtlpRequest(
	signal: "traces" | "logs" | "metrics",
	request: Record<string, unknown>,
	settings: DataRetentionSettings,
	observe?: (item: InFlightItem) => void,
	credentials: CredentialContext = NO_CREDENTIALS,
	/** SHIELD: activity provenance — the key credential tokens are fingerprinted with. */
	options: { actionKey?: string } = {}
): RetentionSummary {
	const summary = emptySummary();
	const { actionKey } = options;
	const listKey = signal === "traces" ? "resourceSpans" : signal === "logs" ? "resourceLogs" : "resourceMetrics";
	const scopeKey = signal === "traces" ? "scopeSpans" : signal === "logs" ? "scopeLogs" : "scopeMetrics";
	for (const resourceEntry of items(request[listKey])) {
		const resource = resourceEntry?.resource as Item | undefined;
		retainAttributes(resource?.attributes, settings, "resource", summary, observe, resource, actionKey);
		for (const scope of items(resourceEntry?.[scopeKey])) {
			if (signal === "traces") {
				for (const span of items(scope?.spans)) retainSpan(span, settings, summary, observe, actionKey);
			} else if (signal === "logs") {
				for (const record of items(scope?.logRecords)) retainLogRecord(record, settings, summary, observe, credentials, actionKey);
			} else {
				for (const metric of items(scope?.metrics)) {
					for (const kind of METRIC_KINDS) {
						const points = (metric?.[kind] as Item | undefined)?.dataPoints;
						for (const point of items(points)) retainAttributes(point?.attributes, settings, "resource", summary, observe);
					}
				}
			}
		}
	}
	return summary;
}

// ---------------------------------------------------------------------------
// Rows: the fallback when enrichment fails after rows were made (write.ts).

type Row = Record<string, unknown>;

function retainMap(map: unknown, settings: DataRetentionSettings): void {
	if (!map || typeof map !== "object" || Array.isArray(map)) return;
	const attrs = map as Record<string, unknown>;
	for (const key of Object.keys(attrs)) {
		const value = attrs[key];
		// SHIELD: activity provenance — no key here, so tokens carry the type alone.
		if (isActionKey(key)) {
			const text = settings.storeActions ? tokenizeAction(value) : "";
			if (text) attrs[key] = text;
			else delete attrs[key];
			continue;
		}
		const family = contentFamilyOf(key, typeof value === "string" ? { stringValue: value } : undefined);
		if (!family) continue;
		if (!familyAllowed(family, settings) && key === COMMAND_ATTRIBUTE && commandHead(value)) attrs[key] = commandHead(value);
		else if (!familyAllowed(family, settings)) delete attrs[key];
		else if (masksPersonalData(settings) && typeof value === "string") attrs[key] = maskPersonalData(value, undefined, maskedKinds(settings));
	}
}

/**
 * The row-level twin of retainOtlpRequest, for rows already shaped for
 * ClickHouse: attribute maps, event attributes, status messages and log
 * bodies. Used to fail closed (with the strictest settings) when the
 * enrichment that would otherwise have run cannot.
 */
export function retainRows(table: "traces" | "logs", rows: Row[], settings: DataRetentionSettings): void {
	for (const row of rows) {
		retainMap(row.ResourceAttributes, settings);
		if (table === "traces") {
			const name = typeof row.SpanName === "string" ? row.SpanName : "";
			const ai = isAiItem(name, Object.keys((row.SpanAttributes as Row) || {}).map((key) => ({ key })));
			retainMap(row.SpanAttributes, settings);
			for (const event of Array.isArray(row["Events.Attributes"]) ? (row["Events.Attributes"] as unknown[]) : []) retainMap(event, settings);
			if (ai && typeof row.StatusMessage === "string" && row.StatusMessage && !familyAllowed(familyOfEvent(name), settings)) row.StatusMessage = "";
		} else {
			const name = typeof row.EventName === "string" ? row.EventName : "";
			const attrs = (row.LogAttributes as Row) || {};
			if ((Object.values(COLLECTOR_EVENTS) as string[]).includes(name)) {
				row.LogAttributes = retainEventAttrs(name, attrs, settings);
				continue;
			}
			const ai = isAiItem(name, Object.keys(attrs).map((key) => ({ key })));
			retainMap(row.LogAttributes, settings);
			if (ai && typeof row.Body === "string" && row.Body && !familyAllowed(familyOfEvent(name), settings)) row.Body = "";
			// SHIELD: application logs — personal data masked in an application's own message (as retainLogRecord).
			else if (!ai && masksPersonalData(settings) && typeof row.Body === "string" && row.Body) row.Body = maskPersonalData(row.Body, undefined, maskedKinds(settings));
		}
	}
}
