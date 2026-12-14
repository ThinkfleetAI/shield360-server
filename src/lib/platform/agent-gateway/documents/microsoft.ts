import { GatewayHttpError, NetworkPolicy, gatewayFetch, gatewayJson } from "../http";
import { DocContent, DocItem, DocProvider, DocumentSourceError } from "./types";

// Microsoft 365 — SharePoint document libraries and OneDrive — through Graph,
// with an app registration's client credentials. SharePoint needs the
// Sites.Read.All application permission (site search); OneDrive alone needs
// only Files.Read.All. Both admin-consented.
//
// Item ids are only unique within a drive, so every id here is
// "<driveId>:<itemId>", and "<driveId>:root" stands for a whole library.

const MAX_DEPTH = 25;
const SELECT = "id,name,file,folder,parentReference,lastModifiedDateTime,size,webUrl";

export type GraphCredentials = { tenantId: string; clientId: string; clientSecret: string };
export type GraphSettings = {
	graphBase?: string;
	authorityBase?: string;
	/** OneDrive users (UPNs) whose drives appear at the top level, besides SharePoint sites. */
	oneDriveUsers?: string;
	/** Whether SharePoint sites' libraries appear at the top level (OneDrive-only connections say no). */
	includeSites?: boolean;
} & NetworkPolicy;

const tokens = new Map<string, { token: string; expires: number }>();

function splitId(id: string): { drive: string; item: string } {
	const at = id.indexOf(":");
	if (at <= 0) throw new DocumentSourceError("That is not a Microsoft 365 file id.");
	return { drive: id.slice(0, at), item: id.slice(at + 1) || "root" };
}

const seg = (value: string) => encodeURIComponent(value);

export class MicrosoftGraphProvider implements DocProvider {
	private readonly graph: string;
	private readonly authority: string;

	constructor(
		private readonly cacheKey: string,
		private readonly credentials: GraphCredentials,
		private readonly settings: GraphSettings
	) {
		if (!credentials.tenantId || !credentials.clientId || !credentials.clientSecret) {
			throw new DocumentSourceError("Set the tenant id, client id and client secret.");
		}
		this.graph = (settings.graphBase || "https://graph.microsoft.com/v1.0").replace(/\/+$/, "");
		this.authority = (settings.authorityBase || "https://login.microsoftonline.com").replace(/\/+$/, "");
	}

	private async token(): Promise<string> {
		const cached = tokens.get(this.cacheKey);
		if (cached && cached.expires > Date.now()) return cached.token;
		const body = new URLSearchParams({
			grant_type: "client_credentials",
			client_id: this.credentials.clientId,
			client_secret: this.credentials.clientSecret,
			scope: "https://graph.microsoft.com/.default",
		});
		const res = await gatewayJson<{ access_token?: string; expires_in?: number }>(
			`${this.authority}/${seg(this.credentials.tenantId)}/oauth2/v2.0/token`,
			{ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: body.toString() },
			this.settings
		).catch((error) => {
			throw new DocumentSourceError(`Microsoft sign-in failed: ${(error as Error).message}`);
		});
		if (!res.access_token) throw new DocumentSourceError("Microsoft returned no access token.");
		tokens.set(this.cacheKey, {
			token: res.access_token,
			expires: Date.now() + Math.max(60, (res.expires_in || 3600) - 120) * 1000,
		});
		return res.access_token;
	}

	private async api<T>(path: string): Promise<T> {
		return gatewayJson<T>(`${this.graph}${path}`, { headers: { Authorization: `Bearer ${await this.token()}` } }, this.settings);
	}

	private item(drive: string, raw: Record<string, unknown>): DocItem {
		const file = raw.file as { mimeType?: string } | undefined;
		return {
			id: `${drive}:${raw.id}`,
			name: String(raw.name || ""),
			isFolder: !!raw.folder,
			mimeType: file?.mimeType,
			modified: raw.lastModifiedDateTime ? String(raw.lastModifiedDateTime) : undefined,
			size: raw.size !== undefined ? Number(raw.size) : undefined,
			webUrl: raw.webUrl ? String(raw.webUrl) : undefined,
		};
	}

	/** Libraries: every SharePoint site's drives, and any configured OneDrives. */
	private async drives(): Promise<DocItem[]> {
		const out: DocItem[] = [];
		const sites =
			this.settings.includeSites === false
				? { value: [] }
				: await this.api<{ value?: { id: string; displayName?: string; name?: string }[] }>(`/sites?search=*&$top=50`);
		for (const site of sites.value || []) {
			const drives = await this.api<{ value?: { id: string; name?: string }[] }>(`/sites/${seg(site.id)}/drives`).catch(() => ({ value: [] }));
			for (const drive of drives.value || []) {
				out.push({ id: `${drive.id}:root`, name: `${site.displayName || site.name} / ${drive.name}`, isFolder: true });
			}
		}
		for (const upn of (this.settings.oneDriveUsers || "").split(",").map((u) => u.trim()).filter(Boolean)) {
			const drive = await this.api<{ id?: string }>(`/users/${seg(upn)}/drive`).catch(() => ({ id: undefined }));
			if (drive.id) out.push({ id: `${drive.id}:root`, name: `OneDrive / ${upn}`, isFolder: true });
		}
		return out;
	}

	async list(folderId?: string): Promise<DocItem[]> {
		if (!folderId) return this.drives();
		const { drive, item } = splitId(folderId);
		const path = item === "root" ? `/drives/${seg(drive)}/root/children` : `/drives/${seg(drive)}/items/${seg(item)}/children`;
		const res = await this.api<{ value?: Record<string, unknown>[] }>(`${path}?$select=${SELECT}&$top=200`);
		return (res.value || []).map((raw) => this.item(drive, raw));
	}

	async search(query: string, folders: string[]): Promise<DocItem[]> {
		const q = query.slice(0, 200).replace(/'/g, "''");
		const roots = folders.length ? folders : (await this.drives()).slice(0, 10).map((d) => d.id);
		const out: DocItem[] = [];
		for (const root of roots) {
			const { drive, item } = splitId(root);
			const base = item === "root" ? `/drives/${seg(drive)}/root` : `/drives/${seg(drive)}/items/${seg(item)}`;
			// Graph searches the folder's whole subtree.
			const res = await this.api<{ value?: Record<string, unknown>[] }>(
				`${base}/search(q='${encodeURIComponent(q)}')?$select=${SELECT}&$top=50`
			).catch(() => ({ value: [] }));
			for (const raw of res.value || []) if (!raw.folder) out.push(this.item(drive, raw));
		}
		return out.slice(0, 100);
	}

	async get(id: string): Promise<DocItem> {
		const { drive, item } = splitId(id);
		const path = item === "root" ? `/drives/${seg(drive)}/root` : `/drives/${seg(drive)}/items/${seg(item)}`;
		return this.item(drive, await this.api<Record<string, unknown>>(`${path}?$select=${SELECT}`));
	}

	async ancestors(id: string): Promise<string[]> {
		const { drive } = splitId(id);
		const chain: string[] = [];
		let current = id;
		for (let depth = 0; depth < MAX_DEPTH; depth++) {
			const { item } = splitId(current);
			if (item === "root") break;
			const raw = await this.api<{ parentReference?: { id?: string; path?: string } }>(
				`/drives/${seg(drive)}/items/${seg(item)}?$select=id,parentReference`
			);
			const parent = raw.parentReference?.id;
			if (!parent) break;
			const parentId = `${drive}:${parent}`;
			if (chain.includes(parentId)) break;
			chain.push(parentId);
			current = parentId;
		}
		return chain;
	}

	covers(scope: string, id: string, ancestors: string[]): boolean {
		const { drive, item } = splitId(scope);
		// A whole library covers everything in its drive.
		if (item === "root") return splitId(id).drive === drive;
		return scope === id || ancestors.includes(scope);
	}

	async download(id: string): Promise<DocContent> {
		const meta = await this.get(id);
		if (meta.isFolder) throw new DocumentSourceError("That is a folder; list it instead.");
		const { drive, item } = splitId(id);
		const res = await gatewayFetch(
			`${this.graph}/drives/${seg(drive)}/items/${seg(item)}/content`,
			{ headers: { Authorization: `Bearer ${await this.token()}` } },
			this.settings
		);
		if (res.status !== 200) throw new GatewayHttpError(`Microsoft Graph returned HTTP ${res.status}.`, res.status);
		return { id, name: meta.name, mimeType: meta.mimeType || "", data: res.body };
	}
}
