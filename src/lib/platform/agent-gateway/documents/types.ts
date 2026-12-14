// Document sources: where the files agents may read live.
//
// One admin connection per source (a Google service account; a Microsoft app
// registration), with Shield360 deciding per agent which folders it may read.
// Files are fetched when asked for and kept only in a short cache — the source
// stays the system of record, so a deletion or a permission change there takes
// effect here straight away.

export type DocItem = {
	/** Provider id. Microsoft ids are "<driveId>:<itemId>", since items are per drive. */
	id: string;
	name: string;
	isFolder: boolean;
	mimeType?: string;
	modified?: string;
	size?: number;
	webUrl?: string;
};

export type DocContent = { id: string; name: string; mimeType: string; data: Buffer };

export interface DocProvider {
	/** A folder's contents; the connection's top level when no folder is given. */
	list(folderId?: string): Promise<DocItem[]>;
	/** Files matching `query`, within `folders` when given. */
	search(query: string, folders: string[]): Promise<DocItem[]>;
	get(id: string): Promise<DocItem>;
	/** The item's folder ids, nearest first, up to the top of its drive. */
	ancestors(id: string): Promise<string[]>;
	/** Whether a scope (a folder id) covers the item. */
	covers(scope: string, id: string, ancestors: string[]): boolean;
	download(id: string): Promise<DocContent>;
}

export class DocumentSourceError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "DocumentSourceError";
	}
}

/** A file or folder outside what the agent was granted. Recorded as a denial. */
export class DocumentAccessDenied extends DocumentSourceError {
	constructor(message: string) {
		super(message);
		this.name = "DocumentAccessDenied";
	}
}

/** Document connector types. SharePoint and OneDrive share Microsoft Graph. */
export const DOC_KINDS = ["sharepoint", "onedrive", "onenote", "google_drive"] as const;
export type DocKind = (typeof DOC_KINDS)[number];
export const isDocKind = (kind: string): kind is DocKind => (DOC_KINDS as readonly string[]).includes(kind);

export type DocCredentials = {
	serviceAccountJson?: string;
	tenantId?: string;
	clientId?: string;
	clientSecret?: string;
	/** OneNote: the delegated sign-in's refresh token. */
	refreshToken?: string;
};

/**
 * One connected document source, as the gateway and the admin pages use it:
 * a documents connector, read for one tenant. Credentials are resolved only
 * when a provider is built, and never leave the server.
 */
export type DocSource = {
	id: string;
	/** The tenant (database config) acting; vault references resolve in it. */
	tenantId: string;
	kind: DocKind;
	name: string;
	/** Changes when the connector is saved, so cached access tokens are not reused. */
	version?: number;
	settings: Record<string, unknown>;
	credentials: () => Promise<DocCredentials>;
	/** OneNote: keep the refresh token Microsoft rotated to. */
	saveRefreshToken?: (token: string) => Promise<void>;
};
