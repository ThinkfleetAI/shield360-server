import { GatewayHttpError, NetworkPolicy, gatewayFetch, gatewayJson } from "../http";
import { DocContent, DocItem, DocProvider, DocumentSourceError } from "./types";

// OneNote, through Microsoft Graph with delegated access.
//
// Microsoft retired app-only access to OneNote on 31 March 2025, so this
// connection acts as one user: an administrator (or a service account) signs
// in once, and the refresh token is kept encrypted. Agents see what that user
// can see, narrowed by grants to notebooks, section groups or sections.
//
// Ids carry their kind — "nb:", "grp:", "sec:", "page:" — since Graph's own
// ids do not say what they name.

export const ONENOTE_SCOPES = "offline_access User.Read Notes.Read.All";

const MAX_DEPTH = 12;
const PAGE_SELECT = "id,title,lastModifiedDateTime,links";

export type OneNoteCredentials = { tenantId: string; clientId: string; clientSecret: string; refreshToken: string };
export type OneNoteSettings = { graphBase?: string; authorityBase?: string } & NetworkPolicy;

const tokens = new Map<string, { token: string; expires: number }>();
/** Refreshes under way, so parallel requests share one rather than racing the rotation. */
const refreshing = new Map<string, Promise<string>>();

type Kind = "nb" | "grp" | "sec" | "page";
const PATHS: Record<Kind, string> = { nb: "notebooks", grp: "sectionGroups", sec: "sections", page: "pages" };

function splitId(id: string): { kind: Kind; raw: string } {
	const at = id.indexOf(":");
	const kind = id.slice(0, at) as Kind;
	if (at <= 0 || !(kind in PATHS) || !id.slice(at + 1)) throw new DocumentSourceError("That is not a OneNote id.");
	return { kind, raw: id.slice(at + 1) };
}

const seg = (value: string) => encodeURIComponent(value);
type Raw = Record<string, unknown> & { id?: string };

export class OneNoteProvider implements DocProvider {
	private readonly graph: string;
	private readonly authority: string;

	constructor(
		private readonly cacheKey: string,
		private readonly credentials: OneNoteCredentials,
		private readonly settings: OneNoteSettings,
		/** Microsoft rotates the refresh token on use; the new one must be kept. */
		private readonly saveRefreshToken: (token: string) => Promise<void>
	) {
		if (!credentials.tenantId || !credentials.clientId || !credentials.clientSecret) {
			throw new DocumentSourceError("Set the tenant id, client id and client secret.");
		}
		if (!credentials.refreshToken) {
			throw new DocumentSourceError("Nobody has signed in to this OneNote connection yet. Sign in on the Documents page.");
		}
		this.graph = (settings.graphBase || "https://graph.microsoft.com/v1.0").replace(/\/+$/, "");
		this.authority = (settings.authorityBase || "https://login.microsoftonline.com").replace(/\/+$/, "");
	}

	private async token(): Promise<string> {
		const cached = tokens.get(this.cacheKey);
		if (cached && cached.expires > Date.now()) return cached.token;
		const pending = refreshing.get(this.cacheKey);
		if (pending) return pending;
		const next = this.refresh().finally(() => refreshing.delete(this.cacheKey));
		refreshing.set(this.cacheKey, next);
		return next;
	}

	private async refresh(): Promise<string> {
		const body = new URLSearchParams({
			grant_type: "refresh_token",
			client_id: this.credentials.clientId,
			client_secret: this.credentials.clientSecret,
			refresh_token: this.credentials.refreshToken,
			scope: ONENOTE_SCOPES,
		});
		const res = await gatewayJson<{ access_token?: string; refresh_token?: string; expires_in?: number }>(
			`${this.authority}/${seg(this.credentials.tenantId)}/oauth2/v2.0/token`,
			{ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: body.toString() },
			this.settings
		).catch((error) => {
			throw new DocumentSourceError(`OneNote sign-in has lapsed; sign in again on the Documents page. (${(error as Error).message})`);
		});
		if (!res.access_token) throw new DocumentSourceError("Microsoft returned no access token.");
		if (res.refresh_token && res.refresh_token !== this.credentials.refreshToken) {
			this.credentials.refreshToken = res.refresh_token;
			await this.saveRefreshToken(res.refresh_token);
		}
		tokens.set(this.cacheKey, { token: res.access_token, expires: Date.now() + Math.max(60, (res.expires_in || 3600) - 120) * 1000 });
		return res.access_token;
	}

	private async api<T>(path: string): Promise<T> {
		return gatewayJson<T>(`${this.graph}/me/onenote${path}`, { headers: { Authorization: `Bearer ${await this.token()}` } }, this.settings);
	}

	private async values(path: string): Promise<Raw[]> {
		return (await this.api<{ value?: Raw[] }>(path)).value || [];
	}

	private item(kind: Kind, raw: Raw): DocItem {
		const links = raw.links as { oneNoteWebUrl?: { href?: string } } | undefined;
		return {
			id: `${kind}:${raw.id}`,
			name: String(raw.displayName || raw.title || "Untitled"),
			isFolder: kind !== "page",
			mimeType: kind === "page" ? "text/html" : undefined,
			modified: raw.lastModifiedDateTime ? String(raw.lastModifiedDateTime) : undefined,
			webUrl: links?.oneNoteWebUrl?.href,
		};
	}

	async list(folderId?: string): Promise<DocItem[]> {
		if (!folderId) return (await this.values("/notebooks?$top=100")).map((r) => this.item("nb", r));
		const { kind, raw } = splitId(folderId);
		if (kind === "page") throw new DocumentSourceError("That is a page; read it instead.");
		if (kind === "sec") {
			return (await this.values(`/sections/${seg(raw)}/pages?$select=${PAGE_SELECT}&$top=100`)).map((r) => this.item("page", r));
		}
		const base = `/${PATHS[kind]}/${seg(raw)}`;
		const [groups, sections] = await Promise.all([this.values(`${base}/sectionGroups`), this.values(`${base}/sections`)]);
		return [...groups.map((r) => this.item("grp", r)), ...sections.map((r) => this.item("sec", r))];
	}

	/** Pages whose title matches — OneNote offers no content search through Graph. */
	async search(query: string, folders: string[]): Promise<DocItem[]> {
		const needle = query.trim().toLowerCase().slice(0, 200);
		if (!needle) return [];
		let pages: DocItem[] = [];
		if (!folders.length) {
			pages = (await this.values(`/pages?$select=${PAGE_SELECT}&$top=100&$orderby=lastModifiedDateTime desc`)).map((r) => this.item("page", r));
		} else {
			for (const folder of folders) pages.push(...(await this.pagesUnder(folder, 0)));
		}
		return pages.filter((p) => p.name.toLowerCase().includes(needle)).slice(0, 100);
	}

	private async pagesUnder(id: string, depth: number): Promise<DocItem[]> {
		if (depth > MAX_DEPTH) return [];
		const { kind } = splitId(id);
		if (kind === "page") return [await this.get(id)];
		const children = await this.list(id);
		const out: DocItem[] = [];
		for (const child of children) {
			if (child.isFolder) out.push(...(await this.pagesUnder(child.id, depth + 1)));
			else out.push(child);
			if (out.length >= 500) break;
		}
		return out;
	}

	async get(id: string): Promise<DocItem> {
		const { kind, raw } = splitId(id);
		const select = kind === "page" ? `?$select=${PAGE_SELECT}` : "";
		return this.item(kind, await this.api<Raw>(`/${PATHS[kind]}/${seg(raw)}${select}`));
	}

	/** Containing section, section groups and notebook, nearest first. */
	async ancestors(id: string): Promise<string[]> {
		const chain: string[] = [];
		let { kind, raw } = splitId(id);
		for (let depth = 0; depth < MAX_DEPTH && kind !== "nb"; depth++) {
			const expand =
				kind === "page"
					? "parentSection($select=id),parentNotebook($select=id)"
					: "parentSectionGroup($select=id),parentNotebook($select=id)";
			const node = await this.api<Raw>(`/${PATHS[kind]}/${seg(raw)}?$select=id&$expand=${expand}`);
			const section = (node.parentSection as Raw | undefined)?.id;
			const group = (node.parentSectionGroup as Raw | undefined)?.id;
			const notebook = (node.parentNotebook as Raw | undefined)?.id;
			if (kind === "page" && section) [kind, raw] = ["sec", section];
			else if (group) [kind, raw] = ["grp", group];
			else if (notebook) [kind, raw] = ["nb", notebook];
			else break;
			const next = `${kind}:${raw}`;
			if (chain.includes(next)) break;
			chain.push(next);
		}
		return chain;
	}

	covers(scope: string, id: string, ancestors: string[]): boolean {
		return scope === id || ancestors.includes(scope);
	}

	async download(id: string): Promise<DocContent> {
		const { kind, raw } = splitId(id);
		if (kind !== "page") throw new DocumentSourceError("That is a notebook or section; list it instead.");
		const meta = await this.get(id);
		const res = await gatewayFetch(
			`${this.graph}/me/onenote/pages/${seg(raw)}/content`,
			{ headers: { Authorization: `Bearer ${await this.token()}` } },
			this.settings
		);
		if (res.status !== 200) throw new GatewayHttpError(`OneNote returned HTTP ${res.status}.`, res.status);
		return { id, name: meta.name, mimeType: "text/html", data: res.body };
	}
}
