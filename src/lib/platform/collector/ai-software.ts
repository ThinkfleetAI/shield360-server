// SHIELD: AI software inventory — what ingest keeps of an `ai_software`
// record, whatever the machine sent.
//
// A current collector already reduces an MCP server to its name, transport and
// the command's file name or the URL's host, and writes an install path with
// the home directory as `~` (cli/internal/collector/aisoftware). This is for
// collectors that do not — an old build, a modified binary — so the promise
// does not rest on every endpoint: an MCP target that is a URL is cut to its
// host, a command to its file name, an install path in a home directory to
// `~/…`, and fields that do not belong to an item's kind are dropped.
//
// SHIELD: installed_app is every other installed application, reported with
// the AI signatures found inside it (evidence) so it can be classified
// (app-class.ts). Evidence is kept only as signature IDs; anything else a
// machine put there is dropped.

import { cleanEvidence } from "@/lib/platform/collector/app-class";

export const AI_SOFTWARE_KINDS = ["app", "runtime", "ide_extension", "mcp_server", "installed_app"] as const;
export type AiSoftwareKind = (typeof AI_SOFTWARE_KINDS)[number];

export const AI_SOFTWARE_ATTRS = {
	kind: "shield360.ai_software.kind",
	identifier: "shield360.ai_software.identifier",
	catalogId: "shield360.ai_software.catalog_id",
	name: "shield360.ai_software.name",
	vendor: "shield360.ai_software.vendor",
	version: "shield360.ai_software.version",
	path: "shield360.ai_software.path",
	user: "shield360.ai_software.user",
	client: "shield360.ai_software.client",
	transport: "shield360.ai_software.transport",
	target: "shield360.ai_software.target",
	models: "shield360.ai_software.models",
	evidence: "shield360.ai_software.evidence",
	// SHIELD: agent sandboxes — a runtime's running sandbox count (NVIDIA OpenShell).
	sandboxes: "shield360.ai_software.sandboxes",
} as const;

type Attrs = Record<string, unknown>;

const isKind = (value: unknown): value is AiSoftwareKind => typeof value === "string" && (AI_SOFTWARE_KINDS as readonly string[]).includes(value);

/** A URL's host and port, never its credentials, path or query. */
export function hostOnly(raw: string): string {
	try {
		const url = new URL(raw);
		return url.port ? `${url.hostname}:${url.port}` : url.hostname;
	} catch {
		return "";
	}
}

/** A command's file name: no directory, no arguments, only file-name characters. */
export function commandOnly(raw: string): string {
	let c = raw.trim();
	const exe = c.toLowerCase().indexOf(".exe");
	if (exe >= 0) c = c.slice(0, exe + 4);
	else c = c.split(/\s+/)[0] || "";
	c = c.replace(/^["']+|["']+$/g, "");
	c = c.slice(Math.max(c.lastIndexOf("/"), c.lastIndexOf("\\")) + 1);
	const match = /^[A-Za-z0-9._+-]{1,64}/.exec(c);
	return match ? match[0] : "";
}

/** An MCP server's target as the platform keeps it. */
export function mcpTarget(raw: unknown): string {
	if (typeof raw !== "string" || !raw.trim()) return "";
	return raw.includes("://") ? hostOnly(raw.trim()) : commandOnly(raw);
}

const HOME_PREFIX = /^(?:\/Users\/[^/]+|\/home\/[^/]+|\/root|[A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/][^\\/]+)(?=$|[\\/])/i;

/** An install path with any home directory written as `~`. */
export function withoutHome(raw: unknown): string {
	if (typeof raw !== "string") return "";
	return raw.replace(HOME_PREFIX, "~").replace(/\\/g, "/");
}

/**
 * The attributes of one `ai_software` record as they may be kept, or null
 * when the record is not one (no identifier, an unknown kind).
 */
export function sanitiseAiSoftware(attrs: Attrs): { attrs: Attrs; changed: boolean } | null {
	const a = AI_SOFTWARE_ATTRS;
	const kind = attrs[a.kind];
	const identifier = attrs[a.identifier];
	if (!isKind(kind) || typeof identifier !== "string" || !identifier.trim()) return null;
	const out: Attrs = { ...attrs };
	const drop = (key: string) => {
		if (key in out) delete out[key];
	};
	const app = kind === "app" || kind === "installed_app";
	if (app) {
		if (out[a.path] !== undefined) out[a.path] = withoutHome(out[a.path]);
		if (out[a.evidence] !== undefined) out[a.evidence] = cleanEvidence(out[a.evidence]).join(",");
	} else {
		drop(a.path);
		drop(a.evidence);
	}
	if (kind === "installed_app") drop(a.catalogId);
	if (kind !== "runtime") drop(a.models);
	// SHIELD: only a runtime runs sandboxes; a count, never anything else.
	if (kind !== "runtime") drop(a.sandboxes);
	else if (out[a.sandboxes] !== undefined) {
		const n = Number(out[a.sandboxes]);
		if (Number.isFinite(n) && n >= 0) out[a.sandboxes] = Math.min(Math.floor(n), 100_000);
		else drop(a.sandboxes);
	}
	if (kind === "mcp_server") {
		out[a.target] = mcpTarget(out[a.target]);
		drop(a.version);
		drop(a.catalogId);
	}
	const changed = Object.keys(attrs).some((key) => attrs[key] !== out[key]) || Object.keys(out).length !== Object.keys(attrs).length;
	return { attrs: changed ? out : attrs, changed };
}
