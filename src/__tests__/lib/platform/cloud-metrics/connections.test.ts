/**
 * @jest-environment node
 *
 * SHIELD: cloud metrics connections — credentials are stored encrypted and
 * never returned; Shield360 chooses the AWS external ID and a request cannot;
 * a new connection starts paused and stays as the person chose when saved;
 * settings are validated; the pull window is bounded and the watermark only
 * moves on success; a connection over the telemetry allowance is not pulled;
 * the scheduler honours 5/15/60-minute intervals; routes need the right
 * permission and answer 400 to malformed JSON.
 */
import { readFileSync } from "fs";
import { join } from "path";

type Row = Record<string, any>;
const mockRows = new Map<string, Row>();
const mockDb = {
	connectorInstance: {
		findFirst: jest.fn(async ({ where }: any) => Array.from(mockRows.values()).find((r) => Object.entries(where).every(([k, v]) => (k === "NOT" ? true : r[k] === v))) || null),
		findUnique: jest.fn(async ({ where }: any) => mockRows.get(where.id) || null),
		findMany: jest.fn(async ({ where }: any) =>
			Array.from(mockRows.values()).filter((r) => (!where.projectId || r.projectId === where.projectId) && (!where.category || (typeof where.category === "string" ? r.category === where.category : where.category.in.includes(r.category))) && (!where.status || r.status !== where.status.not))
		),
		create: jest.fn(async ({ data }: any) => {
			const row = { ...data, createdAt: new Date(), updatedAt: new Date() };
			mockRows.set(row.id, row);
			return row;
		}),
		update: jest.fn(async ({ where, data }: any) => {
			const row = { ...mockRows.get(where.id), ...data, updatedAt: new Date() };
			mockRows.set(where.id, row);
			return row;
		}),
		delete: jest.fn(async ({ where }: any) => mockRows.delete(where.id)),
	},
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/organisation", () => ({
	getCurrentOrganisation: jest.fn(async () => ({ id: "org_a" })),
	getCurrentProjectForOrganisation: jest.fn(async () => ({ id: "proj_a" })),
}));
jest.mock("@/lib/project-environment", () => ({ createProjectEnvironment: jest.fn(async () => undefined) }));
jest.mock("@/utils/crypto", () => ({ encryptValue: (v: string) => `enc:${Buffer.from(v).toString("base64")}`, decryptValue: (v: string) => Buffer.from(v.replace(/^enc:/, ""), "base64").toString() }));
jest.mock("@/lib/platform/agent-gateway/vault", () => ({ readVaultKey: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/http", () => ({ gatewayJson: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockWithLease = jest.fn(async (_name: string, _ttl: number, task: () => Promise<unknown>) => ({ ran: true, result: await task() }));
jest.mock("@/lib/scheduler/lease", () => ({ withLease: (...args: [string, number, () => Promise<unknown>]) => mockWithLease(...args) }));

import { createConnection, listConnections, removeConnection, updateConnection, validateSettings } from "@/lib/platform/cloud-metrics/crud";
import { pullCloudMetrics, pullWindow } from "@/lib/platform/cloud-metrics/pull";
import { handleCreate, handleUpdate } from "@/lib/platform/cloud-metrics/server";
import { registerSyncer, runDueSyncs } from "@/lib/platform/connectors/pull/schedule";
import { LIMITS } from "@/lib/platform/cloud-metrics/catalog";

const GCP_KEY = JSON.stringify({ client_email: "a@p-123456.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nTOPSECRETKEYMATERIAL\n-----END PRIVATE KEY-----\n" });
const AZ_SECRET = "azure-client-secret-value-123";

beforeEach(() => {
	mockRows.clear();
	jest.clearAllMocks();
});

describe("credentials", () => {
	it("stores secrets encrypted, never returns them, and starts paused", async () => {
		const view = await createConnection({ cloud: "gcp", name: "GCP", settings: { projects: "p-123456", services: "compute" }, credentials: { serviceAccountKey: GCP_KEY } });
		expect(view.enabled).toBe(false);
		expect(view.secrets).toEqual({ serviceAccountKey: true });
		const row = mockRows.get(view.id)!;
		expect(row.category).toBe("cloud-metrics");
		expect(row.secretRef).toMatch(/^enc:/);
		expect(row.settings).not.toContain("TOPSECRETKEYMATERIAL");
		expect(JSON.stringify(view)).not.toContain("TOPSECRETKEYMATERIAL");
		expect(JSON.stringify(await listConnections("proj_a"))).not.toContain("TOPSECRETKEYMATERIAL");
		// Only this project's connections.
		expect(await listConnections("proj_b")).toEqual([]);
	});

	it("chooses the AWS external ID itself, whatever the request says", async () => {
		const view = await createConnection({ cloud: "aws", name: "AWS", settings: { regions: "us-east-1", externalId: "attacker-chosen" } });
		expect(view.settings.externalId).toMatch(/^shield360-proj_a-[0-9a-f]{24}$/);
		const updated = await updateConnection(view.id, { settings: { externalId: "attacker-chosen", roleArn: "arn:aws:iam::123456789012:role/R" } });
		expect(updated.settings.externalId).toBe(view.settings.externalId);
		expect(updated.enabled).toBe(false);
	});

	it("refuses a bad key file without echoing it, and validates settings", async () => {
		await expect(createConnection({ cloud: "gcp", name: "G", settings: { projects: "p-123456" }, credentials: { serviceAccountKey: "nope TOPSECRET" } })).rejects.toThrow(/JSON key file/);
		await createConnection({ cloud: "gcp", name: "G", settings: { projects: "p-123456" }, credentials: { serviceAccountKey: "nope TOPSECRET" } }).catch((e) => expect(e.message).not.toContain("TOPSECRET"));
		expect(validateSettings("aws_cloudwatch", { regions: "us-east-1,evil.example.com" })).toMatch(/regions/);
		expect(validateSettings("aws_cloudwatch", { regions: Array.from({ length: 11 }, () => "us-east-1").map((r, i) => (i ? `${r}x${i}` : r)).join(",") })).toMatch(/at most/);
		expect(validateSettings("aws_cloudwatch", { roleArn: "arn:aws:iam::123:user/x" })).toMatch(/role ARN/);
		expect(validateSettings("azure_monitor", { subscriptions: "../x" })).toMatch(/GUID/);
		expect(validateSettings("gcp_cloud_monitoring", { services: "compute,nope" })).toMatch(/services/);
		expect(validateSettings("gcp_cloud_monitoring", { syncMinutes: "1" })).toMatch(/5, 15 or 60/);
		await expect(createConnection({ cloud: "oracle", name: "x" })).rejects.toThrow(/AWS, Azure or Google Cloud/);
		await expect(createConnection({ cloud: "azure", name: "A", settings: { tenantId: "00000000-0000-0000-0000-000000000001", clientId: "00000000-0000-0000-0000-000000000002", subscriptions: "00000000-0000-0000-0000-000000000003" } })).rejects.toThrow(/clientSecret/);
	});

	it("enables only when asked, keeps the choice across saves, and disconnect removes the credentials", async () => {
		const view = await createConnection({
			cloud: "azure",
			name: "Azure",
			settings: { tenantId: "00000000-0000-0000-0000-000000000001", clientId: "00000000-0000-0000-0000-000000000002", subscriptions: "00000000-0000-0000-0000-000000000003" },
			credentials: { clientSecret: AZ_SECRET },
		});
		expect((await updateConnection(view.id, { enabled: true })).enabled).toBe(true);
		expect((await updateConnection(view.id, { settings: { services: "vm" } })).enabled).toBe(true);
		expect((await updateConnection(view.id, { enabled: false })).enabled).toBe(false);
		await expect(updateConnection(view.id, { enabled: "yes" })).rejects.toThrow(/true or false/);
		const aws = await createConnection({ cloud: "aws", name: "AWS", settings: { regions: "us-east-1" } });
		await expect(updateConnection(aws.id, { enabled: true })).rejects.toThrow(/role ARN/);
		await removeConnection(view.id);
		expect(mockRows.has(view.id)).toBe(false);
		await expect(updateConnection("cloud-metrics:missing", { enabled: true })).rejects.toThrow(/not found/);
	});
});

describe("pull", () => {
	const now = Date.UTC(2026, 10, 18, 12, 7);
	const row = (metadata: Record<string, unknown> = {}) => ({
		id: "cloud-metrics:1",
		type: "gcp_cloud_monitoring",
		name: "G",
		projectId: "proj_a",
		environment: "production",
		settings: JSON.stringify({ projects: "p-123456", services: "compute" }),
		secretRef: `enc:${Buffer.from(JSON.stringify({ serviceAccountKey: GCP_KEY })).toString("base64")}`,
		metadata: JSON.stringify(metadata),
		status: "active",
	});

	it("reads whole periods ending lagMinutes ago, at most windowHours back", () => {
		const end = Date.UTC(2026, 10, 18, 11, 55);
		expect(pullWindow(null, now)).toEqual({ start: end - 3_600_000, end });
		expect(pullWindow(end - 600_000, now)).toEqual({ start: end - 600_000, end });
		expect(pullWindow(end - 48 * 3_600_000, now)).toEqual({ start: end - LIMITS.windowHours * 3_600_000, end });
		expect(pullWindow(end, now)).toBeNull();
	});

	it("writes into every database of the environment and moves the watermark", async () => {
		const ingest = jest.fn(async () => ({ ok: true, accepted: 2 }));
		const saveWatermark = jest.fn(async () => undefined);
		const fetchJson = jest.fn(async () => ({
			timeSeries: [{ resource: { labels: { instance_id: "1", zone: "us-central1-a" } }, metric: { labels: {} }, points: [{ interval: { endTime: new Date(Date.UTC(2026, 10, 18, 11, 5)).toISOString() }, value: { doubleValue: 0.25 } }] }],
		}));
		const outcome = await pullCloudMetrics(row() as never, {
			now: () => now,
			fetchJson: fetchJson as never,
			gcpToken: async () => "tok",
			ingest,
			saveWatermark,
			tenants: async () => [{ id: "db_1", projectId: "proj_a" }, { id: "db_2", projectId: "proj_a" }],
			allowance: async () => null,
		});
		expect(outcome.ok).toBe(true);
		expect(ingest).toHaveBeenCalledTimes(2);
		const body = JSON.parse(new TextDecoder().decode((ingest.mock.calls[0] as unknown as [string, Uint8Array])[1]));
		expect(body.resourceMetrics[0].scopeMetrics[0].metrics.map((m: { name: string }) => m.name)).toContain("system.cpu.utilization");
		expect(saveWatermark).toHaveBeenCalledWith(expect.anything(), Date.UTC(2026, 10, 18, 11, 55));
	});

	it("does not pull over the allowance, and keeps the watermark when nothing could be read", async () => {
		const ingest = jest.fn();
		const over = await pullCloudMetrics(row() as never, { now: () => now, ingest, tenants: async () => [{ id: "db_1", projectId: "proj_a" }], allowance: async () => ({ allowance: "telemetry_spans" }) });
		expect(over).toMatchObject({ ok: false, overAllowance: true });
		expect(ingest).not.toHaveBeenCalled();
		const saveWatermark = jest.fn();
		const failed = await pullCloudMetrics(row() as never, {
			now: () => now,
			fetchJson: (async () => {
				throw new Error("HTTP 403: TOPSECRETKEYMATERIAL denied");
			}) as never,
			gcpToken: async () => "tok",
			ingest,
			saveWatermark,
			tenants: async () => [{ id: "db_1", projectId: "proj_a" }],
			allowance: async () => null,
		});
		expect(failed.ok).toBe(false);
		expect(JSON.stringify(failed)).not.toContain("TOPSECRETKEYMATERIAL");
		expect(saveWatermark).not.toHaveBeenCalled();
	});
});

describe("schedule", () => {
	it("runs a cloud connection every syncMinutes and never a paused one", async () => {
		const syncer = jest.fn(async () => ({ ok: true, message: "ok" }));
		registerSyncer("cloud-metrics", syncer);
		const at = (minutesAgo: number) => JSON.stringify({ lastSync: { at: new Date(Date.UTC(2026, 10, 18, 12, 0) - minutesAgo * 60_000).toISOString(), ok: true } });
		mockRows.set("cloud-metrics:a", { id: "cloud-metrics:a", category: "cloud-metrics", status: "active", settings: JSON.stringify({ syncMinutes: "5" }), metadata: at(5) });
		mockRows.set("cloud-metrics:b", { id: "cloud-metrics:b", category: "cloud-metrics", status: "active", settings: JSON.stringify({ syncMinutes: "15" }), metadata: at(5) });
		mockRows.set("cloud-metrics:c", { id: "cloud-metrics:c", category: "cloud-metrics", status: "disabled", settings: JSON.stringify({ syncMinutes: "5" }), metadata: at(60) });
		const { ran } = await runDueSyncs(new Date(Date.UTC(2026, 10, 18, 12, 0)));
		expect(ran).toEqual(["cloud-metrics:a"]);
	});
});

describe("routes", () => {
	const ROUTES = join(__dirname, "../../../../app/api/telemetry/cloud");
	const read = (p: string) => readFileSync(join(ROUTES, p), "utf8");

	it("guards reads with observability.read and every change with connector.manage and the audit log", () => {
		expect(read("route.ts")).toMatch(/GET = withRouteAccess\("observability\.read"/);
		expect(read("route.ts")).toMatch(/POST = withRouteAccess\("connector\.manage", withAudit\(/);
		for (const p of ["[id]/route.ts", "[id]/test/route.ts", "[id]/estimate/route.ts", "[id]/pull/route.ts"]) {
			const src = read(p);
			for (const m of Array.from(src.matchAll(/export const (GET|POST|PATCH|PUT|DELETE) =/g))) expect(src).toMatch(new RegExp(`export const ${m[1]} = (?:withResolvedParams\\()?withRouteAccess\\("connector\\.manage", withAudit\\(`));
		}
	});

	it("lives under Observability, so only Engineering reaches it", async () => {
		const { moduleForApiPath } = await import("@/lib/modules/routes");
		const { workspaceOfRoute } = await import("@/lib/workspaces/routes");
		expect(moduleForApiPath("/api/telemetry/cloud/cloud-metrics:1/test")).toBe("observability");
		expect(workspaceOfRoute("/telemetry/cloud")).toBe("engineering");
	});

	it("answers 400 to malformed JSON and to a body that is not an object", async () => {
		const bad = (body: string) => new Request("http://x/api/telemetry/cloud", { method: "POST", body, headers: { "content-type": "application/json" } });
		expect((await handleCreate(bad("{nope"))).status).toBe(400);
		expect((await handleCreate(bad("[1]"))).status).toBe(400);
		expect((await handleUpdate(bad("{"), { params: { id: "cloud-metrics:1" } })).status).toBe(400);
		expect((await handleUpdate(bad("{}"), { params: { id: "../../x" } })).status).toBe(404);
		const created = await handleCreate(bad(JSON.stringify({ cloud: "gcp", name: "G", settings: { projects: "p-123456" }, credentials: { serviceAccountKey: GCP_KEY } })));
		expect(created.status).toBe(201);
		expect(await created.text()).not.toContain("TOPSECRETKEYMATERIAL");
		expect((await handleCreate(bad(JSON.stringify({ cloud: "gcp", name: "G", settings: { projects: "BAD" } })))).status).toBe(400);
	});
});
