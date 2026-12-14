import type { ToolAction } from "./types";

// SHIELD: agent authorization — which action scope a tool call needs.
//
// In order: the tool's own MCP annotations (destructiveHint, readOnlyHint),
// the HTTP method of a wrapped API operation, then its name. Anything that
// cannot be shown to only read is a write: a tool of unknown effect never
// passes as read-only.
//
// By name, a tool reads only when its name starts with a read verb AND no
// word anywhere in it changes or sends something: "get_and_update_record",
// "list_then_delete", "searchAndSend" and "export_report" are not reads. A
// delete verb anywhere makes it a delete, the widest scope.

/** The hints a tool's MCP server gave (tools/list annotations). Hints only: they can narrow a classification to read, never widen past delete. */
export type ToolAnnotations = { readOnlyHint?: unknown; destructiveHint?: unknown };

const READ_FIRST = new Set(["get", "list", "search", "read", "describe", "find", "fetch", "view", "show", "count", "lookup"]);
const DELETE_WORDS = new Set(["delete", "remove", "destroy", "purge", "drop", "erase", "revoke", "archive", "trash", "unlink", "wipe", "truncate", "clear", "reset"]);
const WRITE_WORDS = new Set([
	"add",
	"apply",
	"approve",
	"assign",
	"cancel",
	"close",
	"comment",
	"commit",
	"copy",
	"create",
	"deploy",
	"disable",
	"edit",
	"email",
	"enable",
	"execute",
	"export",
	"fix",
	"fork",
	"grant",
	"import",
	"insert",
	"invite",
	"merge",
	"modify",
	"move",
	"patch",
	"pay",
	"post",
	"publish",
	"push",
	"put",
	"rename",
	"reply",
	"run",
	"save",
	"send",
	"set",
	"share",
	"submit",
	"sync",
	"transfer",
	"trigger",
	"update",
	"upload",
	"upsert",
	"write",
]);

/** "searchAndSendEmail" → ["search", "and", "send", "email"]; "list-repos_v2" → ["list", "repos", "v2"]. */
export function nameWords(name: string): string[] {
	return name
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
}

type ToolShape = {
	/** The tool's own name, without the service prefix. */
	name: string;
	http?: { method?: string } | null;
	annotations?: ToolAnnotations | null;
};

export function actionOfTool(tool: ToolShape): ToolAction {
	const notes = tool.annotations;
	if (notes && notes.destructiveHint === true) return "delete";
	if (notes && notes.readOnlyHint === true) return "read";
	const method = (tool.http?.method || "").toUpperCase();
	if (method === "DELETE") return "delete";
	if (method === "GET" || method === "HEAD") return "read";
	if (method) return "write";
	const words = nameWords(tool.name.split(".").pop() || tool.name);
	if (words.some((w) => DELETE_WORDS.has(w))) return "delete";
	if (words.length && READ_FIRST.has(words[0]) && !words.some((w) => WRITE_WORDS.has(w))) return "read";
	return "write";
}

/** The action scope an outbound HTTP method needs. */
export function actionOfMethod(method: string | null | undefined): ToolAction {
	const verb = (method || "GET").toUpperCase();
	if (verb === "DELETE") return "delete";
	if (verb === "GET" || verb === "HEAD" || verb === "OPTIONS") return "read";
	return "write";
}
