/**
 * @jest-environment node
 *
 * SHIELD: enforcement coverage — storing hook reports and the two alerts.
 * "Hooks removed" (collector.tamper) fires once per gap and again only after
 * the hooks were back; "enforcement point silent" fires once per silence per
 * device, never for devices that were already long gone, and both claim the
 * device row before alerting so two runs alert once. Alerts carry the host
 * name, never the person.
 */
const mockDb = {
	collectorDevice: {
		findUnique: jest.fn(),
		findMany: jest.fn(),
		update: jest.fn(async () => ({})),
		updateMany: jest.fn(async () => ({ count: 1 })),
	},
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));

import { ALERT_LOOKBACK_MS, SILENT_AFTER_MS } from "@/lib/platform/collector/coverage";
import { recordHookReport, runSilentDeviceAlerts, type CoverageDeps } from "@/lib/platform/collector/coverage-store";

const NOW = new Date("2026-10-20T12:00:00Z");
const HOUR = 3_600_000;
const emit = jest.fn(async () => undefined);
const deps: CoverageDeps = { now: () => NOW, emit, scopeOf: async () => ({ organisationId: "org_a", projectId: "proj_a" }) };
const machine = { id: "dev_a", databaseConfigId: "cfg_a", hostname: "JO-MBP", kind: "machine" };
const heartbeat = (detected: string, installed: string, restored = "") => [
	{
		name: "shield360.collector.heartbeat",
		attrs: { "shield360.coding.hooks.detected": detected, "shield360.coding.hooks.installed": installed, "shield360.coding.hooks.restored": restored },
	},
];
const emitted = () => emit.mock.calls.map((call) => (call as unknown[])[0] as Record<string, any>);

beforeEach(() => {
	jest.clearAllMocks();
	mockDb.collectorDevice.updateMany.mockResolvedValue({ count: 1 });
});

describe("recordHookReport", () => {
	it("ignores browsers, proxies and batches without a hook report", async () => {
		await recordHookReport({ ...machine, kind: "browser" }, heartbeat("cursor", ""), deps);
		await recordHookReport(machine, [{ name: "shield360.collector.heartbeat", attrs: { "shield360.collector.mode": "watch" } }], deps);
		expect(mockDb.collectorDevice.findUnique).not.toHaveBeenCalled();
		expect(mockDb.collectorDevice.update).not.toHaveBeenCalled();
	});

	it("stores the state and remembers every agent ever hooked", async () => {
		mockDb.collectorDevice.findUnique.mockResolvedValue({ codingHooksEver: ["codex"], hooksAlertedAt: null });
		await recordHookReport(machine, heartbeat("claude-code,cursor", "claude-code"), deps);
		expect(mockDb.collectorDevice.update).toHaveBeenCalledWith({
			where: { id: "dev_a" },
			data: { codingAgents: ["claude-code", "cursor"], codingHooks: ["claude-code"], codingHooksEver: ["claude-code", "codex"], codingHooksReportedAt: NOW },
		});
		// Cursor was never hooked here: a gap, not a removal.
		expect(emit).not.toHaveBeenCalled();
	});

	it("raises collector.tamper once when hooks are taken out, naming the host and agents only", async () => {
		mockDb.collectorDevice.findUnique.mockResolvedValue({ codingHooksEver: ["cursor"], hooksAlertedAt: null });
		await recordHookReport(machine, heartbeat("cursor", ""), deps);
		expect(mockDb.collectorDevice.updateMany).toHaveBeenCalledWith({ where: { id: "dev_a", hooksAlertedAt: null }, data: { hooksAlertedAt: NOW } });
		expect(emitted()).toHaveLength(1);
		expect(emitted()[0]).toMatchObject({
			organisationId: "org_a",
			projectId: "proj_a",
			databaseConfigId: "cfg_a",
			kind: "collector.tamper",
			severity: "critical",
			link: "/visibility/coverage",
			attributes: { reason: "hooks_removed", agents: "cursor", restored: false, hostName: "JO-MBP", deviceKind: "machine" },
		});
		expect(JSON.stringify(emitted()[0])).not.toContain("jo@");

		// The same gap on the next heartbeat: already claimed, so no second alert.
		mockDb.collectorDevice.findUnique.mockResolvedValue({ codingHooksEver: ["cursor"], hooksAlertedAt: NOW });
		mockDb.collectorDevice.updateMany.mockResolvedValue({ count: 0 });
		await recordHookReport(machine, heartbeat("cursor", ""), deps);
		expect(emitted()).toHaveLength(1);
	});

	it("warns when the collector had to put hooks back, and closes the gap once they are", async () => {
		mockDb.collectorDevice.findUnique.mockResolvedValue({ codingHooksEver: ["cursor"], hooksAlertedAt: null });
		await recordHookReport(machine, heartbeat("cursor", "cursor", "cursor"), deps);
		expect(emitted()[0]).toMatchObject({ kind: "collector.tamper", severity: "warning", attributes: { restored: true } });

		mockDb.collectorDevice.updateMany.mockClear();
		mockDb.collectorDevice.findUnique.mockResolvedValue({ codingHooksEver: ["cursor"], hooksAlertedAt: NOW });
		await recordHookReport(machine, heartbeat("cursor", "cursor"), deps);
		expect(mockDb.collectorDevice.updateMany).toHaveBeenCalledWith({ where: { id: "dev_a", hooksAlertedAt: { not: null } }, data: { hooksAlertedAt: null } });
		expect(emitted()).toHaveLength(1);
	});

	it("never throws into ingest", async () => {
		mockDb.collectorDevice.findUnique.mockRejectedValue(new Error("db down"));
		await expect(recordHookReport(machine, heartbeat("cursor", ""), deps)).resolves.toBeUndefined();
	});
});

describe("runSilentDeviceAlerts", () => {
	const row = (over: Record<string, unknown>) => ({ id: "dev_a", databaseConfigId: "cfg_a", hostname: "JO-MBP", lastSeenAt: new Date(NOW.getTime() - 30 * HOUR), silentAlertedFor: null, ...over });

	it("asks each kind for devices past its threshold and within the look-back", async () => {
		mockDb.collectorDevice.findMany.mockResolvedValue([]);
		await runSilentDeviceAlerts(deps);
		const wheres = mockDb.collectorDevice.findMany.mock.calls.map((call) => (call as any[])[0].where);
		expect(wheres.map((w) => w.kind)).toEqual(["machine", "browser", "proxy", "ide"]);
		const proxy = wheres[2];
		expect(proxy.revokedAt).toBeNull();
		expect(proxy.lastSeenAt.lt).toEqual(new Date(NOW.getTime() - SILENT_AFTER_MS.proxy));
		expect(proxy.lastSeenAt.gte).toEqual(new Date(NOW.getTime() - SILENT_AFTER_MS.proxy - ALERT_LOOKBACK_MS));
	});

	it("alerts once per silence, claiming the device first", async () => {
		const seen = new Date(NOW.getTime() - 30 * HOUR);
		mockDb.collectorDevice.findMany.mockImplementation(async ({ where }: any) =>
			where.kind === "machine" ? [row({ lastSeenAt: seen }), row({ id: "dev_b", lastSeenAt: seen, silentAlertedFor: seen })] : where.kind === "proxy" ? [row({ id: "dev_p", hostname: "proxy:edge", lastSeenAt: new Date(NOW.getTime() - HOUR) })] : []
		);
		const result = await runSilentDeviceAlerts(deps);
		expect(result).toMatchObject({ alerts: 2, failed: 0 });
		expect(mockDb.collectorDevice.updateMany).toHaveBeenCalledWith({ where: { id: "dev_a", lastSeenAt: seen, silentAlertedFor: null }, data: { silentAlertedFor: seen } });
		// dev_b was alerted for this silence already.
		expect(mockDb.collectorDevice.updateMany.mock.calls.some((call) => (call as any[])[0].where.id === "dev_b")).toBe(false);
		const [computer, proxy] = emitted();
		expect(computer).toMatchObject({ kind: "enforcement.point_silent", severity: "warning", dedupeKey: `coverage:silent:dev_a:${seen.getTime()}`, attributes: { deviceKind: "machine", hostName: "JO-MBP", silentHours: 30 } });
		expect(proxy).toMatchObject({ kind: "enforcement.point_silent", severity: "critical", attributes: { deviceKind: "proxy" } });
	});

	it("does not alert when another run claimed the device first", async () => {
		mockDb.collectorDevice.findMany.mockImplementation(async ({ where }: any) => (where.kind === "browser" ? [row({ hostname: "browser:x" })] : []));
		mockDb.collectorDevice.updateMany.mockResolvedValue({ count: 0 });
		const result = await runSilentDeviceAlerts(deps);
		expect(result.alerts).toBe(0);
		expect(emit).not.toHaveBeenCalled();
	});
});
