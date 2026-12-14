import { gatewayJson } from "@/lib/platform/agent-gateway/http";
import type { PullRow } from "@/lib/platform/connectors/pull/crud";
import { connectorContext, parseObject } from "@/lib/platform/connectors/pull/secrets";
import type { SyncOutcome } from "@/lib/platform/connectors/pull/schedule";
import { awsReader } from "./aws";
import { azureReader } from "./azure";
import { CLOUD_OF_TYPE, DEFAULT_SYNC_MINUTES, LIMITS, PERIOD_SECONDS, SYNC_MINUTES, estimate, listOf, selectedServices, type AwsService, type AzureService, type Cloud, type Estimate, type GcpService } from "./catalog";
import { gcpReader } from "./gcp";
import { pointCount, toOtlpRequest } from "./otlp";
import { Budget, CloudReadError, reasonOf, scrub, type CloudReader, type FetchJson, type Window } from "./reader";

// SHIELD: cloud metrics — one pull of one connection: the window since the
// last one (at most LIMITS.windowHours, ending LIMITS.lagMinutes ago on a
// 5-minute boundary), the cloud's reader, then the platform's OTLP write into
// each database of the connection's project and environment. Bounded by
// LIMITS (points, resources, time); the hosted service's telemetry allowance
// is checked first, and a connection over it is not pulled.

/** Every request goes to a fixed public endpoint: no plain HTTP, no private addresses. */
const STRICT = { allowHttp: false, allowPrivateNetwork: false };
export const defaultFetchJson: FetchJson = (url, init) => gatewayJson(url, init, STRICT, { timeoutMs: 30_000 });

export type PullDeps = {
	fetchJson?: FetchJson;
	now?: () => number;
	/** Test hooks. */
	awsCredentials?: Parameters<typeof awsReader>[1]["credentials"];
	gcpToken?: (account: { email: string; key: string }) => Promise<string>;
	ingest?: (tenant: string, body: Uint8Array) => Promise<{ ok: boolean; accepted?: number; message?: string }>;
	tenants?: (row: PullRow) => Promise<{ id: string; projectId: string | null }[]>;
	allowance?: (database: { id: string; projectId: string | null }) => Promise<unknown | null>;
	saveWatermark?: (row: PullRow, watermark: number) => Promise<void>;
};

/** The reader for a connection, from its settings and secrets. Throws CloudReadError for one that cannot work. */
export async function readerFor(row: PullRow, deps: PullDeps = {}, budget?: Budget): Promise<{ cloud: Cloud; reader: CloudReader; secrets: string[] }> {
	const cloud = CLOUD_OF_TYPE[row.type];
	if (!cloud) throw new CloudReadError("Not a cloud metrics connection.");
	const c = connectorContext(row, "");
	const s = c.settings;
	const fetchJson = deps.fetchJson || defaultFetchJson;
	const now = deps.now || Date.now;
	const b = budget || new Budget(now() + LIMITS.pullMs, LIMITS.pointsPerPull, now);
	if (cloud === "aws") {
		const secretAccessKey = c.hasSecret("secretAccessKey") ? await c.secret("secretAccessKey") : "";
		const reader = awsReader(
			{
				roleArn: String(s.roleArn || ""),
				externalId: String(s.externalId || ""),
				regions: listOf(s.regions).length ? listOf(s.regions) : ["us-east-1"],
				services: selectedServices("aws", s.services) as AwsService[],
				accessKeyId: String(s.accessKeyId || "") || undefined,
				secretAccessKey: secretAccessKey || undefined,
			},
			{ fetchJson, budget: b, credentials: deps.awsCredentials }
		);
		return { cloud, reader, secrets: [secretAccessKey] };
	}
	if (cloud === "azure") {
		const clientSecret = await c.secret("clientSecret");
		const reader = azureReader(
			{ tenantId: String(s.tenantId || ""), clientId: String(s.clientId || ""), clientSecret, subscriptions: listOf(s.subscriptions), services: selectedServices("azure", s.services) as AzureService[] },
			{ fetchJson, budget: b }
		);
		return { cloud, reader, secrets: [clientSecret] };
	}
	const key = await c.secret("serviceAccountKey");
	if (!key) throw new CloudReadError("Set the service account key.");
	const reader = gcpReader({ serviceAccountJson: key, projects: listOf(s.projects), services: selectedServices("gcp", s.services) as GcpService[] }, { fetchJson, budget: b, tokenFor: deps.gcpToken });
	return { cloud, reader, secrets: [key] };
}

const PERIOD_MS = PERIOD_SECONDS * 1000;

/** The window the next pull reads, or null when no whole period has closed since the last one. */
export function pullWindow(watermark: number | null, now: number): Window | null {
	const end = Math.floor((now - LIMITS.lagMinutes * 60_000) / PERIOD_MS) * PERIOD_MS;
	const earliest = end - LIMITS.windowHours * 3_600_000;
	const start = watermark && watermark > earliest ? Math.floor(watermark / PERIOD_MS) * PERIOD_MS : watermark ? earliest : end - 3_600_000;
	return start < end ? { start, end } : null;
}

export const watermarkOf = (row: Pick<PullRow, "metadata">): number | null => {
	const value = Number(parseObject(row.metadata).cloudWatermark);
	return Number.isFinite(value) && value > 0 ? value : null;
};

async function defaultTenants(row: PullRow) {
	if (!row.projectId) return [];
	const prisma = (await import("@/lib/prisma")).default;
	return prisma.databaseConfig.findMany({ where: { projectId: row.projectId, environment: row.environment }, select: { id: true, projectId: true } });
}

async function defaultIngest(tenant: string, body: Uint8Array) {
	const { ingestOtlp } = await import("@/lib/platform/otlp/write");
	const outcome = await ingestOtlp({ signal: "metrics", bytes: body, contentType: "application/json", databaseConfigId: tenant });
	return outcome.ok ? { ok: true, accepted: outcome.accepted } : { ok: false, message: outcome.message };
}

async function defaultAllowance(database: { id: string; projectId: string | null }) {
	const { checkTelemetryIngest } = await import("@/lib/billing/fair-use");
	return checkTelemetryIngest(database);
}

async function defaultSaveWatermark(row: PullRow, watermark: number) {
	const prisma = (await import("@/lib/prisma")).default;
	const latest = await prisma.connectorInstance.findUnique({ where: { id: row.id }, select: { metadata: true } });
	await prisma.connectorInstance.update({ where: { id: row.id }, data: { metadata: JSON.stringify({ ...parseObject(latest?.metadata), cloudWatermark: watermark }) } });
}

/** The scheduled pull (registered as the cloud-metrics syncer). */
export async function pullCloudMetrics(row: PullRow, deps: PullDeps = {}): Promise<SyncOutcome> {
	const now = (deps.now || Date.now)();
	const tenants = await (deps.tenants || defaultTenants)(row);
	if (!tenants.length) return { ok: false, message: `No database in ${row.environment} to write to.` };
	for (const database of tenants) {
		if (await (deps.allowance || defaultAllowance)(database)) return { ok: false, message: "Paused: this organization is over its monthly telemetry allowance.", overAllowance: true };
	}
	const window = pullWindow(watermarkOf(row), now);
	if (!window) return { ok: true, message: "Nothing new to read yet.", points: 0 };

	let secrets: string[] = [];
	try {
		const made = await readerFor(row, deps);
		secrets = made.secrets;
		const result = await made.reader.read(window);
		const points = pointCount(result.samples);
		const resources = Object.values(result.resources).reduce((a, b) => a + b, 0);
		let written = 0;
		const writeErrors: string[] = [];
		if (result.samples.length) {
			const body = new TextEncoder().encode(JSON.stringify(toOtlpRequest(result.samples)));
			for (const tenant of tenants) {
				const outcome = await (deps.ingest || defaultIngest)(tenant.id, body);
				if (outcome.ok) written++;
				else writeErrors.push(scrub(outcome.message || "write failed", secrets));
			}
		}
		const readFailedEverywhere = !result.samples.length && result.errors.length > 0;
		const ok = !readFailedEverywhere && writeErrors.length === 0;
		// The next pull starts where this one ended once anything was written (or there was nothing to write).
		if (ok || written > 0) await (deps.saveWatermark || defaultSaveWatermark)(row, window.end);
		const errors = [...result.errors, ...writeErrors].slice(0, 10);
		return {
			ok,
			message: ok
				? `${points} points from ${resources} resources${result.truncated ? " (stopped at a limit)" : ""}${errors.length ? `; ${errors.length} part(s) failed` : ""}.`
				: errors[0] || "Nothing could be read.",
			points,
			resources,
			byService: result.resources,
			windowStart: new Date(window.start).toISOString(),
			windowEnd: new Date(window.end).toISOString(),
			truncated: result.truncated,
			errors,
		};
	} catch (error) {
		return { ok: false, message: scrub(reasonOf(error), secrets) };
	}
}

/** Test connection: a cheap read, nothing written. */
export async function testConnection(row: PullRow, deps: PullDeps = {}): Promise<{ ok: boolean; message: string }> {
	let secrets: string[] = [];
	try {
		const made = await readerFor(row, deps);
		secrets = made.secrets;
		return { ok: true, message: await made.reader.test() };
	} catch (error) {
		return { ok: false, message: scrub(reasonOf(error), secrets) };
	}
}

/** The estimate before enabling: resources per selected service (no data points read) and what pulling them costs. */
export async function estimateConnection(row: PullRow, deps: PullDeps = {}): Promise<{ ok: boolean; estimate?: Estimate; errors: string[]; message?: string }> {
	let secrets: string[] = [];
	try {
		const made = await readerFor(row, deps);
		secrets = made.secrets;
		const { counts, errors } = await made.reader.discover();
		const minutes = Number(parseObject(row.settings).syncMinutes);
		return { ok: true, estimate: estimate(made.cloud, counts, SYNC_MINUTES.includes(minutes as never) ? minutes : DEFAULT_SYNC_MINUTES), errors };
	} catch (error) {
		return { ok: false, errors: [], message: scrub(reasonOf(error), secrets) };
	}
}
