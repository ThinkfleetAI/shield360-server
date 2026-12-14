import prisma from "@/lib/prisma";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { gatewayFetch } from "./http";
import { AgentGatewayError } from "./identity";
import { RemoteServer, RemoteTool, listRemoteTools } from "./mcp-client";
import { ApiTool, baseUrlFor, parseSpec, toolsFromSpec } from "./openapi";
import { readVaultKey } from "./vault";
import { checkToolDescription, gatewayInjectionPolicy } from "@/lib/security/injection/gateway";
// SHIELD: verified MCP.
import { pinnedRefresh, verificationOf, type Verification } from "./verified";
// SHIELD: per-person OAuth — a service called as each person, with their own account.
import { assertUserOAuthSettings, connectionsOf, userAuthHeaders } from "./user-oauth";

// Tool resources: what agents can be granted.
//
//   mcp_server       a remote MCP server; its own tools
//   api              a REST API wrapped from its OpenAPI description
//
// Document sources (SharePoint, OneDrive, Google Drive) are connectors, not
// tool resources: see lib/platform/connectors/documents.
//
// Credentials are write-only: encrypted here, or the key of a vault entry
// (which may point at the customer's own secrets manager) read when needed.
// Neither is returned to the browser.

export const RESOURCE_KINDS = ["mcp_server", "api"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export type CatalogEntry = RemoteTool & {
	http?: ApiTool["http"];
	/** SHIELD: set when the description looks like tool poisoning (rule ids, never the text). */
	injection?: { score: number; rules: string[] };
};

export type PublicResource = {
	id: string;
	kind: string;
	name: string;
	slug: string;
	description: string;
	settings: Record<string, unknown>;
	/** How it authenticates, without the secret. */
	auth: string;
	tools: { name: string; description: string; flagged?: boolean }[];
	catalogRefreshedAt: Date | null;
	catalogError: string | null;
	enabled: boolean;
	/** SHIELD: per-person OAuth — whether the person asking has connected their own account. */
	connected?: boolean;
	/** SHIELD: verified MCP. */
	verification: Verification;
};

/** What may be stored per kind. Values never leave the server. */
type Credentials = {
	headerName?: string;
	headerValue?: string;
	vaultKey?: string;
	/** SHIELD: per-person OAuth — each person's own account; the client secret, when the provider issued one. */
	userOAuth?: boolean;
	oauthClientSecret?: string;
};

export type ResourceRow = {
	id: string;
	databaseConfigId: string;
	kind: string;
	name: string;
	slug: string;
	description: string;
	settings: unknown;
	credentials: string | null;
	toolCatalog: unknown;
	catalogRefreshedAt: Date | null;
	catalogError: string | null;
	enabled: boolean;
	// SHIELD: verified MCP.
	pinnedHash?: string | null;
	pinnedAt?: Date | null;
	pendingCatalog?: unknown;
	pendingHash?: string | null;
	pendingAt?: Date | null;
};

function parseCredentials(encrypted: string | null): Credentials {
	if (!encrypted) return {};
	try {
		return JSON.parse(decryptValue(encrypted, { logErrors: false })) as Credentials;
	} catch {
		return {};
	}
}

function describeAuth(kind: string, c: Credentials): string {
	if (c.userOAuth) return "user_oauth";
	if (c.vaultKey) return `vault:${c.vaultKey}`;
	if (c.headerName && c.headerValue) return `header:${c.headerName}`;
	return "none";
}

/** SHIELD: verified MCP — how a stored resource authenticates, without the secret. */
export function describeResourceAuth(encrypted: string | null): string {
	return describeAuth("", parseCredentials(encrypted));
}

export function catalogOf(row: { toolCatalog: unknown }): CatalogEntry[] {
	return Array.isArray(row.toolCatalog) ? (row.toolCatalog as CatalogEntry[]) : [];
}

export function toPublicResource(row: ResourceRow): PublicResource {
	return {
		id: row.id,
		kind: row.kind,
		name: row.name,
		slug: row.slug,
		description: row.description,
		settings: (row.settings as Record<string, unknown>) || {},
		auth: describeAuth(row.kind, parseCredentials(row.credentials)),
		tools: catalogOf(row).map((t) => ({ name: t.name, description: t.description, ...(t.injection ? { flagged: true } : {}) })),
		catalogRefreshedAt: row.catalogRefreshedAt,
		catalogError: row.catalogError,
		enabled: row.enabled,
		// SHIELD: verified MCP — the checks, the pin and any pending change.
		verification: verificationOf(row),
	};
}

const SLUG = /^[a-z][a-z0-9_-]{0,31}$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

function slugify(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.replace(/^[^a-z]+/, "")
		.slice(0, 32);
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : undefined);

function httpUrl(value: string | undefined, label: string) {
	if (!value) return;
	try {
		if (!/^https?:$/.test(new URL(value).protocol)) throw new Error();
	} catch {
		throw new AgentGatewayError(`${label} must be an http(s) URL.`);
	}
}

// SHIELD: per-person OAuth — where each person signs in; none of these is a secret.
const OAUTH_SETTING_KEYS = ["oauthAuthorizeUrl", "oauthTokenUrl", "oauthClientId", "oauthScopes"];

/** Settings each kind may carry; anything else is dropped. */
const SETTING_KEYS: Record<ResourceKind, string[]> = {
	mcp_server: ["url", "transport", "allowHttp", "allowPrivateNetwork", ...OAUTH_SETTING_KEYS],
	api: ["specUrl", "baseUrl", "readOnly", "allowHttp", "allowPrivateNetwork", ...OAUTH_SETTING_KEYS],
};

function readSettings(kind: ResourceKind, input: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const key of SETTING_KEYS[kind]) {
		const value = input[key];
		if (value === undefined || value === null) continue;
		if (typeof value === "boolean") out[key] = value;
		else if (typeof value === "string") out[key] = value.trim().slice(0, 2048);
	}
	if (kind === "mcp_server") {
		httpUrl(out.url as string | undefined, "The server URL");
		if (out.transport && out.transport !== "sse") out.transport = "streamable-http";
	}
	if (kind === "api") {
		httpUrl(out.specUrl as string | undefined, "The OpenAPI URL");
		httpUrl(out.baseUrl as string | undefined, "The base URL");
	}
	httpUrl(out.oauthAuthorizeUrl as string | undefined, "The sign-in URL");
	httpUrl(out.oauthTokenUrl as string | undefined, "The token URL");
	return out;
}

/**
 * Credentials from a form. Undefined means "keep what is saved" (a blank
 * secret field on edit); null means "clear".
 */
function readCredentials(kind: ResourceKind, input: Record<string, unknown>, partial: boolean): Credentials | null | undefined {
	if (input.auth === "none") return null;
	// SHIELD: per-person OAuth. A blank secret on edit keeps the saved one; a public client has none.
	if (input.auth === "user_oauth") {
		const oauthClientSecret = str(input.oauthClientSecret, 4096);
		return oauthClientSecret ? { userOAuth: true, oauthClientSecret } : { userOAuth: true };
	}
	if (input.auth === "header") {
		const headerName = str(input.headerName, 64) || "Authorization";
		if (!HEADER_NAME.test(headerName)) throw new AgentGatewayError("That is not a valid header name.");
		const headerValue = str(input.headerValue, 8192);
		if (headerValue) return { headerName, headerValue };
		if (!partial) throw new AgentGatewayError("Enter the header value.");
		return { headerName };
	}
	if (input.auth === "vault") {
		const vaultKey = str(input.vaultKey, 200);
		if (!vaultKey) throw new AgentGatewayError("Enter the vault key holding the credential.");
		return { headerName: str(input.headerName, 64) || "Authorization", vaultKey };
	}
	return partial ? undefined : null;
}

export async function listResources(tenantId: string, userId?: string): Promise<PublicResource[]> {
	const rows = await prisma.toolResource.findMany({ where: { databaseConfigId: tenantId }, orderBy: { name: "asc" } });
	const resources = rows.map(toPublicResource);
	// SHIELD: per-person OAuth — the asker's own connections, never anyone else's.
	if (!userId || !resources.some((r) => r.auth === "user_oauth")) return resources;
	const mine = await connectionsOf(tenantId, userId);
	return resources.map((r) => (r.auth === "user_oauth" ? { ...r, connected: mine.has(r.id) } : r));
}

export async function createResource(tenantId: string, userId: string, input: Record<string, unknown>) {
	const kind = RESOURCE_KINDS.find((k) => k === (input.kind ?? "mcp_server"));
	if (!kind) throw new AgentGatewayError("Unknown kind of resource.");
	const name = str(input.name, 100);
	if (!name) throw new AgentGatewayError("Give it a name.");
	const slug = str(input.slug, 32)?.toLowerCase() || slugify(name);
	if (!SLUG.test(slug)) throw new AgentGatewayError("The tool prefix must start with a letter and use a–z, 0–9, _ or -.");
	const settings = readSettings(kind, input);
	if (kind === "mcp_server" && !settings.url) throw new AgentGatewayError("Enter the MCP server's URL.");
	if (kind === "api" && !settings.specUrl && !str(input.specText, 1)) {
		throw new AgentGatewayError("Give the OpenAPI description, by URL or pasted.");
	}
	const credentials = readCredentials(kind, input, false);
	if (credentials?.userOAuth) assertUserOAuthSettings(settings);
	try {
		const row = await prisma.toolResource.create({
			data: {
				databaseConfigId: tenantId,
				kind,
				name,
				slug,
				description: str(input.description, 500) || "",
				settings: {
					...(kind === "mcp_server" ? { transport: "streamable-http" } : {}),
					allowHttp: false,
					allowPrivateNetwork: false,
					...settings,
				} as object,
				credentials: credentials ? encryptValue(JSON.stringify(credentials)) : null,
				createdByUserId: userId,
			},
		});
		return toPublicResource(await refreshCatalog(tenantId, row.id, str(input.specText, 5_000_000), userId));
	} catch (error) {
		if ((error as { code?: string }).code === "P2002") {
			throw new AgentGatewayError("Another resource already uses that tool prefix.", 409);
		}
		throw error;
	}
}

export async function updateResource(tenantId: string, id: string, input: Record<string, unknown>, userId?: string) {
	const existing = await prisma.toolResource.findFirst({ where: { id, databaseConfigId: tenantId } });
	if (!existing) throw new AgentGatewayError("Resource not found.", 404);
	const kind = existing.kind as ResourceKind;
	const name = str(input.name, 100);
	const slug = str(input.slug, 32)?.toLowerCase();
	if (slug !== undefined && slug && !SLUG.test(slug)) throw new AgentGatewayError("The tool prefix must start with a letter and use a–z, 0–9, _ or -.");
	const next = readCredentials(kind, input, true);
	let credentials: string | null | undefined;
	const saved = parseCredentials(existing.credentials);
	if (next === null) credentials = null;
	// SHIELD: per-person OAuth — switching to or from it starts from its own fields only.
	else if (next?.userOAuth) credentials = encryptValue(JSON.stringify({ userOAuth: true, oauthClientSecret: next.oauthClientSecret ?? saved.oauthClientSecret }));
	else if (next) credentials = encryptValue(JSON.stringify({ ...(saved.userOAuth ? {} : saved), ...next }));
	const nextSettings = { ...((existing.settings as object) || {}), ...readSettings(kind, input) } as Record<string, unknown>;
	if (next?.userOAuth || (next === undefined && saved.userOAuth)) assertUserOAuthSettings(nextSettings);
	await prisma.toolResource.update({
		where: { id: existing.id },
		data: {
			...(name ? { name } : {}),
			...(slug ? { slug } : {}),
			...(typeof input.description === "string" ? { description: input.description.trim().slice(0, 500) } : {}),
			settings: nextSettings as object,
			...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
			...(credentials !== undefined ? { credentials } : {}),
		},
	});
	return toPublicResource(await refreshCatalog(tenantId, existing.id, str(input.specText, 5_000_000), userId));
}

export async function deleteResource(tenantId: string, id: string): Promise<boolean> {
	const { count } = await prisma.toolResource.deleteMany({ where: { id, databaseConfigId: tenantId } });
	if (count) {
		// Grants to a resource that no longer exists would never resolve; drop them.
		await prisma.agentGrant.deleteMany({ where: { databaseConfigId: tenantId, resourceKind: "tool_resource", resourceId: id } });
		// SHIELD: per-person OAuth — people's tokens for a service that is gone.
		await prisma.gatewayUserConnection.deleteMany({ where: { databaseConfigId: tenantId, resourceId: id } });
	}
	return count > 0;
}

/** Credentials with any vault reference resolved. Server-side only. */
export async function credentialsFor(row: ResourceRow): Promise<Credentials> {
	const c = parseCredentials(row.credentials);
	if (!c.vaultKey) return c;
	const secret = await readVaultKey(row.databaseConfigId, c.vaultKey);
	return { ...c, headerValue: secret };
}

export function networkOf(row: { settings: unknown }) {
	const s = (row.settings as Record<string, unknown>) || {};
	return { allowHttp: s.allowHttp === true, allowPrivateNetwork: s.allowPrivateNetwork === true };
}

function authHeaders(c: Credentials): Record<string, string> {
	return c.headerName && c.headerValue ? { [c.headerName]: c.headerValue } : {};
}

/** SHIELD: per-person OAuth — the client secret for the token endpoint, or none for a public client. */
export async function clientSecretOf(row: { id: string; databaseConfigId: string }): Promise<string> {
	return clientSecretFor(row);
}

async function clientSecretFor(row: { id: string; databaseConfigId: string }): Promise<string> {
	const fresh = await prisma.toolResource.findFirst({ where: { id: row.id, databaseConfigId: row.databaseConfigId }, select: { credentials: true } });
	return parseCredentials(fresh?.credentials ?? null).oauthClientSecret || "";
}

/**
 * The headers a call carries: the configured credential, or — for a
 * per-person OAuth service — the token of the person the caller proved it
 * acts for (userId), refreshed if it lapsed.
 */
async function headersFor(row: ResourceRow, userId?: string | null): Promise<Record<string, string>> {
	const c = parseCredentials(row.credentials);
	if (c.userOAuth) return userAuthHeaders(row, userId, clientSecretFor);
	return authHeaders(await credentialsFor(row));
}

/** How to reach an MCP server, credentials resolved. */
export async function remoteServerFor(row: ResourceRow, userId?: string | null): Promise<RemoteServer> {
	const settings = (row.settings as Record<string, unknown>) || {};
	return {
		url: String(settings.url || ""),
		headers: await headersFor(row, userId),
		...networkOf(row),
		transport: typeof settings.transport === "string" ? settings.transport : undefined,
	};
}

/** How to call a wrapped API, credentials resolved. */
export async function apiTargetFor(row: ResourceRow, userId?: string | null): Promise<{ baseUrl: string; headers: Record<string, string> }> {
	const settings = (row.settings as Record<string, unknown>) || {};
	return { baseUrl: String(settings.resolvedBaseUrl || settings.baseUrl || ""), headers: await headersFor(row, userId) };
}

/**
 * Reads the resource's tools — from the MCP server or the OpenAPI
 * description — and stores them, or the reason it could not.
 */
export async function refreshCatalog(tenantId: string, id: string, specText?: string, userId?: string) {
	const row = await prisma.toolResource.findFirst({ where: { id, databaseConfigId: tenantId } });
	if (!row) throw new AgentGatewayError("Resource not found.", 404);
	const settings = { ...((row.settings as Record<string, unknown>) || {}) };
	try {
		let tools: CatalogEntry[];
		if (row.kind === "api") {
			let text = specText;
			if (!text) {
				const specUrl = String(settings.specUrl || "");
				if (!specUrl) throw new Error("No OpenAPI description to read; paste it again or give its URL.");
				const res = await gatewayFetch(specUrl, { headers: authHeaders(await credentialsFor(row)) }, networkOf(row));
				if (res.status !== 200) throw new Error(`The OpenAPI URL returned HTTP ${res.status}.`);
				text = res.body.toString("utf8");
			}
			const spec = parseSpec(text);
			settings.resolvedBaseUrl = baseUrlFor(spec, settings.baseUrl as string | undefined, settings.specUrl as string | undefined);
			tools = toolsFromSpec(spec, { readOnly: settings.readOnly === true });
		} else {
			// SHIELD: per-person OAuth — read with the refreshing person's own account.
			tools = await listRemoteTools(await remoteServerFor(row, userId));
		}
		// SHIELD: tool poisoning is checked as a catalog is read. A flagged
		// tool is kept here, marked, so an administrator can see it; agents
		// never get it in block mode (see agent-gateway/server.ts).
		tools = await flagPoisonedTools(tenantId, row.id, tools);
		// SHIELD: verified MCP — a pinned service keeps its pinned tools; different ones wait as pending.
		const pinned = await pinnedRefresh(tenantId, { id: row.id, name: row.name, pinnedHash: row.pinnedHash ?? null, pendingHash: row.pendingHash ?? null }, tools);
		if (pinned) {
			return prisma.toolResource.update({ where: { id: row.id }, data: { ...pinned, settings: settings as object, catalogRefreshedAt: new Date(), catalogError: null } });
		}
		return prisma.toolResource.update({
			where: { id: row.id },
			data: { toolCatalog: tools as object[], settings: settings as object, catalogRefreshedAt: new Date(), catalogError: null },
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return prisma.toolResource.update({
			where: { id: row.id },
			// Keep the last good catalog: a source that is briefly down should
			// not make its tools vanish from every agent that relies on them.
			data: { catalogError: message.slice(0, 500) },
		});
	}
}

/** Marks tools whose descriptions look like prompt injection, recording each. */
async function flagPoisonedTools(tenantId: string, resourceId: string, tools: CatalogEntry[]): Promise<CatalogEntry[]> {
	const policy = await gatewayInjectionPolicy(tenantId);
	if (policy.mode === "off") return tools;
	const out: CatalogEntry[] = [];
	for (const tool of tools) {
		const { injection: _previous, ...entry } = tool;
		void _previous;
		const check = await checkToolDescription(policy, { name: entry.name, description: entry.description, inputSchema: entry.inputSchema }, { tenantId, resourceId });
		out.push(check.action === "pass" ? entry : { ...entry, injection: { score: check.result.score, rules: check.result.matches.map((m) => m.rule) } });
	}
	return out;
}
