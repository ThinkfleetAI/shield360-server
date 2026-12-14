/**
 * @jest-environment node
 *
 * SHIELD: virtual patching, OS layer — POST /api/controller/poll and runtime
 * containment. The key's own environment's policies in force go to the
 * controller, validated, only when their hash differs from what it applied
 * (other nodes' host targets left out). What it reports is untrusted: events
 * are bounded (400 over the cap), argument values never stored, and written
 * under the "controller" collector id; learned entries reach only policies
 * still learning; a failure never fails the poll.
 */
jest.mock("@/lib/edition", () => ({ getShield360Edition: jest.fn(() => "cloud") }));
jest.mock("@/lib/platform/controller", () => ({
	upsertControllerInstance: jest.fn(async () => ({})),
	upsertServices: jest.fn(async () => ({})),
	getControllerConfig: jest.fn(async () => ({ data: [] })),
	getControllerInstanceById: jest.fn(async () => ({ data: [] })),
	getPendingActions: jest.fn(async () => ({ data: [] })),
	markActionsAcknowledged: jest.fn(async () => ({})),
	completeAction: jest.fn(async () => ({})),
	getConfigHash: jest.fn(() => ""),
	queueAction: jest.fn(async () => ({})),
	getActionsByIds: jest.fn(async () => ({ data: [] })),
	getFeatureDesiredStates: jest.fn(async () => ({ data: [] })),
	getEnvironmentFeatureConfigs: jest.fn(async () => ({ data: [] })),
	updateFeatureDesiredState: jest.fn(async () => ({})),
}));
jest.mock("@/lib/platform/controller/features", () => ({ getAllFeatureHandlers: jest.fn(() => []) }));
jest.mock("@/helpers/server/api-key-binding", () => ({ getAPIKeyInfoForRequest: jest.fn(async () => [null, { databaseConfigId: "cfg_a" }]) }));
jest.mock("@/lib/platform/collector/ingest", () => ({ CONTROLLER_WRITER: "controller", ingestCollectorEvents: jest.fn(async () => ({ accepted: 1, unknown: 0, byTable: {} })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { containmentPolicy: { findMany: jest.fn(), update: jest.fn() } } }));

import { POST } from "@/app/api/controller/poll/route";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import prisma from "@/lib/prisma";

const findMany = prisma.containmentPolicy.findMany as jest.Mock;
const update = prisma.containmentPolicy.update as jest.Mock;
const ingest = ingestCollectorEvents as jest.Mock;

const poll = (body: unknown) =>
	POST(new Request("http://localhost/api/controller/poll", { method: "POST", headers: { Authorization: "Bearer s360_key", "Content-Type": "application/json" }, body: JSON.stringify(body) }));

const future = new Date(Date.now() + 3_600_000);
const row = (target: string, mode: string, extra: Record<string, unknown> = {}) => ({
	id: `id-${target}`,
	databaseConfigId: "cfg_a",
	target,
	mode,
	learnUntil: future,
	learningHours: 24,
	allow: { exec: ["/usr/bin/node"] },
	learned: {},
	reported: {},
	reportedAt: null,
	...extra,
});

beforeEach(() => {
	jest.clearAllMocks();
	jest.spyOn(console, "error").mockImplementation(() => undefined);
	findMany.mockResolvedValue([]);
});

it("sends the environment's policies in force, then only the hash once applied", async () => {
	findMany.mockImplementation(async ({ where }: { where: { databaseConfigId: string } }) => (where.databaseConfigId === "cfg_a" ? [row("api", "monitor"), row("host:node-a", "block"), row("host:node-b", "block")] : []));
	const first = await (await poll({ instance_id: "ctl-1", node_name: "node-a", services: [] })).json();
	expect(findMany.mock.calls[0][0].where).toMatchObject({ databaseConfigId: "cfg_a", mode: { in: ["monitor", "block"] } });
	expect(first.containment.policies.map((p: { target: string }) => p.target)).toEqual(["api", "host:node-a"]);
	expect(first.containment.policies[0]).toMatchObject({ mode: "monitor", allow_exec: ["/usr/bin/node"] });
	expect(first.containment_hash).toMatch(/^[0-9a-f]{32}$/);
	const second = await (await poll({ instance_id: "ctl-1", node_name: "node-a", services: [], containment_hash: first.containment_hash })).json();
	expect(second.containment).toBeUndefined();
	expect(second.containment_hash).toBe(first.containment_hash);
});

it("says nothing about containment when the policies cannot be read", async () => {
	findMany.mockRejectedValue(new Error("db down"));
	const res = await poll({ instance_id: "ctl-1", services: [] });
	expect(res.status).toBe(200);
	const body = await res.json();
	expect(body.containment).toBeUndefined();
	expect(body.containment_hash).toBeUndefined();
});

it("writes reported events under the controller writer, redacted", async () => {
	const res = await poll({
		instance_id: "ctl-1",
		services: [],
		containment_events: [
			{ target: "api", kind: "exec", action: "killed", mechanism: "sigkill", exe: "/bin/sh", parent_exe: "/usr/bin/node", args: ["-c", "cat /etc/shadow"], count: 1, at: new Date().toISOString() },
			{ target: "api", kind: "nonsense", action: "killed" },
		],
	});
	expect(res.status).toBe(200);
	expect(ingest).toHaveBeenCalledTimes(1);
	const [{ events, tenantId, collectorId }] = ingest.mock.calls[0];
	expect(tenantId).toBe("cfg_a");
	expect(collectorId).toBe("controller");
	expect(events).toHaveLength(1);
	expect(events[0].attrs).toMatchObject({ "shield360.containment.target": "api", "shield360.containment.action": "killed", "shield360.containment.args": "-c *" });
	expect(JSON.stringify(ingest.mock.calls)).not.toContain("shadow");
});

it("refuses more events than a controller sends (400)", async () => {
	const res = await poll({ instance_id: "ctl-1", containment_events: Array.from({ length: 201 }, () => ({})) });
	expect(res.status).toBe(400);
	expect(ingest).not.toHaveBeenCalled();
});

it("adds learned entries only to policies still learning, and keeps the reported state", async () => {
	findMany.mockImplementation(async ({ where }: { where: { target?: unknown } }) =>
		where.target ? [row("api", "monitor"), row("done", "block", { learnUntil: new Date(Date.now() - 86_400_000) })] : []
	);
	await poll({
		instance_id: "ctl-1",
		services: [],
		containment_learned: [
			{ target: "api", exec: ["/usr/bin/python3", "not a path"] },
			{ target: "done", exec: ["/tmp/dropper"] },
		],
		containment_state: { mechanisms: { exec: "proc_connector", write: "fanotify", enforce: "sigkill" }, kernel: "6.1.0", targets: [{ target: "api", mode: "monitor", learning: true, namespaces: 2 }] },
	});
	const byId = Object.fromEntries(update.mock.calls.map(([a]) => [a.where.id, a.data]));
	expect(byId["id-api"].learned).toEqual({ exec: ["/usr/bin/python3"], write: [], hosts: [] });
	expect(byId["id-api"].reported).toMatchObject({ mechanisms: { enforce: "sigkill" }, namespaces: 2 });
	expect(byId["id-done"]).toBeUndefined();
});

it("does not read containment reports when the poll carries none", async () => {
	await poll({ instance_id: "ctl-1", services: [] });
	expect(ingest).not.toHaveBeenCalled();
	expect(update).not.toHaveBeenCalled();
});
