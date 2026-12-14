import { ServiceAccount, parseServiceAccount, serviceAccountToken } from "../google-auth";
import { GatewayHttpError, NetworkPolicy, gatewayFetch, gatewayJson } from "../http";
import { DocContent, DocItem, DocProvider, DocumentSourceError } from "./types";

// Google Drive, through a service account.
//
// The account reads what has been shared with it — or, with domain-wide
// delegation and `subject` set, what that user can read. Read-only scope: the
// gateway never asks Drive for more than it needs to show a file.

const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const FOLDER = "application/vnd.google-apps.folder";
const FIELDS = "id,name,mimeType,modifiedTime,size,webViewLink,parents";
const MAX_DEPTH = 25;
const MAX_DRIVE_PAGES = 20;

/** Google-native files, exported to text a model can read. */
const EXPORTS: Record<string, string> = {
	"application/vnd.google-apps.document": "text/plain",
	"application/vnd.google-apps.spreadsheet": "text/csv",
	"application/vnd.google-apps.presentation": "text/plain",
	"application/vnd.google-apps.drawing": "image/svg+xml",
};

export type GoogleSettings = { subject?: string; apiBase?: string } & NetworkPolicy;

const tokens = new Map<string, { token: string; expires: number }>();

function escapeQuery(value: string) {
	return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

export class GoogleDriveProvider implements DocProvider {
	private readonly account: ServiceAccount;
	private readonly base: string;

	constructor(
		private readonly cacheKey: string,
		serviceAccountJson: string,
		private readonly settings: GoogleSettings
	) {
		try {
			this.account = parseServiceAccount(serviceAccountJson);
		} catch (error) {
			throw new DocumentSourceError((error as Error).message);
		}
		this.base = (settings.apiBase || "https://www.googleapis.com").replace(/\/+$/, "");
	}

	/** An access token from the JWT bearer grant, cached until shortly before it expires. */
	private async token(): Promise<string> {
		const cached = tokens.get(this.cacheKey);
		if (cached && cached.expires > Date.now()) return cached.token;
		const { token, expiresIn } = await serviceAccountToken(this.account, SCOPE, this.settings.subject, this.settings).catch((error) => {
			throw new DocumentSourceError((error as Error).message);
		});
		tokens.set(this.cacheKey, { token, expires: Date.now() + Math.max(60, expiresIn - 120) * 1000 });
		return token;
	}

	private async api<T>(path: string): Promise<T> {
		return gatewayJson<T>(`${this.base}${path}`, { headers: { Authorization: `Bearer ${await this.token()}` } }, this.settings);
	}

	private item(file: Record<string, unknown>): DocItem {
		return {
			id: String(file.id),
			name: String(file.name || ""),
			isFolder: file.mimeType === FOLDER,
			mimeType: String(file.mimeType || ""),
			modified: file.modifiedTime ? String(file.modifiedTime) : undefined,
			size: file.size !== undefined ? Number(file.size) : undefined,
			webUrl: file.webViewLink ? String(file.webViewLink) : undefined,
		};
	}

	private async query(q: string): Promise<DocItem[]> {
		const params = new URLSearchParams({
			q: `(${q}) and trashed = false`,
			fields: `files(${FIELDS})`,
			pageSize: "100",
			supportsAllDrives: "true",
			includeItemsFromAllDrives: "true",
			// SHIELD: the "user" corpus holds only what is shared with the
			// account directly; files inside a shared drive it is a member of
			// are in "allDrives".
			corpora: "allDrives",
		});
		const res = await this.api<{ files?: Record<string, unknown>[] }>(`/drive/v3/files?${params}`);
		return (res.files || []).map((f) => this.item(f));
	}

	/** The shared drives the account (or the delegated user) is a member of, as folders. */
	private async sharedDrives(): Promise<DocItem[]> {
		const drives: DocItem[] = [];
		let pageToken = "";
		for (let page = 0; page < MAX_DRIVE_PAGES; page++) {
			const params = new URLSearchParams({ pageSize: "100", fields: "nextPageToken,drives(id,name)", ...(pageToken ? { pageToken } : {}) });
			const res = await this.api<{ drives?: { id?: string; name?: string }[]; nextPageToken?: string }>(`/drive/v3/drives?${params}`);
			for (const drive of res.drives || []) {
				if (drive.id) drives.push({ id: String(drive.id), name: String(drive.name || ""), isFolder: true, mimeType: FOLDER });
			}
			if (!res.nextPageToken) break;
			pageToken = res.nextPageToken;
		}
		return drives;
	}

	async list(folderId?: string): Promise<DocItem[]> {
		// A folder, or a shared drive (its id is its root folder's): its children.
		if (folderId) return this.query(`'${escapeQuery(folderId)}' in parents`);
		// The top level for a service account is what was shared with it, its
		// own drive, and the shared drives it is a member of.
		const [drives, files] = await Promise.all([this.sharedDrives(), this.query("sharedWithMe = true or 'root' in parents")]);
		const seen = new Set(drives.map((d) => d.id));
		return [...drives, ...files.filter((f) => !seen.has(f.id))];
	}

	async search(query: string, folders: string[]): Promise<DocItem[]> {
		const text = escapeQuery(query.slice(0, 200));
		const found = await this.query(`(name contains '${text}' or fullText contains '${text}') and mimeType != '${FOLDER}'`);
		if (!folders.length) return found;
		const inScope: DocItem[] = [];
		for (const item of found) {
			const ancestors = await this.ancestors(item.id);
			if (folders.some((scope) => this.covers(scope, item.id, ancestors))) inScope.push(item);
		}
		return inScope;
	}

	async get(id: string): Promise<DocItem> {
		const file = await this.api<Record<string, unknown>>(
			`/drive/v3/files/${encodeURIComponent(id)}?fields=${FIELDS}&supportsAllDrives=true`
		);
		return this.item(file);
	}

	async ancestors(id: string): Promise<string[]> {
		const chain: string[] = [];
		let current = id;
		for (let depth = 0; depth < MAX_DEPTH; depth++) {
			const file = await this.api<{ parents?: string[] }>(
				`/drive/v3/files/${encodeURIComponent(current)}?fields=parents&supportsAllDrives=true`
			);
			const parent = file.parents?.[0];
			if (!parent || chain.includes(parent)) break;
			chain.push(parent);
			current = parent;
		}
		return chain;
	}

	covers(scope: string, id: string, ancestors: string[]): boolean {
		return scope === id || ancestors.includes(scope);
	}

	async download(id: string): Promise<DocContent> {
		const item = await this.get(id);
		if (item.isFolder) throw new DocumentSourceError("That is a folder; list it instead.");
		const exportAs = EXPORTS[item.mimeType || ""];
		const url = exportAs
			? `${this.base}/drive/v3/files/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(exportAs)}`
			: `${this.base}/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;
		const res = await gatewayFetch(url, { headers: { Authorization: `Bearer ${await this.token()}` } }, this.settings);
		if (res.status !== 200) throw new GatewayHttpError(`Google Drive returned HTTP ${res.status}.`, res.status);
		return { id, name: item.name, mimeType: exportAs || item.mimeType || "", data: res.body };
	}
}
