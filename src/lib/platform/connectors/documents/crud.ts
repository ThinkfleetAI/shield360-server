import { randomUUID } from "crypto";
import { headers } from "next/headers";
import prisma from "@/lib/prisma";
import { createProjectEnvironment } from "@/lib/project-environment";
import { getCurrentOrganisation, getCurrentProjectForOrganisation } from "@/lib/organisation";
import { SHIELD360_CONTEXT_HEADERS } from "@/constants/shield360-context";
import { encryptValue } from "@/utils/crypto";
import {
	DOCUMENTS_CONNECTOR_PREFIX,
	DOCUMENT_SECRET_KEYS,
	DOCUMENT_SETTING_KEYS,
	DocumentConnectorType,
	isDocumentConnectorType,
} from "./descriptors";
import { providerFor } from "@/lib/platform/agent-gateway/documents";
import { storedSecrets, toSource } from "./source";

// Project-scoped CRUD for document connectors (Configuration → Connectors).
// The secret — a client secret or a service account key — is encrypted onto
// secretRef and never returned; a vault entry can hold it instead.

export type DocumentConnectorPublic = {
	id: string;
	name: string;
	type: string;
	environment: string;
	organisationId: string | null;
	projectId: string | null;
	settings: string;
	status: string;
	metadata: string;
	createdAt: Date;
	updatedAt: Date;
	hasSecret: boolean;
	category: "documents";
	scope: "project";
	signals: string;
	isDefault: boolean;
};

type Row = {
	id: string;
	name: string;
	type: string;
	environment: string;
	organisationId: string | null;
	projectId: string | null;
	settings: string;
	secretRef?: string | null;
	status: string;
	metadata: string;
	createdAt: Date;
	updatedAt: Date;
};

function sanitize(row: Row): DocumentConnectorPublic {
	return {
		id: row.id,
		name: row.name,
		type: row.type,
		environment: row.environment,
		organisationId: row.organisationId,
		projectId: row.projectId,
		settings: row.settings,
		status: row.status,
		metadata: row.metadata,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		hasSecret: !!row.secretRef,
		category: "documents",
		scope: "project",
		signals: "",
		isDefault: false,
	};
}

export class DocumentConnectorError extends Error {}

async function requireCurrentProject() {
	const org = await getCurrentOrganisation();
	const project = org?.id ? await getCurrentProjectForOrganisation(org.id) : null;
	if (!org?.id || !project?.id) throw new DocumentConnectorError("Choose a project first.");
	return { organisationId: org.id, projectId: project.id };
}

function normalizeEnvironment(value: unknown): string {
	const environment = String(value || "production").trim().toLowerCase();
	if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(environment)) {
		throw new DocumentConnectorError("Environment must use letters, numbers, dots, hyphens, or underscores.");
	}
	return environment;
}

async function currentEnvironment(): Promise<string> {
	try {
		const fromHeader = (await headers()).get(SHIELD360_CONTEXT_HEADERS.environment);
		if (fromHeader?.trim()) return normalizeEnvironment(fromHeader);
	} catch {
		/* outside a request */
	}
	return "production";
}

const connectorId = (id: string) => (id.startsWith(DOCUMENTS_CONNECTOR_PREFIX) ? id : `${DOCUMENTS_CONNECTOR_PREFIX}${id}`);

function parseObject(raw: unknown): Record<string, unknown> {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
	if (typeof raw === "string") {
		try {
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
		} catch {
			/* invalid */
		}
	}
	return {};
}

function httpUrl(value: unknown, label: string) {
	if (value === undefined || value === "") return;
	try {
		if (!/^https?:$/.test(new URL(String(value)).protocol)) throw new Error();
	} catch {
		throw new DocumentConnectorError(`${label} must be an http(s) URL.`);
	}
}

/** The stored settings: only known keys, merged over what is saved. */
function readSettings(type: DocumentConnectorType, input: unknown, saved: Record<string, unknown> = {}) {
	const incoming = parseObject(input);
	const out: Record<string, unknown> = { redact: true, ...saved };
	for (const key of DOCUMENT_SETTING_KEYS[type]) {
		const value = incoming[key];
		if (value === undefined || value === null) continue;
		if (typeof value === "boolean") out[key] = value;
		else if (typeof value === "string") out[key] = value.trim().slice(0, 2048);
	}
	for (const key of ["graphBase", "authorityBase", "apiBase"]) httpUrl(out[key], key);
	if (type !== "google_drive" && (!out.tenantId || !out.clientId)) {
		throw new DocumentConnectorError("Set the directory (tenant) id and the application (client) id.");
	}
	if (type === "onedrive" && !out.oneDriveUsers) {
		throw new DocumentConnectorError("Name the OneDrive users (sign-in addresses) this connection may read.");
	}
	if (out.secretVaultKey && !/^[A-Za-z0-9._\/-]{1,200}$/.test(String(out.secretVaultKey))) {
		throw new DocumentConnectorError("That is not a valid vault entry name.");
	}
	return out;
}

/** The secret from a form, encrypted with any others kept (OneNote's sign-in); undefined keeps what is saved. */
function readSecret(type: DocumentConnectorType, credentials: unknown, saved: string | null = null): string | undefined {
	const key = DOCUMENT_SECRET_KEYS[type];
	const value = parseObject(credentials)[key];
	if (typeof value !== "string" || !value.trim()) return undefined;
	if (type === "google_drive") {
		try {
			const parsed = JSON.parse(value);
			if (!parsed.client_email || !parsed.private_key) throw new Error();
		} catch {
			throw new DocumentConnectorError("Paste the whole service account key file (JSON with client_email and private_key).");
		}
	}
	return encryptValue(JSON.stringify({ ...storedSecrets(saved), [key]: value.trim() }));
}

export async function createDocumentConnector(input: Record<string, unknown>) {
	const { organisationId, projectId } = await requireCurrentProject();
	const name = String(input.name || "").trim().slice(0, 100);
	if (!name) throw new DocumentConnectorError("Give the connector a name.");
	if (!isDocumentConnectorType(input.type)) throw new DocumentConnectorError(`Unknown document connector: ${String(input.type)}`);
	const type = input.type;
	const environment = normalizeEnvironment(input.environment);
	await createProjectEnvironment(environment);
	const settings = readSettings(type, input.settings);
	const secretRef = readSecret(type, input.credentials) ?? null;
	if (!secretRef && !settings.secretVaultKey) {
		throw new DocumentConnectorError(
			type === "google_drive" ? "Paste the service account key, or name the vault entry holding it." : "Set the client secret, or name the vault entry holding it."
		);
	}
	const clash = await prisma.connectorInstance.findFirst({ where: { projectId, name, environment }, select: { id: true } });
	if (clash) throw new DocumentConnectorError(`A connector called ${name} already exists in ${environment}.`);
	const created = await prisma.connectorInstance.create({
		data: {
			id: connectorId(randomUUID()),
			category: "documents",
			type,
			name,
			environment,
			organisationId,
			projectId,
			settings: JSON.stringify(settings),
			secretRef,
			status: "active",
			metadata: JSON.stringify({ category: "documents" }),
		},
	});
	return sanitize(created);
}

export async function updateDocumentConnector(id: string, input: Record<string, unknown>) {
	const { projectId } = await requireCurrentProject();
	const existing = await prisma.connectorInstance.findFirst({ where: { id: connectorId(id), projectId, category: "documents" } });
	if (!existing || !isDocumentConnectorType(existing.type)) throw new DocumentConnectorError("Connector not found.");
	const name = input.name === undefined ? existing.name : String(input.name || "").trim().slice(0, 100);
	if (!name) throw new DocumentConnectorError("Give the connector a name.");
	const environment = input.environment === undefined ? existing.environment : normalizeEnvironment(input.environment);
	await createProjectEnvironment(environment);
	const settings = readSettings(existing.type, input.settings ?? {}, parseObject(existing.settings));
	const secretRef = readSecret(existing.type, input.credentials, existing.secretRef) ?? existing.secretRef;
	if (!secretRef && !settings.secretVaultKey) throw new DocumentConnectorError("Set the secret, or name the vault entry holding it.");
	if (name !== existing.name || environment !== existing.environment) {
		const clash = await prisma.connectorInstance.findFirst({
			where: { projectId, name, environment, NOT: { id: existing.id } },
			select: { id: true },
		});
		if (clash) throw new DocumentConnectorError(`A connector called ${name} already exists in ${environment}.`);
	}
	const updated = await prisma.connectorInstance.update({
		where: { id: existing.id },
		data: { name, environment, settings: JSON.stringify(settings), secretRef, status: "active" },
	});
	return sanitize(updated);
}

export async function deleteDocumentConnector(id: string) {
	const { projectId } = await requireCurrentProject();
	const existing = await prisma.connectorInstance.findFirst({
		where: { id: connectorId(id), projectId, category: "documents" },
		select: { id: true },
	});
	if (!existing) throw new DocumentConnectorError("Connector not found.");
	await prisma.connectorInstance.delete({ where: { id: existing.id } });
	// A grant to a source that no longer exists would never resolve.
	await prisma.agentGrant.deleteMany({ where: { resourceKind: "documents", resourceId: existing.id } });
	return { ok: true };
}

export async function listDocumentConnectors(environment?: string) {
	const { projectId } = await requireCurrentProject();
	const env = environment ? normalizeEnvironment(environment) : await currentEnvironment();
	const rows = await prisma.connectorInstance.findMany({
		where: { projectId, category: "documents", environment: env },
		orderBy: { createdAt: "asc" },
	});
	return rows.map(sanitize);
}

/** Whether the connection works: signs in and lists its top level. */
export async function healthCheckDocumentConnector(id: string) {
	const { projectId } = await requireCurrentProject();
	const row = await prisma.connectorInstance.findFirst({ where: { id: connectorId(id), projectId, category: "documents" } });
	if (!row || !isDocumentConnectorType(row.type)) throw new DocumentConnectorError("Connector not found.");
	// Vault references resolve in a tenant of the connector's own project and environment.
	const tenant = await prisma.databaseConfig.findFirst({
		where: { projectId, environment: row.environment },
		select: { id: true },
	});
	const started = Date.now();
	try {
		const items = await (await providerFor(toSource(tenant?.id || "", row))).list();
		return { ok: true, message: `Connected: ${items.length} top-level ${items.length === 1 ? "folder" : "folders"} visible.`, latencyMs: Date.now() - started };
	} catch (error) {
		return { ok: false, message: (error as Error).message, latencyMs: Date.now() - started };
	}
}
