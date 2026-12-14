import { extractText } from "./extract";
import { GoogleDriveProvider } from "./google";
import { MicrosoftGraphProvider } from "./microsoft";
import { OneNoteProvider } from "./onenote";
import { redactSensitive } from "./redact";
import { DocItem, DocProvider, DocSource, DocumentAccessDenied, DocumentSourceError } from "./types";

export * from "./types";

// Documents, as an agent reaches them through the gateway.
//
// Scopes are the folders a grant allows. A read or a folder listing is checked
// against them by walking the file's ancestry at the source — not by trusting
// an id the agent passed — so a file id from somewhere else is refused.
// Contents are cached for a minute, then fetched again: the source decides.

const CACHE_MS = 60_000;
const CACHE_MAX = 200;
type Cached = { name: string; text: string; redactions: number; expires: number };
const cache = new Map<string, Cached>();

function remember(key: string, value: Cached) {
	if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
	cache.set(key, value);
}

function networkOf(settings: Record<string, unknown>) {
	return { allowHttp: settings.allowHttp === true, allowPrivateNetwork: settings.allowPrivateNetwork === true };
}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export async function providerFor(source: DocSource): Promise<DocProvider> {
	const settings = source.settings;
	const credentials = await source.credentials();
	const key = `${source.tenantId}:${source.id}:${source.version ?? 0}`;
	if (source.kind === "google_drive") {
		if (!credentials.serviceAccountJson) throw new DocumentSourceError("This source has no service account key.");
		return new GoogleDriveProvider(key, credentials.serviceAccountJson, {
			subject: text(settings.subject),
			apiBase: text(settings.apiBase),
			...networkOf(settings),
		});
	}
	if (source.kind === "sharepoint" || source.kind === "onedrive") {
		const oneDriveUsers = text(settings.oneDriveUsers);
		if (source.kind === "onedrive" && !oneDriveUsers) {
			throw new DocumentSourceError("Name the OneDrive users (their sign-in addresses) this connection reads.");
		}
		return new MicrosoftGraphProvider(
			key,
			{ tenantId: credentials.tenantId || "", clientId: credentials.clientId || "", clientSecret: credentials.clientSecret || "" },
			{
				graphBase: text(settings.graphBase),
				authorityBase: text(settings.authorityBase),
				oneDriveUsers,
				// A OneDrive connection shows only the named users' drives.
				includeSites: source.kind === "sharepoint",
				...networkOf(settings),
			}
		);
	}
	if (source.kind === "onenote") {
		return new OneNoteProvider(
			key,
			{
				tenantId: credentials.tenantId || "",
				clientId: credentials.clientId || "",
				clientSecret: credentials.clientSecret || "",
				refreshToken: credentials.refreshToken || "",
			},
			{ graphBase: text(settings.graphBase), authorityBase: text(settings.authorityBase), ...networkOf(settings) },
			source.saveRefreshToken || (async () => undefined)
		);
	}
	throw new DocumentSourceError("That connector is not a document source.");
}

/**
 * The folders a grant allows. A OneDrive grant with none still only reaches
 * the drives the connection names — the app registration could read anyone's.
 */
async function effectiveScopes(source: DocSource, provider: DocProvider, scopes: string[]): Promise<string[]> {
	if (scopes.length || source.kind !== "onedrive") return scopes;
	const roots = (await provider.list()).map((d) => d.id);
	if (!roots.length) throw new DocumentAccessDenied("None of this connection's OneDrives could be reached.");
	return roots;
}

/** Whether `scopes` (empty: everything) allow the item. */
async function allowed(provider: DocProvider, scopes: string[], id: string): Promise<boolean> {
	if (!scopes.length) return true;
	const ancestors = await provider.ancestors(id);
	return scopes.some((scope) => provider.covers(scope, id, ancestors));
}

export async function listFolder(source: DocSource, grantScopes: string[], folderId?: string): Promise<DocItem[]> {
	const provider = await providerFor(source);
	const scopes = folderId ? await effectiveScopes(source, provider, grantScopes) : grantScopes;
	if (!folderId) {
		// The top level of a scoped grant is its folders, not the whole source.
		if (scopes.length) return Promise.all(scopes.map((id) => provider.get(id).catch(() => ({ id, name: id, isFolder: true }))));
		return provider.list();
	}
	if (!(await allowed(provider, scopes, folderId))) throw new DocumentAccessDenied("That folder is not available to you.");
	return provider.list(folderId);
}

export async function searchDocuments(source: DocSource, scopes: string[], query: string): Promise<DocItem[]> {
	const provider = await providerFor(source);
	return provider.search(query, await effectiveScopes(source, provider, scopes));
}

export type ReadResult = { id: string; name: string; text: string; redactions: number };

/**
 * A document's text, checked against `scopes` (null: no folder check, for a
 * file an administrator linked explicitly) and, if the source says so,
 * with sensitive values redacted.
 */
export async function readDocument(source: DocSource, grantScopes: string[] | null, fileId: string): Promise<ReadResult> {
	if (!fileId || fileId.length > 500) throw new DocumentSourceError("Give a file id.");
	const provider = await providerFor(source);
	const scopes = grantScopes && (await effectiveScopes(source, provider, grantScopes));
	if (scopes && !(await allowed(provider, scopes, fileId))) {
		throw new DocumentAccessDenied("That file is not in a folder available to you.");
	}
	// The version is part of the key: switching redaction on must not serve text cached without it.
	const key = `${source.tenantId}:${source.id}:${source.version ?? 0}:${fileId}`;
	const hit = cache.get(key);
	if (hit && hit.expires > Date.now()) return { id: fileId, name: hit.name, text: hit.text, redactions: hit.redactions };

	const content = await provider.download(fileId);
	let body = await extractText(content);
	let redactions = 0;
	if (source.settings.redact !== false) {
		const result = await redactSensitive(body, `${source.id}:${fileId}`);
		body = result.text;
		redactions = result.count;
	}
	remember(key, { name: content.name, text: body, redactions, expires: Date.now() + CACHE_MS });
	return { id: fileId, name: content.name, text: body, redactions };
}
