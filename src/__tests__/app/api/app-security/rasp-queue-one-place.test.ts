/**
 * @jest-environment node
 *
 * SHIELD: decisions in one place — Block on a decoy group changes the
 * control that acts on it. A group Shield360 Edge reported raises the
 * environment's Edge decoy action (edge_settings.waf.deception.action), which
 * needs collector.manage as the Edge settings do; a group the app's SDK
 * reported raises both the decoy mode and the decoys' own action, since the
 * SDK blocks only when both say block. Undo puts back exactly that; while
 * another app's Edge decoy block is in force, Edge stays on block.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined), withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/retention/store", () => ({ contentPolicyFor: jest.fn(async () => ({ settings: { storeContent: false } })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => {
	const client = {
		databaseConfig: { findUnique: jest.fn() },
		raspSetting: { findUnique: jest.fn(), upsert: jest.fn() },
		raspQueueDecision: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
		edgeSettings: { upsert: jest.fn(async () => ({})), findUnique: jest.fn(), update: jest.fn(async () => ({})) },
		user: { findMany: jest.fn(async () => []) },
		$queryRaw: jest.fn(async () => []),
		$transaction: jest.fn(),
	};
	client.$transaction.mockImplementation(async (work: (tx: unknown) => unknown) => work(client));
	return { __esModule: true, default: client };
});

import { POST as QUEUE } from "@/app/api/app-security/rasp/queue/route";
import { POST as DECIDE } from "@/app/api/app-security/rasp/queue/decisions/route";
import { POST as UNDO } from "@/app/api/app-security/rasp/queue/decisions/[id]/undo/route";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import prisma from "@/lib/prisma";
import { currentPrincipal } from "@/lib/rbac/permissions";

const POLICIES = ["compliance.dataprotection.view", "policies.manage"];
const POLICIES_AND_EDGE = [...POLICIES, "collector.manage"];
const as = (permissions: string[]) =>
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "u1", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;

const json = (body: unknown) => JSON.stringify(body);
const queue = () => QUEUE(new Request("http://localhost/api/app-security/rasp/queue", { method: "POST", body: json({}), headers: { "Content-Type": "application/json" } }));
const decide = (body: unknown) => DECIDE(new Request("http://localhost/api/app-security/rasp/queue/decisions", { method: "POST", body: json(body), headers: { "Content-Type": "application/json" } }));
const undo = (id: string) => UNDO(new Request(`http://localhost/api/app-security/rasp/queue/decisions/${id}/undo`, { method: "POST" }), { params: Promise.resolve({ id }) });

const DECOY = { app: "base316", attack: "deception", rule: "deception.hit", route: "" };
const ID = "ckqueuedecision0000000001";
const OTHER = "ckqueuedecision0000000002";
const storedRow = (over: Record<string, unknown> = {}) => ({
	app: "base316",
	enabled: true,
	killSwitch: false,
	snippets: false,
	mode: "monitor",
	attacks: {},
	allowCommands: [],
	allowHosts: [],
	allowFileRoots: [],
	sinks: [],
	patches: [],
	deception: {},
	updatedAt: new Date("2026-11-05T00:00:00Z"),
	...over,
});
const edgeWaf = (action: "block" | "monitor" | null) => ({ waf: { deception: { action, ttlMinutes: 60, paths: ["/wp-admin/install.php"] }, access: { allow: [], deny: ["203.0.113.7"] } } });
const decisionRow = (over: Record<string, unknown> = {}) => ({
	id: ID,
	...DECOY,
	action: "block",
	change: { kind: "edge_deception", before: null },
	note: null,
	snoozeUntil: null,
	decidedByUserId: "u1",
	undoneAt: null,
	createdAt: new Date("2026-11-05T10:00:00Z"),
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	db.databaseConfig.findUnique.mockResolvedValue({ projectId: "proj_a", project: { organisationId: "org_a" } });
	db.raspSetting.findUnique.mockResolvedValue(null);
	db.raspSetting.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...storedRow(), ...create, updatedAt: new Date() }));
	db.raspQueueDecision.findMany.mockResolvedValue([]);
	db.raspQueueDecision.findFirst.mockResolvedValue(null);
	db.raspQueueDecision.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: ID, undoneAt: null, createdAt: new Date(), note: null, snoozeUntil: null, ...data }));
	db.raspQueueDecision.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...decisionRow(), ...data }));
	db.edgeSettings.findUnique.mockResolvedValue(edgeWaf(null));
	(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [] });
});

describe("the queue says who reported a group", () => {
	it("marks an edge.* sink as Edge, blockable only for decoys", async () => {
		as(POLICIES);
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({
			data: [
				{ app: "base316", attack: "deception", rule: "deception.hit", route: "", events: 12, first_seen: "2026-11-04 19:12:00", last_seen: "2026-11-05 16:57:00", methods: ["GET"], example_sink: "edge.deception" },
				{ app: "base316", attack: "sql_injection", rule: "sqli.userinput", route: "/api/x", events: 1, first_seen: "2026-11-05 10:00:00", last_seen: "2026-11-05 10:00:00", methods: ["GET"], example_sink: "edge.waf" },
				{ app: "base316", attack: "deception", rule: "deception.hit", route: "/login", events: 2, first_seen: "2026-11-05 10:00:00", last_seen: "2026-11-05 10:00:00", methods: ["GET"], example_sink: "http.deception" },
			],
		});
		const body = await (await queue()).json();
		expect(body.data.items.map((i: { source: string; canBlock: boolean }) => [i.source, i.canBlock])).toEqual([
			["edge", true],
			["edge", false],
			["app", true],
		]);
	});
});

describe("Block on a decoy group Edge reported", () => {
	it("needs collector.manage as well, and changes nothing without it", async () => {
		as(POLICIES);
		const res = await decide({ ...DECOY, action: "block", source: "edge" });
		expect(res.status).toBe(403);
		expect(db.edgeSettings.update).not.toHaveBeenCalled();
		expect(db.raspQueueDecision.create).not.toHaveBeenCalled();
	});

	it("raises Edge's decoy action, keeps the rest of the Edge settings, and leaves the app's settings alone", async () => {
		as(POLICIES_AND_EDGE);
		const res = await decide({ ...DECOY, action: "block", source: "edge" });
		expect(res.status).toBe(201);
		const written = db.edgeSettings.update.mock.calls[0][0];
		expect(written.where).toEqual({ databaseConfigId: "cfg_a" });
		expect(written.data.waf.deception).toEqual({ action: "block", ttlMinutes: 60, paths: ["/wp-admin/install.php"] });
		expect(written.data.waf.access.deny).toEqual(["203.0.113.7"]);
		expect(db.$queryRaw).toHaveBeenCalled();
		expect(db.raspSetting.upsert).not.toHaveBeenCalled();
		expect(db.raspQueueDecision.create.mock.calls[0][0].data).toMatchObject({ action: "block", change: { kind: "edge_deception", before: null } });
	});

	it("refuses Block on an Edge WAF group: that is managed in the Edge firewall settings", async () => {
		as(POLICIES_AND_EDGE);
		const res = await decide({ app: "base316", attack: "sql_injection", rule: "sqli.userinput", route: "/api/x", action: "block", source: "edge" });
		expect(res.status).toBe(400);
		expect(db.edgeSettings.update).not.toHaveBeenCalled();
		expect(db.raspSetting.upsert).not.toHaveBeenCalled();
	});

	it("undo puts back what Edge had, and needs collector.manage too", async () => {
		db.raspQueueDecision.findFirst.mockResolvedValue(decisionRow({ change: { kind: "edge_deception", before: "monitor" } }));
		db.edgeSettings.findUnique.mockResolvedValue(edgeWaf("block"));
		as(POLICIES);
		expect((await undo(ID)).status).toBe(403);
		expect(db.edgeSettings.update).not.toHaveBeenCalled();

		as(POLICIES_AND_EDGE);
		expect((await undo(ID)).status).toBe(200);
		expect(db.edgeSettings.update.mock.calls[0][0].data.waf.deception.action).toBe("monitor");
	});

	it("undo keeps Edge on block while another app's Edge decoy block is in force, and hands it what to put back", async () => {
		as(POLICIES_AND_EDGE);
		db.raspQueueDecision.findFirst.mockResolvedValue(decisionRow({ change: { kind: "edge_deception", before: null } }));
		db.raspQueueDecision.findMany.mockResolvedValue([decisionRow({ id: OTHER, app: "ispector", change: { kind: "edge_deception", before: "block" } })]);
		db.edgeSettings.findUnique.mockResolvedValue(edgeWaf("block"));
		expect((await undo(ID)).status).toBe(200);
		expect(db.edgeSettings.update).not.toHaveBeenCalled();
		expect(db.raspQueueDecision.update).toHaveBeenCalledWith({ where: { id: OTHER }, data: { change: { kind: "edge_deception", before: null } } });
	});

	it("undo answers 409 when someone changed Edge's decoy action since", async () => {
		as(POLICIES_AND_EDGE);
		db.raspQueueDecision.findFirst.mockResolvedValue(decisionRow());
		db.edgeSettings.findUnique.mockResolvedValue(edgeWaf("monitor"));
		expect((await undo(ID)).status).toBe(409);
		expect(db.edgeSettings.update).not.toHaveBeenCalled();
	});
});

describe("Block on a decoy group the app's SDK reported", () => {
	it("raises the decoy mode and the decoys' own action together, without needing collector.manage", async () => {
		as(POLICIES);
		db.raspSetting.findUnique.mockResolvedValue(storedRow({ deception: { paths: ["/wp-login.php"], action: "monitor", ttlSeconds: 3600 } }));
		const res = await decide({ ...DECOY, action: "block", source: "app" });
		expect(res.status).toBe(201);
		const upsert = db.raspSetting.upsert.mock.calls[0][0];
		expect(upsert.update.attacks).toEqual({ deception: "block" });
		expect(upsert.update.deception).toEqual({ paths: ["/wp-login.php"], action: "block", ttlSeconds: 3600 });
		expect(db.edgeSettings.update).not.toHaveBeenCalled();
		expect(db.raspQueueDecision.create.mock.calls[0][0].data.change).toEqual({ kind: "attack_mode", attack: "deception", before: null, after: "block", deceptionActionBefore: "monitor" });
	});

	it("undo puts both back", async () => {
		as(POLICIES);
		db.raspQueueDecision.findFirst.mockResolvedValue(decisionRow({ change: { kind: "attack_mode", attack: "deception", before: null, after: "block", deceptionActionBefore: "monitor" } }));
		db.raspSetting.findUnique.mockResolvedValue(storedRow({ attacks: { deception: "block" }, deception: { paths: ["/wp-login.php"], action: "block", ttlSeconds: 3600 } }));
		expect((await undo(ID)).status).toBe(200);
		const upsert = db.raspSetting.upsert.mock.calls[0][0];
		expect(upsert.update.attacks).toEqual({});
		expect(upsert.update.deception).toEqual({ paths: ["/wp-login.php"], action: "monitor", ttlSeconds: 3600 });
	});

	it("leaves the decoys alone for any other attack type's block", async () => {
		as(POLICIES);
		db.raspSetting.findUnique.mockResolvedValue(storedRow({ deception: { paths: ["/wp-login.php"], action: "monitor", ttlSeconds: 3600 } }));
		const res = await decide({ app: "base316", attack: "sql_injection", rule: "sqli.userinput", route: "/api/x", action: "block" });
		expect(res.status).toBe(201);
		expect(db.raspSetting.upsert.mock.calls[0][0].update).not.toHaveProperty("deception");
	});
});
