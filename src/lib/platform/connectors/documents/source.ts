import { createHash } from "crypto";
import prisma from "@/lib/prisma";
import type { DocCredentials, DocSource } from "@/lib/platform/agent-gateway/documents/types";
import { readVaultKey } from "@/lib/platform/agent-gateway/vault";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { DOCUMENT_SECRET_KEYS, documentTypeLabel, isDocumentConnectorType } from "./descriptors";

// Document connectors as a tenant sees them. Connectors belong to a project
// and environment; a tenant (database config) belongs to one of each, and
// sees only the connectors of that pair — never another project's.

export type TenantDocumentSource = {
	id: string;
	type: string;
	typeLabel: string;
	name: string;
	status: string;
	redact: boolean;
	/** OneNote: who signed in, or null when nobody has yet. */
	signedInAs: string | null;
	needsSignIn: boolean;
	updatedAt: Date;
};

type ConnectorRow = {
	id: string;
	type: string;
	name: string;
	status: string;
	settings: string;
	secretRef: string | null;
	metadata?: string;
	updatedAt: Date;
};

async function tenantPlacement(tenantId: string) {
	const db = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { projectId: true, environment: true } });
	return db?.projectId ? { projectId: db.projectId, environment: db.environment || "production" } : null;
}

async function tenantConnectors(tenantId: string, ids?: string[]): Promise<ConnectorRow[]> {
	const placement = await tenantPlacement(tenantId);
	if (!placement) return [];
	const rows = await prisma.connectorInstance.findMany({
		where: { ...placement, category: "documents", ...(ids ? { id: { in: ids } } : {}) },
		orderBy: { name: "asc" },
	});
	return rows.filter((row) => isDocumentConnectorType(row.type));
}

/** The connector's stored secrets: the client secret or key, and OneNote's refresh token. */
export function storedSecrets(secretRef: string | null): Record<string, string> {
	if (!secretRef) return {};
	try {
		return JSON.parse(decryptValue(secretRef, { logErrors: false })) as Record<string, string>;
	} catch {
		return {};
	}
}

/** Sets one stored secret, keeping the others. */
export async function storeSecret(id: string, field: string, value: string) {
	const row = await prisma.connectorInstance.findUnique({ where: { id }, select: { secretRef: true } });
	if (!row) return;
	const next = { ...storedSecrets(row.secretRef), [field]: value };
	await prisma.connectorInstance.update({ where: { id }, data: { secretRef: encryptValue(JSON.stringify(next)) } });
}

export function metadataOf(row: { metadata?: string }): Record<string, unknown> {
	return parseObject(row.metadata);
}

function settingsOf(row: { settings: string }): Record<string, unknown> {
	return parseObject(row.settings);
}

function parseObject(raw: string | undefined): Record<string, unknown> {
	try {
		const parsed = JSON.parse(raw || "{}");
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

/**
 * Changes when what a connection signs in with changes (settings, the secret,
 * a new OneNote sign-in) but not when Microsoft merely rotates the refresh token.
 */
function credentialVersion(row: ConnectorRow): number {
	const stored = storedSecrets(row.secretRef);
	const key = DOCUMENT_SECRET_KEYS[row.type as keyof typeof DOCUMENT_SECRET_KEYS];
	const material = [row.settings, stored[key] || "", String(metadataOf(row).signedInAt || "")];
	return createHash("sha256").update(material.join("\u0000")).digest().readUInt32BE(0);
}

export function toSource(tenantId: string, row: ConnectorRow): DocSource {
	const settings = settingsOf(row);
	const type = row.type as keyof typeof DOCUMENT_SECRET_KEYS;
	return {
		id: row.id,
		tenantId,
		kind: type,
		name: row.name,
		// The provider caches its access token under this; a saved change starts afresh.
		version: credentialVersion(row),
		settings,
		credentials: async (): Promise<DocCredentials> => {
			const stored = storedSecrets(row.secretRef);
			const secret =
				typeof settings.secretVaultKey === "string" && settings.secretVaultKey
					? await readVaultKey(tenantId, settings.secretVaultKey)
					: stored[DOCUMENT_SECRET_KEYS[type]];
			if (type === "google_drive") return { serviceAccountJson: secret };
			return {
				tenantId: String(settings.tenantId || ""),
				clientId: String(settings.clientId || ""),
				clientSecret: secret,
				...(type === "onenote" ? { refreshToken: stored.refreshToken } : {}),
			};
		},
		saveRefreshToken: (token: string) => storeSecret(row.id, "refreshToken", token),
	};
}

export async function listDocumentSources(tenantId: string): Promise<TenantDocumentSource[]> {
	return (await tenantConnectors(tenantId)).map((row) => ({
		id: row.id,
		type: row.type,
		typeLabel: documentTypeLabel(row.type),
		name: row.name,
		status: row.status,
		redact: settingsOf(row).redact !== false,
		signedInAs: typeof metadataOf(row).signedInAs === "string" ? String(metadataOf(row).signedInAs) : null,
		needsSignIn: row.type === "onenote" && !metadataOf(row).signedInAs,
		updatedAt: row.updatedAt,
	}));
}

/** Sources by id, only those this tenant may use; missing ids are simply absent. */
export async function documentSources(tenantId: string, ids: string[]): Promise<DocSource[]> {
	if (!ids.length) return [];
	return (await tenantConnectors(tenantId, ids)).filter((row) => row.status !== "disabled").map((row) => toSource(tenantId, row));
}

export async function documentSource(tenantId: string, id: string): Promise<DocSource | null> {
	return (await documentSources(tenantId, [id]))[0] || null;
}
