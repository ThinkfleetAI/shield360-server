/**
 * @jest-environment node
 *
 * SHIELD: service map from the host — POST /api/controller/poll stores the
 * controller's host services and connections in the key's own database,
 * coerced and bounded; an internet address never reaches storage; a failed
 * write never fails the poll; a poll without them writes nothing.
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
jest.mock("@/lib/apm/ebpf-store", () => ({ insertServiceMap: jest.fn(async () => ({})) }));

import { POST } from "@/app/api/controller/poll/route";
import { insertServiceMap } from "@/lib/apm/ebpf-store";

const insert = insertServiceMap as jest.Mock;
const now = new Date();
const ts = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");

const poll = (body: unknown) =>
	POST(new Request("http://localhost/api/controller/poll", { method: "POST", headers: { Authorization: "Bearer s360_key", "Content-Type": "application/json" }, body: JSON.stringify(body) }));

beforeEach(() => {
	jest.clearAllMocks();
	jest.spyOn(console, "error").mockImplementation(() => undefined);
});

it("stores host services and connections in the key's own database", async () => {
	const res = await poll({
		instance_id: "ctl-1",
		cluster_id: "prod",
		node_name: "node-a",
		services: [],
		host_services: [
			{ workload_key: "k8s:shop:orders:orders", service_name: "orders", language_runtime: "nodejs", exe_name: "/usr/bin/node", telemetry: "none", listen: [{ ip: "10.1.0.5", port: 3000, protocol: "http" }, { ip: "52.4.4.4", port: 80 }], processes: 2, inbound_peak: 4, first_seen: ts(now), last_seen: ts(now) },
		],
		service_connections: [
			{ src_workload_key: "k8s:shop:orders:orders", src_service: "orders", dst_ip: "10.1.0.9", dst_port: 5432, protocol: "postgresql", observations: 8, peak: 2 },
			{ src_workload_key: "k8s:shop:orders:orders", src_service: "orders", dst_ip: "52.4.4.4", dst_port: 443, protocol: "https", observations: 2, peak: 1 },
			{ src_workload_key: "", dst_ip: "10.0.0.1", dst_port: 80, observations: 1 },
		],
		service_map_window: { start: ts(new Date(now.getTime() - 60_000)), end: ts(now), samples: 4 },
	});
	expect(res.status).toBe(200);
	expect(insert).toHaveBeenCalledTimes(1);
	const [services, connections, db] = insert.mock.calls[0];
	expect(db).toBe("cfg_a");
	expect(services).toEqual([
		expect.objectContaining({ cluster_id: "prod", controller_instance_id: "ctl-1", node_name: "node-a", service_name: "orders", exe_name: "node", telemetry: "none", listen_ips: ["10.1.0.5"], listen_ports: [3000], processes: 2 }),
	]);
	expect(connections).toHaveLength(2);
	expect(connections[0]).toMatchObject({ dst_ip: "10.1.0.9", dst_port: 5432, observations: 8, peak: 2, samples: 4 });
	expect(connections[1].dst_ip).toBe("public");
	expect(JSON.stringify(insert.mock.calls)).not.toContain("52.4.4.4");
});

it("writes nothing when the poll carries no service map", async () => {
	expect((await poll({ instance_id: "ctl-1", services: [] })).status).toBe(200);
	expect(insert).not.toHaveBeenCalled();
});

it("answers the poll when the write fails", async () => {
	insert.mockResolvedValueOnce({ err: "Code: 60. Table missing" });
	const res = await poll({ instance_id: "ctl-1", services: [], host_services: [{ workload_key: "w", service_name: "w" }] });
	expect(res.status).toBe(200);
});
