export type DocumentSourceRow = {
	id: string;
	type: string;
	typeLabel: string;
	name: string;
	status: string;
	redact: boolean;
	signedInAs: string | null;
	needsSignIn: boolean;
	updatedAt: string;
};

export type DocumentGrantRow = {
	id: string;
	agentId: string;
	agentName: string;
	agentRevoked: boolean;
	resourceId: string;
	scopes: string[];
	scopeLabels: Record<string, string>;
	expiresAt: string | null;
	createdAt: string;
};

export type DocumentsOverview = {
	sources: DocumentSourceRow[];
	grants: DocumentGrantRow[];
	agents: { id: string; name: string; revoked: boolean }[];
};

export const SOURCE_ICONS: Record<string, string> = {
	sharepoint: "/images/connectors/sharepoint.svg",
	onedrive: "/images/connectors/onedrive.svg",
	onenote: "/images/connectors/onenote.svg",
	google_drive: "/images/connectors/google_drive.svg",
};
