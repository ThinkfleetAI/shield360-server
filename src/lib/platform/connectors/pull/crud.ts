import { randomUUID } from "crypto";
import prisma from "@/lib/prisma";
import { createProjectEnvironment } from "@/lib/project-environment";
import { getCurrentOrganisation, getCurrentProjectForOrganisation } from "@/lib/organisation";
import { encryptValue } from "@/utils/crypto";
import { parseObject, storedSecrets } from "./secrets";

// Create, update and delete for connectors that Shield360 pulls from (or pushes
// to) on a schedule: identity & security, AI spend, network, exports. Each
// family describes its types; this does the rest the same way for all of them.
//
// Secrets are encrypted onto secretRef and never returned; each may instead be
// read from a Vault entry named in `<field>VaultKey`.

export class ConnectorInputError extends Error {}

export type PullFamily<T extends string> = {
	category: string;
	prefix: string;
	isType: (type: unknown) => type is T;
	/** Settings each type keeps; anything else is dropped. */
	settingKeys: Record<T, string[]>;
	/** Secrets each type needs. */
	secretFields: Record<T, string[]>;
	/** SHIELD: secrets among `secretFields` a type may go without (a second, optional key). */
	optionalSecretFields?: Partial<Record<T, string[]>>;
	/** Settings that must be http(s) URLs when set. */
	urlSettings: string[];
	/** Further checks on the settings; returns a problem to fix, or null. */
	validate?: (type: T, settings: Record<string, unknown>) => string | null;
	defaults?: Record<string, unknown>;
	/** SHIELD: checks a secret's shape before it is stored; returns a problem to fix, or null. Never echoes the value. */
	validateSecret?: (type: T, field: string, value: string) => string | null;
	/** Runs before a connector is deleted: remove what it wrote. */
	onDelete?: (row: PullRow) => Promise<void>;
};

export type PullRow = {
	id: string;
	type: string;
	name: string;
	projectId: string | null;
	environment: string;
	settings: string;
	secretRef: string | null;
	metadata: string;
	status: string;
};

const COMMON_KEYS = ["syncHours", "allowHttp", "allowPrivateNetwork"];

type Row = PullRow & { organisationId: string | null; createdAt: Date; updatedAt: Date };

function sanitize(row: Row, category: string) {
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
		category,
		scope: "project" as const,
		signals: "",
		isDefault: false,
	};
}

export async function requireCurrentProject() {
	const org = await getCurrentOrganisation();
	const project = org?.id ? await getCurrentProjectForOrganisation(org.id) : null;
	if (!org?.id || !project?.id) throw new ConnectorInputError("Choose a project first.");
	return { organisationId: org.id, projectId: project.id };
}

function normalizeEnvironment(value: unknown): string {
	const environment = String(value || "production").trim().toLowerCase();
	if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(environment)) {
		throw new ConnectorInputError("Environment must use letters, numbers, dots, hyphens, or underscores.");
	}
	return environment;
}

export function pullCrud<T extends string>(family: PullFamily<T>) {
	const connectorId = (id: string) => (id.startsWith(family.prefix) ? id : `${family.prefix}${id}`);
	const allowedKeys = (type: T) => [...family.settingKeys[type], ...family.secretFields[type].map((f) => `${f}VaultKey`), ...COMMON_KEYS];

	function readSettings(type: T, input: unknown, saved: Record<string, unknown> = {}) {
		const incoming = parseObject(input);
		const out: Record<string, unknown> = { syncHours: "6", ...(family.defaults || {}), ...saved };
		for (const key of allowedKeys(type)) {
			const value = incoming[key];
			if (value === undefined || value === null) continue;
			if (typeof value === "boolean") out[key] = value;
			else if (typeof value === "string" || typeof value === "number") out[key] = String(value).trim().slice(0, 4096);
		}
		for (const key of family.urlSettings) {
			if (!out[key]) continue;
			try {
				if (!/^https?:$/.test(new URL(String(out[key])).protocol)) throw new Error();
			} catch {
				throw new ConnectorInputError(`${key} must be an http(s) URL.`);
			}
		}
		if (!["1", "6", "24"].includes(String(out.syncHours))) out.syncHours = "6";
		for (const field of family.secretFields[type]) {
			const vaultKey = out[`${field}VaultKey`];
			if (vaultKey && !/^[A-Za-z0-9._\/-]{1,200}$/.test(String(vaultKey))) throw new ConnectorInputError("That is not a valid vault entry name.");
		}
		const problem = family.validate?.(type, out);
		if (problem) throw new ConnectorInputError(problem);
		return out;
	}

	function readSecrets(type: T, credentials: unknown, saved: string | null = null): string | undefined {
		const given = parseObject(credentials);
		const next: Record<string, string> = {};
		for (const field of family.secretFields[type]) {
			const value = given[field];
			if (typeof value === "string" && value.trim()) {
				const problem = family.validateSecret?.(type, field, value.trim());
				if (problem) throw new ConnectorInputError(problem);
				next[field] = value.trim();
			}
		}
		if (!Object.keys(next).length) return undefined;
		return encryptValue(JSON.stringify({ ...storedSecrets(saved), ...next }));
	}

	function assertSecretsPresent(type: T, settings: Record<string, unknown>, secretRef: string | null) {
		const stored = storedSecrets(secretRef);
		const optional = family.optionalSecretFields?.[type] ?? [];
		const missing = family.secretFields[type].filter((f) => !optional.includes(f) && !stored[f] && !settings[`${f}VaultKey`]);
		if (missing.length) throw new ConnectorInputError(`Set the ${missing.join(" and ")}, or name the Vault entry holding it.`);
	}

	async function find(id: string) {
		const { projectId } = await requireCurrentProject();
		const row = await prisma.connectorInstance.findFirst({ where: { id: connectorId(id), projectId, category: family.category } });
		const type = row?.type;
		if (!row || !family.isType(type)) throw new ConnectorInputError("Connector not found.");
		return { ...row, type };
	}

	return {
		isId: (id: unknown) => String(id || "").startsWith(family.prefix),

		async create(input: Record<string, unknown>) {
			const { organisationId, projectId } = await requireCurrentProject();
			const name = String(input.name || "").trim().slice(0, 100);
			if (!name) throw new ConnectorInputError("Give the connector a name.");
			if (!family.isType(input.type)) throw new ConnectorInputError(`Unknown connector: ${String(input.type)}`);
			const type = input.type;
			const environment = normalizeEnvironment(input.environment);
			await createProjectEnvironment(environment);
			const settings = readSettings(type, input.settings);
			const secretRef = readSecrets(type, input.credentials) ?? null;
			assertSecretsPresent(type, settings, secretRef);
			const clash = await prisma.connectorInstance.findFirst({ where: { projectId, name, environment }, select: { id: true } });
			if (clash) throw new ConnectorInputError(`A connector called ${name} already exists in ${environment}.`);
			const created = await prisma.connectorInstance.create({
				data: {
					id: connectorId(randomUUID()),
					category: family.category,
					type,
					name,
					environment,
					organisationId,
					projectId,
					settings: JSON.stringify(settings),
					secretRef,
					status: "active",
					metadata: JSON.stringify({ category: family.category }),
				},
			});
			return sanitize(created, family.category);
		},

		async update(id: string, input: Record<string, unknown>) {
			const existing = await find(id);
			const name = input.name === undefined ? existing.name : String(input.name || "").trim().slice(0, 100);
			if (!name) throw new ConnectorInputError("Give the connector a name.");
			const environment = input.environment === undefined ? existing.environment : normalizeEnvironment(input.environment);
			await createProjectEnvironment(environment);
			const settings = readSettings(existing.type, input.settings ?? {}, parseObject(existing.settings));
			const secretRef = readSecrets(existing.type, input.credentials, existing.secretRef) ?? existing.secretRef;
			assertSecretsPresent(existing.type, settings, secretRef);
			if (name !== existing.name || environment !== existing.environment) {
				const clash = await prisma.connectorInstance.findFirst({
					where: { projectId: existing.projectId, name, environment, NOT: { id: existing.id } },
					select: { id: true },
				});
				if (clash) throw new ConnectorInputError(`A connector called ${name} already exists in ${environment}.`);
			}
			const updated = await prisma.connectorInstance.update({
				where: { id: existing.id },
				data: { name, environment, settings: JSON.stringify(settings), secretRef, status: "active" },
			});
			return sanitize(updated, family.category);
		},

		async remove(id: string) {
			const existing = await find(id);
			await family.onDelete?.(existing);
			await prisma.connectorInstance.delete({ where: { id: existing.id } });
			return { ok: true };
		},

		/** The current project's connector, for a sync from the Connectors page. */
		find,
	};
}
