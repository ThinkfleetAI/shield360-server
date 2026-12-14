import { randomBytes } from "crypto";
import { ConnectorInputError, pullCrud, type PullFamily, type PullRow } from "@/lib/platform/connectors/pull/crud";
import { parseObject, storedSecrets } from "@/lib/platform/connectors/pull/secrets";
import {
	AWS_REGIONS,
	CLOUD_METRICS_CATEGORY,
	CLOUD_METRICS_PREFIX,
	CLOUD_OF_TYPE,
	CONNECTOR_TYPES,
	ACCESS_KEY_ID,
	DEFAULT_SYNC_MINUTES,
	GCP_PROJECT,
	GUID,
	LIMITS,
	ROLE_ARN,
	SERVICES,
	SYNC_MINUTES,
	listOf,
	type Cloud,
} from "./catalog";
// SHIELD: Investigate an issue.
import { validateLogGroups } from "./log-groups";

// SHIELD: cloud metrics — connections, stored as scheduled connectors
// (ConnectorInstance, category cloud-metrics) of the current project, with the
// pull framework's encryption: secrets are encrypted onto secretRef and never
// returned. The external ID of an AWS connection is Shield360's choice, made
// once when the connection is created; a request can never set it.
//
// A new connection starts paused (status "disabled") so its estimate is seen
// before anything is pulled; Enable turns it on.

type CloudType = (typeof CONNECTOR_TYPES)[number];
const isCloudType = (type: unknown): type is CloudType => (CONNECTOR_TYPES as readonly string[]).includes(String(type));

const SYNC = ["syncMinutes", "services"];

export function validateSettings(type: CloudType, s: Record<string, unknown>): string | null {
	const cloud = CLOUD_OF_TYPE[type];
	const services = listOf(s.services);
	const known = SERVICES[cloud].map((x) => x.id);
	if (services.some((id) => !known.includes(id))) return "Choose services from the list.";
	if (s.syncMinutes !== undefined && !SYNC_MINUTES.map(String).includes(String(s.syncMinutes))) return "Pull every 5, 15 or 60 minutes.";
	if (cloud === "aws") {
		const regions = listOf(s.regions);
		if (regions.length > LIMITS.regions) return `Choose at most ${LIMITS.regions} regions.`;
		if (regions.some((r) => !(AWS_REGIONS as readonly string[]).includes(r))) return "Choose regions from the list.";
		if (s.roleArn && !ROLE_ARN.test(String(s.roleArn))) return "The role ARN looks like arn:aws:iam::123456789012:role/Shield360CloudMetrics.";
		if (s.accessKeyId && !ACCESS_KEY_ID.test(String(s.accessKeyId))) return "That is not an AWS access key id.";
		// SHIELD: Investigate an issue — CloudWatch log groups an investigation may read.
		const groupsError = validateLogGroups(s.logGroups);
		if (groupsError) return groupsError;
	}
	if (cloud === "azure") {
		const subs = listOf(s.subscriptions);
		if (subs.length > LIMITS.subscriptions) return `Name at most ${LIMITS.subscriptions} subscriptions.`;
		if (subs.some((x) => !GUID.test(x))) return "Subscription ids are GUIDs.";
		if (s.tenantId && !/^([0-9a-fA-F-]{36}|[a-z0-9][a-z0-9-]{0,62}\.onmicrosoft\.com)$/.test(String(s.tenantId))) return "The tenant id is a GUID or a name.onmicrosoft.com domain.";
		if (s.clientId && !GUID.test(String(s.clientId))) return "The client id is a GUID.";
	}
	if (cloud === "gcp") {
		const projects = listOf(s.projects);
		if (projects.length > LIMITS.projects) return `Name at most ${LIMITS.projects} projects.`;
		if (projects.some((p) => !GCP_PROJECT.test(p))) return "Project ids are 6 to 30 lowercase letters, digits and hyphens.";
	}
	return null;
}

export function validateSecret(type: CloudType, field: string, value: string): string | null {
	if (field === "serviceAccountKey") {
		try {
			const parsed = JSON.parse(value);
			if (!parsed?.client_email || !String(parsed?.private_key || "").includes("PRIVATE KEY")) return "Paste the service account's JSON key file.";
		} catch {
			return "Paste the service account's JSON key file.";
		}
	}
	if (field === "secretAccessKey" && !/^[A-Za-z0-9+\/]{40}$/.test(value)) return "That is not an AWS secret access key.";
	if (field === "clientSecret" && value.length > 512) return "That client secret is too long.";
	void type;
	return null;
}

export const CLOUD_METRICS_FAMILY: PullFamily<CloudType> = {
	category: CLOUD_METRICS_CATEGORY,
	prefix: CLOUD_METRICS_PREFIX,
	isType: isCloudType,
	settingKeys: {
		// SHIELD: Investigate an issue — logGroups opts the connection in to live CloudWatch Logs reads.
		aws_cloudwatch: ["roleArn", "externalId", "accessKeyId", "regions", "logGroups", ...SYNC],
		azure_monitor: ["tenantId", "clientId", "subscriptions", ...SYNC],
		gcp_cloud_monitoring: ["projects", ...SYNC],
	},
	secretFields: { aws_cloudwatch: ["secretAccessKey"], azure_monitor: ["clientSecret"], gcp_cloud_monitoring: ["serviceAccountKey"] },
	// AWS: the role is the credential; a key is only for a server with no AWS identity.
	optionalSecretFields: { aws_cloudwatch: ["secretAccessKey"] },
	urlSettings: [],
	defaults: { syncMinutes: String(DEFAULT_SYNC_MINUTES) },
	validate: validateSettings,
	validateSecret,
};

const crud = pullCrud(CLOUD_METRICS_FAMILY);

export const newExternalId = (projectId: string) => `shield360-${projectId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "p"}-${randomBytes(12).toString("hex")}`;

/** Keys a request may set; the external ID and the Vault and network switches are not among them. */
const INPUT_KEYS = ["roleArn", "accessKeyId", "regions", "logGroups", "tenantId", "clientId", "subscriptions", "projects", "services", "syncMinutes"];
const SECRET_KEYS = ["secretAccessKey", "clientSecret", "serviceAccountKey"];

function pick(input: unknown, keys: string[]): Record<string, unknown> {
	const raw = parseObject(input);
	const out: Record<string, unknown> = {};
	for (const key of keys) {
		const v = raw[key];
		if (v === undefined || v === null) continue;
		if (Array.isArray(v)) out[key] = v.filter((x) => typeof x === "string").join(",");
		else if (typeof v === "string" || typeof v === "number") out[key] = String(v);
		else throw new ConnectorInputError(`${key} must be text.`);
	}
	return out;
}

export type ConnectionView = {
	id: string;
	cloud: Cloud;
	name: string;
	environment: string;
	enabled: boolean;
	status: string;
	settings: Record<string, string>;
	/** Which secrets are stored, never their values. */
	secrets: Record<string, boolean>;
	lastPull: Record<string, unknown> | null;
	createdAt: string | null;
};

// SHIELD: logGroups is shown too (names, not secrets), so editing a connection keeps them instead of clearing them.
const PUBLIC_KEYS = ["roleArn", "externalId", "accessKeyId", "regions", "logGroups", "tenantId", "clientId", "subscriptions", "projects", "services", "syncMinutes"];

/** What a page may see of a connection: settings without secrets, and whether each secret is stored. */
export function viewOf(row: Pick<PullRow, "id" | "type" | "name" | "environment" | "status" | "settings" | "secretRef" | "metadata"> & { createdAt?: Date | string }): ConnectionView {
	const settings = parseObject(row.settings);
	const stored = storedSecrets(row.secretRef);
	const cloud = CLOUD_OF_TYPE[row.type];
	const fields = CLOUD_METRICS_FAMILY.secretFields[row.type as CloudType] || [];
	const out: Record<string, string> = {};
	for (const key of PUBLIC_KEYS) if (settings[key] !== undefined && settings[key] !== "") out[key] = String(settings[key]);
	const meta = parseObject(row.metadata);
	return {
		id: row.id,
		cloud,
		name: row.name,
		environment: row.environment,
		enabled: row.status !== "disabled",
		status: row.status,
		settings: out,
		secrets: Object.fromEntries(fields.map((f) => [f, !!stored[f] || !!settings[`${f}VaultKey`]])),
		lastPull: (meta.lastSync as Record<string, unknown>) || null,
		createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
	};
}

export async function listConnections(projectId: string): Promise<ConnectionView[]> {
	const prisma = (await import("@/lib/prisma")).default;
	const rows = await prisma.connectorInstance.findMany({ where: { projectId, category: CLOUD_METRICS_CATEGORY }, orderBy: { createdAt: "asc" }, take: 50 });
	return rows.filter((r) => isCloudType(r.type)).map(viewOf);
}

export async function findConnection(id: string) {
	if (!/^cloud-metrics:[A-Za-z0-9-]{1,64}$/.test(id)) throw new ConnectorInputError("Connection not found.");
	return crud.find(id);
}

async function setStatus(id: string, status: "active" | "disabled") {
	const prisma = (await import("@/lib/prisma")).default;
	return prisma.connectorInstance.update({ where: { id }, data: { status } });
}

export async function createConnection(body: Record<string, unknown>): Promise<ConnectionView> {
	const cloud = body.cloud;
	if (cloud !== "aws" && cloud !== "azure" && cloud !== "gcp") throw new ConnectorInputError("Choose AWS, Azure or Google Cloud.");
	const type = { aws: "aws_cloudwatch", azure: "azure_monitor", gcp: "gcp_cloud_monitoring" }[cloud];
	const settings = pick(body.settings, INPUT_KEYS);
	if (cloud === "aws") {
		const { requireCurrentProject } = await import("@/lib/platform/connectors/pull/crud");
		const { projectId } = await requireCurrentProject();
		settings.externalId = newExternalId(projectId);
	}
	const created = await crud.create({ name: body.name, type, environment: body.environment, settings, credentials: pick(body.credentials, SECRET_KEYS) });
	const row = await setStatus(created.id, "disabled");
	return viewOf(row);
}

export async function updateConnection(id: string, body: Record<string, unknown>): Promise<ConnectionView> {
	const existing = await findConnection(id);
	const touchesConfig = body.settings !== undefined || body.credentials !== undefined || body.name !== undefined;
	let row = existing;
	if (touchesConfig) {
		await crud.update(id, { name: body.name, settings: pick(body.settings, INPUT_KEYS), credentials: pick(body.credentials, SECRET_KEYS) });
		row = await crud.find(id);
	}
	const enabled = body.enabled === undefined ? existing.status !== "disabled" : body.enabled === true;
	if (body.enabled !== undefined && typeof body.enabled !== "boolean") throw new ConnectorInputError("enabled is true or false.");
	if (enabled && CLOUD_OF_TYPE[row.type] === "aws" && !parseObject(row.settings).roleArn) throw new ConnectorInputError("Set the role ARN before enabling.");
	// The pull framework turns a connection on whenever it is saved; keep what the person chose.
	const updated = await setStatus(row.id, enabled ? "active" : "disabled");
	return viewOf(updated);
}

/** Disconnect: the connection and its stored credentials go. Metrics already written stay until retention removes them. */
export async function removeConnection(id: string) {
	await findConnection(id);
	return crud.remove(id);
}
