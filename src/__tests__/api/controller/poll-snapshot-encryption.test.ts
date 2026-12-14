/**
 * @jest-environment node
 *
 * SHIELD: lifecycle Stop snapshots (a bare process's argv, cwd and
 * environment, or a naked pod's spec) are stored encrypted, and opened only
 * in the poll response that hands a Start back to the controller (security
 * assessment 2026-11, follow-up).
 */
jest.mock("@/lib/edition", () => ({ getShield360Edition: jest.fn(() => "cloud") }));
jest.mock("@/lib/platform/controller", () => ({
	upsertControllerInstance: jest.fn(async () => ({})),
	upsertServices: jest.fn(async () => ({})),
	getControllerConfig: jest.fn(async () => ({ data: [] })),
	getControllerInstanceById: jest.fn(async () => ({ data: [{ cluster_id: "prod" }] })),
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
import { getActionsByIds, getPendingActions, updateFeatureDesiredState } from "@/lib/platform/controller";
import { openPayload, sealSnapshot } from "@/lib/platform/controller/snapshot";

const SNAPSHOT = JSON.stringify({ exe: "/usr/bin/worker", argv: ["--password", "plain-test-value-one"], env: { WORKER_TOKEN: "plain-test-value-two" } });
const env = { ...process.env };

const poll = (body: unknown) =>
	POST(new Request("http://localhost/api/controller/poll", { method: "POST", headers: { Authorization: "Bearer s360_key", "Content-Type": "application/json" }, body: JSON.stringify(body) }));

beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...env, SHIELD360_VAULT_ENCRYPTION_KEY: "test-key-for-snapshots" };
	jest.spyOn(console, "error").mockImplementation(() => undefined);
});
afterAll(() => {
	process.env = env;
});

describe("sealing a snapshot", () => {
	it("encrypts it, and opens it back to the same text", () => {
		const sealed = sealSnapshot(SNAPSHOT);
		expect(sealed.startsWith("enc:v1:")).toBe(true);
		expect(sealed).not.toContain("plain-test-value-one");
		expect(sealed).not.toContain("plain-test-value-two");
		expect(openPayload(sealed)).toBe(SNAPSHOT);
		expect(sealSnapshot(sealed)).toBe(sealed);
	});

	it("leaves the empty snapshot as it is, so it still reads as none", () => {
		expect(sealSnapshot("{}")).toBe("{}");
		expect(sealSnapshot("")).toBe("");
	});

	it("opens a payload stored before snapshots were encrypted unchanged", () => {
		expect(openPayload(SNAPSHOT)).toBe(SNAPSHOT);
		expect(openPayload("{}")).toBe("{}");
	});
});

describe("the poll route", () => {
	it("stores a Stop snapshot encrypted", async () => {
		(getActionsByIds as jest.Mock).mockResolvedValueOnce({ data: [{ id: "act-1", action_type: "stop_workload", service_key: "linux:worker" }] });
		const res = await poll({
			instance_id: "ctl-1",
			services: [],
			action_results: [{ action_id: "act-1", status: "completed", snapshot: SNAPSHOT }],
		});
		expect(res.status).toBe(200);
		const [workload, cluster, feature, status, stored] = (updateFeatureDesiredState as jest.Mock).mock.calls[0];
		expect([workload, cluster, feature, status]).toEqual(["linux:worker", "prod", "lifecycle", "stopped"]);
		expect(stored.startsWith("enc:v1:")).toBe(true);
		expect(JSON.stringify((updateFeatureDesiredState as jest.Mock).mock.calls)).not.toContain("plain-test-value-one");
	});

	it("defers the Stop when no encryption key is configured, rather than storing it in the clear", async () => {
		delete process.env.SHIELD360_VAULT_ENCRYPTION_KEY;
		delete process.env.NEXTAUTH_SECRET;
		(getActionsByIds as jest.Mock).mockResolvedValueOnce({ data: [{ id: "act-1", action_type: "stop_workload", service_key: "linux:worker" }] });
		const res = await poll({ instance_id: "ctl-1", services: [], action_results: [{ action_id: "act-1", status: "completed", snapshot: SNAPSHOT }] });
		expect(res.status).toBe(200);
		expect(updateFeatureDesiredState).not.toHaveBeenCalled();
	});

	it("hands the controller the opened snapshot on a Start", async () => {
		(getPendingActions as jest.Mock).mockResolvedValueOnce({
			data: [
				{ id: "a1", action_type: "start_workload", service_key: "linux:worker", payload: sealSnapshot(SNAPSHOT) },
				{ id: "a2", action_type: "start_workload", service_key: "linux:old", payload: SNAPSHOT },
				{ id: "a3", action_type: "restart_workload", service_key: "linux:worker", payload: "{}" },
			],
		});
		const res = await poll({ instance_id: "ctl-1", services: [] });
		const body = await res.json();
		expect(body.actions.map((a: { payload: string }) => a.payload)).toEqual([SNAPSHOT, SNAPSHOT, "{}"]);
	});
});
