/**
 * @jest-environment node
 *
 * SHIELD: what a person may do about a finding.
 *
 *   - Only a role that could act sees an action; client addresses need
 *     collector.manage, an attack block policies.manage as well for Edge.
 *   - Addresses come from Edge's events, never the finding's text, and are
 *     scoped to the caller's environment.
 *   - Internal addresses are not offered; one already blocked says so.
 *   - A failed read of Edge's events still answers, and says so.
 */

const mockPrisma: any = {
	analystFinding: { findFirst: jest.fn() },
	alertEvent: { findFirst: jest.fn() },
	edgeSettings: { findUnique: jest.fn() },
	raspQueueDecision: { findMany: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
const mockActors = jest.fn();
jest.mock("@/lib/security/runtime-events/read", () => ({ readEdgeActors: (...a: unknown[]) => mockActors(...a) }));
const mockInstances = jest.fn();
jest.mock("@/lib/platform/edge/store", () => ({ listEdgeInstances: (...a: unknown[]) => mockInstances(...a) }));
jest.mock("@/lib/rbac/permissions", () => ({
	allows: (permissions: string[], key: string) => permissions.includes(key),
	allowsOrganisationWide: jest.fn(),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { actorWindow, attackBlockable, edgeFiltersFor, findingResponse, responseTarget, type ResponseTarget } from "@/lib/platform/analyst/response";
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";

const NOW = new Date("2026-11-06T16:00:00Z");
const scopeWith = (...permissions: string[]) => ({ databaseConfigId: "db_a", organisationId: "org_a", principal: { permissions } }) as any;
const decoy = { app: "base316", attack: "deception", rule: "deception.hit", route: "/wp-admin/install.php", decision: "monitored", sink: "edge.deception" };
const target = (over: Partial<ResponseTarget> = {}): ResponseTarget => ({ app: "base316", attack: "sql_injection", rule: "sqli.tautology", route: "/x", decision: "monitored", source: "app", ...over });

beforeEach(() => {
	jest.clearAllMocks();
	mockPrisma.analystFinding.findFirst.mockResolvedValue({ id: "f1", alertEventId: "a1" });
	mockPrisma.alertEvent.findFirst.mockResolvedValue({
		kind: "rasp.attack",
		attributes: decoy,
		firedAt: new Date("2026-11-06T15:00:00Z"),
		lastSeenAt: new Date("2026-11-06T15:30:00Z"),
	});
	mockPrisma.edgeSettings.findUnique.mockResolvedValue({ waf: { ...emptyEdgeWaf(), access: { allow: [], deny: ["203.0.113.8/32"] } } });
	mockPrisma.raspQueueDecision.findMany.mockResolvedValue([]);
	mockInstances.mockResolvedValue([{ revokedAt: null }]);
	mockActors.mockResolvedValue([
		{ address: "203.0.113.7", kind: "scanner", events: 21, lastSeen: "2026-11-06 15:29:00" },
		{ address: "203.0.113.8", kind: "bot", events: 3, lastSeen: "2026-11-06 15:20:00" },
		{ address: "10.0.4.2", kind: "tool", events: 2, lastSeen: "2026-11-06 15:10:00" },
		{ address: "198.51.100.0/24", kind: "", events: 1, lastSeen: "2026-11-06 15:05:00" },
	]);
});

describe("the alert", () => {
	it("only a runtime attack has a target", () => {
		expect(responseTarget({ kind: "policy.violation", attributes: decoy })).toBeNull();
		expect(responseTarget({ kind: "rasp.attack", attributes: { app: "a", attack: "nonsense" } })).toBeNull();
		expect(responseTarget({ kind: "rasp.attack", attributes: decoy })).toMatchObject({ app: "base316", attack: "deception", source: "edge" });
	});
	it("maps attacks to the Edge events that show them, and not the ones Edge cannot see", () => {
		expect(edgeFiltersFor(target({ attack: "deception" }))).toEqual({ app: "base316", category: "decoy" });
		expect(edgeFiltersFor(target())).toEqual({ app: "base316", category: "waf", attack: "sqli" });
		expect(edgeFiltersFor(target({ attack: "file_write" }))).toBeNull();
	});
	it("offers a block only where it would change something", () => {
		expect(attackBlockable(target())).toBe(true);
		expect(attackBlockable(target({ decision: "blocked" }))).toBe(false);
		expect(attackBlockable(target({ attack: "xss" }))).toBe(false);
		expect(attackBlockable(target({ attack: "custom_rule" }))).toBe(false);
		expect(attackBlockable(target({ source: "edge" }))).toBe(false);
		expect(attackBlockable(target({ source: "edge", attack: "deception", rule: "deception.hit" }))).toBe(true);
	});
	it("bounds the window however long the alert stayed open", () => {
		const w = actorWindow({ firedAt: new Date("2026-01-01T00:00:00Z"), lastSeenAt: new Date("2026-11-06T15:30:00Z") }, NOW);
		expect(w.end.getTime() - w.start.getTime()).toBe(7 * 86_400_000);
		expect(actorWindow({ firedAt: NOW, lastSeenAt: NOW }, NOW).end).toEqual(NOW);
	});
});

describe("findingResponse", () => {
	it("gives someone who can act the clients, marked, without internal addresses", async () => {
		const view = await findingResponse(scopeWith("collector.manage", "policies.manage"), "f1", NOW);
		expect(mockActors).toHaveBeenCalledWith("db_a", expect.anything(), { app: "base316", category: "decoy" });
		expect(view.addresses?.actors.map((a) => [a.address, a.blocked])).toEqual([
			["203.0.113.7", false],
			["203.0.113.8", true],
			["198.51.100.0/24", false],
		]);
		expect(view.addresses?.enrolledEdge).toBe(true);
		expect(view.attack).toMatchObject({ app: "base316", attack: "deception", source: "edge", decisionId: null });
		expect(view.attack).not.toHaveProperty("decision");
	});

	it("shows and reads nothing for a role that cannot act", async () => {
		expect(await findingResponse(scopeWith("analyst.read"), "f1", NOW)).toEqual({ addresses: null, attack: null });
		expect(mockActors).not.toHaveBeenCalled();
	});

	it("an Edge decoy block needs both permissions", async () => {
		expect((await findingResponse(scopeWith("policies.manage"), "f1", NOW)).attack).toBeNull();
		expect((await findingResponse(scopeWith("collector.manage"), "f1", NOW)).attack).toBeNull();
	});

	it("says when no Edge is enrolled, or the revoked one is all there is", async () => {
		mockInstances.mockResolvedValue([{ revokedAt: "2026-11-01T00:00:00Z" }]);
		expect((await findingResponse(scopeWith("collector.manage"), "f1", NOW)).addresses?.enrolledEdge).toBe(false);
	});

	it("still answers when Edge's events cannot be read", async () => {
		mockActors.mockRejectedValue(new Error("busy"));
		expect((await findingResponse(scopeWith("collector.manage"), "f1", NOW)).addresses).toMatchObject({ actors: [], failed: true });
	});

	it("finds a block in force, for undo", async () => {
		mockPrisma.raspQueueDecision.findMany.mockResolvedValue([{ id: "d1", action: "block", undoneAt: null, snoozeUntil: null }]);
		expect((await findingResponse(scopeWith("collector.manage", "policies.manage"), "f1", NOW)).attack?.decisionId).toBe("d1");
	});

	it("looks in the caller's environment and organization, and a finding that is not there is 404", async () => {
		await findingResponse(scopeWith("collector.manage"), "f1", NOW);
		expect(mockPrisma.analystFinding.findFirst).toHaveBeenCalledWith({ where: { id: "f1", databaseConfigId: "db_a" } });
		expect(mockPrisma.alertEvent.findFirst.mock.calls[0][0].where).toEqual({ id: "a1", organisationId: "org_a" });
		mockPrisma.analystFinding.findFirst.mockResolvedValue(null);
		await expect(findingResponse(scopeWith("collector.manage"), "f2", NOW)).rejects.toMatchObject({ status: 404 });
	});

	it("has nothing to offer for a finding with no alert", async () => {
		mockPrisma.analystFinding.findFirst.mockResolvedValue({ id: "f1", alertEventId: null });
		expect(await findingResponse(scopeWith("collector.manage", "policies.manage"), "f1", NOW)).toEqual({ addresses: null, attack: null });
	});
});
