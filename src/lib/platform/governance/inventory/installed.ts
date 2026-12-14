import { catalogAppClass, normalizeVendor } from "@/lib/platform/collector/ai-catalog";
import type { AppClassSource } from "@/lib/platform/collector/app-class";
import { modelKey, toolKey, vendorKey } from "./keys";
import type { ApprovalCheck, AssetInstall, AssetType, EvidenceSource, EvidenceUnit, InventoryAsset } from "./types";

// SHIELD: AI software inventory — what collectors found installed or
// configured (shield360_collector_ai_software), as inventory assets.
//
// Keys come from what identifies the software, never from a display name a
// machine reported:
//
//   app, runtime     tool:<catalog id>   the collector's catalog id, chosen to
//                                        equal the tool key the same product
//                                        has when it is seen in use, so an
//                                        installed ChatGPT and time spent in
//                                        ChatGPT are one asset
//   ide_extension    ext:<extension id>  "ext:github.copilot", one asset across
//                                        every editor it is installed in
//   mcp_server       mcpcfg:<name>       a server configured in an AI client,
//                                        by the name it was given
//   installed_app    SHIELD: an installed application classified as AI
//                    (collector/app-class.ts). An AI product the catalogue
//                    names is tool:<its name>, as its activity is; anything
//                    else is keyed by identifier — app:bundle:<bundle id>,
//                    the key the same app has when seen on the network, or
//                    app:installed:<executable or desktop id> — so the key
//                    does not change when a reviewer decides it (overriding the
//                    catalogue or not), or when the decision reaches the
//                    collector and it reports the app under its identifier.
//
// A local runtime's models become model assets, checked against the approved
// list with the runtime as their provider.

/** One row of the read in sources.ts: one item on one machine for one person. */
export type InstalledInput = {
	kind: string;
	identifier: string;
	catalogId: string;
	name: string;
	vendor: string;
	version: string;
	client: string;
	transport: string;
	target: string;
	models: string[];
	path: string;
	user: string;
	host: string;
	first: string;
	last: string;
	/** SHIELD: apps and installed apps — the AI signatures found inside it. */
	evidence?: string[];
	/** SHIELD: what it was classified as (collector/app-class.ts); an installed app without one is not AI and is left out. */
	aiClass?: "ai_tool" | "ai_built_in";
	/** SHIELD: agent sandboxes — a runtime that runs them (NVIDIA OpenShell's gateway): how many were running. */
	sandboxes?: number;
	aiClassSource?: AppClassSource;
};

const MAX_KEY_PART = 200;
const part = (value: string) => value.trim().toLowerCase().slice(0, MAX_KEY_PART);

export const extensionKey = (id: string) => `ext:${part(id)}`;
export const mcpConfigKey = (name: string) => `mcpcfg:${part(name)}`;

/** SHIELD: an installed application's identifier-based key. */
export function installedAppKey(identifier: string): string {
	const id = part(identifier);
	const bundle = id.includes(".") && !id.endsWith(".exe") && !id.includes(":") && !id.includes(" ");
	return bundle ? `app:bundle:${id}` : `app:installed:${id}`;
}

/** The asset an installed item belongs to, or null when it names nothing. */
export function installedAsset(row: Pick<InstalledInput, "kind" | "identifier" | "catalogId">): { key: string; type: AssetType } | null {
	const id = row.identifier.trim();
	if (!id) return null;
	switch (row.kind) {
		case "app":
			// SHIELD: an app the collector recognised from a reviewer's decision
			// (the platform sends those under their identifier, so the catalog
			// id is the identifier's letters and digits) keeps the key it had
			// as an installed app.
			if (row.catalogId && row.catalogId === id.toLowerCase().replace(/[^a-z0-9]/g, "")) return { key: installedAppKey(id), type: "tool" };
		// falls through
		case "runtime": {
			const key = toolKey(row.catalogId || id);
			return key === "tool:" ? null : { key, type: "tool" };
		}
		case "installed_app": {
			const listed = catalogAppClass({ identifier: id });
			if (listed?.class === "ai_tool") return { key: toolKey(listed.name), type: "tool" };
			return { key: installedAppKey(id), type: "tool" };
		}
		case "ide_extension":
			return { key: extensionKey(id), type: "tool" };
		case "mcp_server":
			return { key: mcpConfigKey(id), type: "mcp_server" };
	}
	return null;
}

type Use = {
	user?: string;
	host?: string;
	first?: string | null;
	last?: string | null;
	evidence?: { source: EvidenceSource; name: string; count: number; unit: EvidenceUnit; detail?: string };
	check?: ApprovalCheck;
	related?: string[];
};

/** What assemble.ts lends this file: its register's operations. */
export type InstalledRegister<A> = {
	touch: (key: string, type: AssetType, name: string, vendor: string) => A;
	use: (acc: A, use: Use) => void;
	attr: (acc: A, field: string, ...values: (string | null | undefined)[]) => void;
	vendorUse: (vendor: string, use: Use) => void;
};

/**
 * Adds installed software to the register. Returns each asset's installs —
 * which machine, whose, which version, in which client — for the asset page.
 */
export function addInstalled<A>(rows: InstalledInput[], reg: InstalledRegister<A>): Map<string, AssetInstall[]> {
	const installs = new Map<string, AssetInstall[]>();
	for (const row of rows) {
		// SHIELD: an installed app counts only once it is classified as AI.
		if (row.kind === "installed_app" && !row.aiClass) continue;
		const asset = installedAsset(row);
		if (!asset) continue;
		const vendor = normalizeVendor(row.vendor);
		const name = row.name || row.identifier;
		const acc = reg.touch(asset.key, asset.type, name, row.kind === "mcp_server" ? "" : vendor);
		// SHIELD: an app with AI built in is not an AI vendor's product to check
		// against the approved list, nor a reason to list its maker as an AI vendor.
		const builtIn = row.aiClass === "ai_built_in";
		const related = [vendor && !builtIn ? vendorKey(vendor) : "", row.kind === "ide_extension" && row.client ? toolKey(row.client) : ""].filter(Boolean);
		reg.use(acc, {
			user: row.user,
			host: row.host,
			first: row.first,
			last: row.last,
			// Seen as: the bundle id, executable or runtime for software; the
			// editor or client for an extension or MCP server. The detail is
			// the version, or an MCP server's command or host.
			evidence: {
				source: "installed",
				name: row.kind === "app" || row.kind === "runtime" || row.kind === "installed_app" ? row.identifier : row.client || row.identifier,
				count: 1,
				unit: "installs",
				...((row.kind === "mcp_server" ? row.target : row.version) ? { detail: row.kind === "mcp_server" ? row.target : row.version } : {}),
			},
			// An MCP server has no vendor to check; the rest are checked as
			// their own vendor's product, as time in an AI app is.
			...(row.kind !== "mcp_server" && vendor && !builtIn ? { check: { vendor, model: "" } } : {}),
			related,
		});
		reg.attr(acc, "installed", row.kind);
		// SHIELD: AI tool or AI built in, and the signatures found inside it.
		if (row.aiClass) reg.attr(acc, "ai_class", row.aiClass);
		if (row.aiClass && row.aiClassSource) reg.attr(acc, "ai_class_source", row.aiClassSource);
		if (row.evidence?.length) reg.attr(acc, "ai_evidence", ...row.evidence);
		reg.attr(acc, "clients", row.client);
		reg.attr(acc, "identifiers", row.identifier);
		if (row.kind === "mcp_server") {
			reg.attr(acc, "transports", row.transport);
			reg.attr(acc, "endpoint", row.target);
		}
		if (row.kind === "runtime") {
			reg.attr(acc, "models", ...row.models);
			for (const model of row.models) {
				const mKey = modelKey(model);
				const mAcc = reg.touch(mKey, "model", model, vendor);
				reg.use(mAcc, {
					user: row.user,
					host: row.host,
					first: row.first,
					last: row.last,
					evidence: { source: "installed", name: row.identifier, count: 1, unit: "installs" },
					check: { vendor, model },
					related: [asset.key],
				});
				reg.attr(mAcc, "providers", vendor);
				reg.use(acc, { related: [mKey] });
			}
		}
		if (vendor && row.kind !== "mcp_server" && !builtIn) reg.vendorUse(vendor, { user: row.user, host: row.host, first: row.first, last: row.last, related: [asset.key] });
		const list = installs.get(asset.key) ?? [];
		list.push({
			kind: row.kind as AssetInstall["kind"],
			host: row.host,
			user: row.user,
			identifier: row.identifier,
			version: row.version,
			client: row.client,
			...((row.kind === "app" || row.kind === "installed_app") && row.path ? { path: row.path } : {}),
			...(row.evidence?.length ? { evidence: row.evidence } : {}),
			...(row.kind === "mcp_server" || row.kind === "runtime" ? { target: row.target, transport: row.transport || undefined } : {}),
			...(row.kind === "runtime" && row.models.length ? { models: row.models } : {}),
			// SHIELD: agent sandboxes running under it (NVIDIA OpenShell).
			...(row.kind === "runtime" && row.sandboxes !== undefined ? { sandboxes: row.sandboxes } : {}),
			lastSeen: row.last,
		});
		installs.set(asset.key, list);
	}
	for (const list of Array.from(installs.values())) {
		list.sort((a, b) => a.host.localeCompare(b.host) || a.user.localeCompare(b.user) || (a.client || "").localeCompare(b.client || ""));
	}
	return installs;
}

/**
 * SHIELD: an asset's AI class: "ai_built_in" when collectors found it
 * installed as an application with AI built in and nothing says it is an AI
 * tool; "ai_tool" for everything else the AI inventory lists.
 */
export function aiClassOf(attributes: Record<string, string[]> | undefined): "ai_tool" | "ai_built_in" {
	const classes = attributes?.ai_class ?? [];
	return classes.includes("ai_built_in") && !classes.includes("ai_tool") ? "ai_built_in" : "ai_tool";
}

/**
 * SHIELD: where an asset's AI class came from: "admin" when a reviewer in this
 * environment set it (overriding the catalogue), else the strongest other
 * source; undefined for an asset no installed app classified.
 */
export function aiClassSourceOf(attributes: Record<string, string[]> | undefined): AppClassSource | undefined {
	const sources = attributes?.ai_class_source ?? [];
	return (["admin", "catalog", "evidence", "classifier"] as const).find((s) => sources.includes(s));
}

export const AI_CLASS_FILTERS =["ai_tool", "ai_built_in"] as const;

/** SHIELD: what the presence filter and column read: installed, seen in use, or both. */
export type Presence = "installed" | "in_use" | "installed_only";
export const PRESENCES: Presence[] = ["installed", "in_use", "installed_only"];

export function presenceOf(sources: string[]): { installed: boolean; inUse: boolean } {
	return { installed: sources.includes("installed"), inUse: sources.some((s) => s !== "installed") };
}

export function matchesPresence(asset: Pick<InventoryAsset, "evidence">, presence: Presence | undefined): boolean {
	if (!presence) return true;
	const { installed, inUse } = presenceOf(asset.evidence.map((e) => e.source));
	if (presence === "installed") return installed;
	if (presence === "in_use") return inUse;
	return installed && !inUse;
}
