/**
 * @jest-environment node
 *
 * SHIELD: managed tiers — the life of an action request and of a playbook run:
 * a provider proposes (nothing runs, the organisation is alerted, the
 * finding's response clock stops); the organisation approves (it runs as the
 * approver, the provider recorded as requester), declines (nothing runs) or
 * lets it lapse after 72 hours; an executed action is undone in one click or
 * on its own when timed. A Guard+ playbook runs at once as whoever
 * pre-approved it, inside its limits, is undone at its longest duration, and
 * stops working when revoked. Every step is audited.
 */
type Row = Record<string, any>;
const store: { actions: Row[]; playbooks: Row[]; findings: Row[] } = { actions: [], playbooks: [], findings: [] };

function matches(row: Row, where: Row = {}): boolean {
	return Object.entries(where).every(([key, want]) => {
		const have = row[key];
		if (want && typeof want === "object" && !(want instanceof Date) && !Array.isArray(want)) {
			if ("gt" in want) return have instanceof Date && have.getTime() > want.gt.getTime();
			if ("lte" in want) return have instanceof Date && have.getTime() <= want.lte.getTime();
			if ("in" in want) return want.in.includes(have);
			return matches(have ?? {}, want);
		}
		if (want instanceof Date) return have instanceof Date && have.getTime() === want.getTime();
		return have === want;
	});
}
const withPlaybook = (r: Row) => ({ ...r, playbook: r.playbookId ? { name: store.playbooks.find((p) => p.id === r.playbookId)?.name ?? null } : null });

var mockDb: Row = {
	managedFinding: {
		findFirst: jest.fn(async ({ where }: { where: Row }) => store.findings.find((f) => matches(f, where)) ?? null),
	},
	managedActionRequest: {
		create: jest.fn(async ({ data }: { data: Row }) => {
			const row = { id: `act_${store.actions.length + 1}`, createdAt: new Date(NOW), playbookId: null, impact: null, durationMinutes: null, decidedAt: null, decidedByUserId: null, decisionNote: null, executedAt: null, executedAsUserId: null, undo: null, failureReason: null, revertAt: null, undoneAt: null, providerGrantId: null, ...data };
			store.actions.push(row);
			return withPlaybook(row);
		}),
		findFirst: jest.fn(async ({ where }: { where: Row }) => {
			const row = store.actions.find((a) => matches(a, where));
			return row ? withPlaybook(row) : null;
		}),
		findMany: jest.fn(async ({ where }: { where: Row }) => store.actions.filter((a) => matches(a, where)).map(withPlaybook)),
		updateMany: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
			const rows = store.actions.filter((a) => matches(a, where));
			rows.forEach((r) => Object.assign(r, data));
			return { count: rows.length };
		}),
		update: jest.fn(async ({ where, data }: { where: Row; data: Row }) => withPlaybook(Object.assign(store.actions.find((a) => a.id === where.id)!, data))),
	},
	managedPlaybook: {
		findFirst: jest.fn(async ({ where }: { where: Row }) => store.playbooks.find((p) => matches(p, where)) ?? null),
		update: jest.fn(async ({ where, data }: { where: Row; data: Row }) => Object.assign(store.playbooks.find((p) => p.id === where.id)!, data)),
		updateMany: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
			const rows = store.playbooks.filter((p) => matches(p, where));
			rows.forEach((r) => Object.assign(r, data));
			return { count: rows.length };
		}),
		create: jest.fn(async ({ data }: { data: Row }) => {
			const row = { id: `pb_${store.playbooks.length + 1}`, createdAt: new Date(NOW), revokedAt: null, lastTriggeredAt: null, ...data };
			store.playbooks.push(row);
			return row;
		}),
	},
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/managed/executors", () => ({
	...jest.requireActual("@/lib/managed/executors"),
	actingPrincipal: jest.fn(async (userId: string) => ({ kind: "user", userId, organisationId: "org_a", roleKey: "admin", permissions: new Set(["collector.manage", "policies.manage"]) })),
	executeAction: jest.fn(async (_ctx: unknown, params: Row) => ({ ok: true, changed: true, undo: { ...params, changed: true } })),
	undoAction: jest.fn(async () => ({ ok: true, changed: true })),
}));
jest.mock("@/lib/platform/response-rules/store", () => ({
	environmentOf: jest.fn(async (id: string) => (id.startsWith("db_") ? { databaseConfigId: id, projectId: "proj_a", organisationId: id === "db_other" ? "org_b" : "org_a" } : null)),
}));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/managed/findings", () => ({ recordFirstResponse: jest.fn(async () => true) }));
jest.mock("@/lib/managed/targets", () => ({ currentGrantTier: jest.fn(async () => ({ id: "grant_1", providerKey: "shield360", tier: "guard_plus", responseTargets: null })) }));
jest.mock("@/lib/security/patch-feed/exposure-read", () => ({
	readExposuresWithLayers: jest.fn(async () => ({
		list: { exposures: [{ advisory: "CVE-2025-29927", aliases: [], kev: { dateAdded: "2025-03-01" }, assets: [{ name: "shop" }] }, { advisory: "CVE-2024-0001", aliases: [], kev: null, assets: [{ name: "shop" }] }] },
	})),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

const NOW = new Date("2026-11-23T12:00:00Z");
const HOUR = 3_600_000;

import { approveAction, createActionRequest, declineAction, sweepManagedActions, undoExecuted } from "@/lib/managed/actions";
import { createPlaybook, revokePlaybook, triggerPlaybook } from "@/lib/managed/playbooks";
import { actingPrincipal, executeAction, undoAction } from "@/lib/managed/executors";
import { recordAuditEvent } from "@/lib/audit/route";
import { writeAuditEvent } from "@/lib/audit/record";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { recordFirstResponse } from "@/lib/managed/findings";
import { currentGrantTier } from "@/lib/managed/targets";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const author = { userId: "staff_1", name: "Ana", providerKey: "shield360", grantId: "grant_1" };
const request = (over: Row = {}) => ({
	findingId: "f1",
	databaseConfigId: null,
	params: { kind: "block_address" as const, address: "203.0.113.7" },
	reason: "Credential stuffing from this address",
	impact: null,
	durationMinutes: null,
	...over,
});
const audited = () => [...mocked(recordAuditEvent).mock.calls.map((c) => c[0].action), ...mocked(writeAuditEvent).mock.calls.map((c) => c[0].action)];
const lastWritten = (action: string) => mocked(writeAuditEvent).mock.calls.filter((c) => c[0].action === action).pop();

beforeEach(() => {
	jest.clearAllMocks();
	store.actions = [];
	store.playbooks = [];
	store.findings = [{ id: "f1", organisationId: "org_a", databaseConfigId: "db_a" }];
});

describe("an action request", () => {
	it("is proposed without running anything, alerts the organisation and stops the response clock", async () => {
		const row = await createActionRequest("org_a", author, request(), NOW);
		expect(row).toMatchObject({ status: "pending", databaseConfigId: "db_a", what: expect.stringContaining("203.0.113.7"), undoHow: expect.any(String), impactDefault: expect.any(String) });
		expect(store.actions[0].expiresAt.getTime()).toBe(NOW.getTime() + 72 * HOUR);
		expect(executeAction).not.toHaveBeenCalled();
		expect(recordFirstResponse).toHaveBeenCalledWith("org_a", "f1", null, NOW);
		expect(mocked(emitAlertEvent).mock.calls[0][0]).toMatchObject({ kind: "managed.action", organisationId: "org_a" });
		expect(audited()).toEqual(["managed.action.request"]);
	});

	it("is about one of the organisation's findings, in its environment", async () => {
		await expect(createActionRequest("org_a", author, request({ findingId: "nope" }), NOW)).rejects.toMatchObject({ status: 404 });
		await expect(createActionRequest("org_a", author, request({ databaseConfigId: "db_b" }), NOW)).rejects.toMatchObject({ status: 400 });
		store.findings.push({ id: "f2", organisationId: "org_a", databaseConfigId: null });
		await expect(createActionRequest("org_a", author, request({ findingId: "f2", databaseConfigId: "db_other" }), NOW)).rejects.toMatchObject({ status: 404 });
		await expect(createActionRequest("org_a", author, request({ findingId: "f2" }), NOW)).rejects.toMatchObject({ status: 400 });
		expect(store.actions).toHaveLength(0);
	});

	it("runs only on approval, as the approver, with the provider recorded as requester", async () => {
		const { id } = await createActionRequest("org_a", author, request(), NOW);
		const done = await approveAction("org_a", id, "admin_1", "go", { now: new Date(NOW.getTime() + HOUR) });
		expect(done.status).toBe("executed");
		expect(mocked(executeAction).mock.calls[0][0]).toMatchObject({ asUserId: "admin_1", env: { databaseConfigId: "db_a" } });
		expect(store.actions[0]).toMatchObject({ executedAsUserId: "admin_1", decidedByUserId: "admin_1", decisionNote: "go", undo: { kind: "block_address", changed: true } });
		const execute = lastWritten("managed.action.execute")!;
		expect(execute[1]).toMatchObject({ actorType: "user", actorId: "admin_1", organisationId: "org_a" });
		expect(execute[0].metadata).toMatchObject({ requestedBy: "provider:shield360:staff_1", address: "203.0.113.7" });
		expect(audited()).toEqual(["managed.action.request", "managed.action.approve", "managed.action.execute"]);
		// Once decided, it cannot be approved or declined again.
		await expect(approveAction("org_a", id, "admin_1", null)).rejects.toMatchObject({ status: 409 });
		await expect(declineAction("org_a", id, "admin_1", null)).rejects.toMatchObject({ status: 409 });
		expect(executeAction).toHaveBeenCalledTimes(1);
	});

	it("is refused, without running, to an approver who could not take the action themselves", async () => {
		const { id } = await createActionRequest("org_a", author, request(), NOW);
		mocked(actingPrincipal).mockResolvedValueOnce({ kind: "user", userId: "viewer_1", organisationId: "org_a", roleKey: "x", permissions: new Set(["managed_actions.approve"]) });
		await expect(approveAction("org_a", id, "viewer_1", null, { now: NOW })).rejects.toMatchObject({ status: 403 });
		expect(store.actions[0].status).toBe("pending");
		expect(executeAction).not.toHaveBeenCalled();
	});

	it("records a failed run with its reason", async () => {
		const { id } = await createActionRequest("org_a", author, request(), NOW);
		mocked(executeAction).mockResolvedValueOnce({ ok: false, reason: "full" });
		const row = await approveAction("org_a", id, "admin_1", null, { now: NOW });
		expect(row).toMatchObject({ status: "failed", failureReason: "full", canUndo: false });
		expect(lastWritten("managed.action.execute")![0].outcome).toBe("failed");
	});

	it("is undone in one click, exactly once", async () => {
		const { id } = await createActionRequest("org_a", author, request(), NOW);
		await approveAction("org_a", id, "admin_1", null, { now: NOW });
		const undone = await undoExecuted("org_a", id, "admin_2", { now: new Date(NOW.getTime() + 2 * HOUR) });
		expect(undone).toMatchObject({ status: "undone" });
		expect(mocked(undoAction).mock.calls[0][0]).toMatchObject({ asUserId: "admin_2" });
		expect(mocked(undoAction).mock.calls[0][1]).toMatchObject({ kind: "block_address", address: "203.0.113.7" });
		expect(store.actions[0].undoneByUserId).toBe("admin_2");
		expect(lastWritten("managed.action.undo")![1]).toMatchObject({ actorId: "admin_2" });
		await expect(undoExecuted("org_a", id, "admin_2")).rejects.toMatchObject({ status: 409 });
	});

	it("stays in force when undoing fails", async () => {
		const { id } = await createActionRequest("org_a", author, request(), NOW);
		await approveAction("org_a", id, "admin_1", null, { now: NOW });
		mocked(undoAction).mockResolvedValueOnce({ ok: false, reason: "invalid" });
		await expect(undoExecuted("org_a", id, "admin_1", { now: NOW })).rejects.toMatchObject({ status: 409 });
		expect(store.actions[0].status).toBe("executed");
	});

	it("is declined without running", async () => {
		const { id } = await createActionRequest("org_a", author, request(), NOW);
		expect(await declineAction("org_a", id, "admin_1", "not this one", NOW)).toMatchObject({ status: "declined", decisionNote: "not this one" });
		expect(executeAction).not.toHaveBeenCalled();
		expect(audited()).toContain("managed.action.decline");
		await expect(approveAction("org_a", id, "admin_1", null, { now: NOW })).rejects.toMatchObject({ status: 409 });
	});

	it("lapses after 72 hours: on a late approval, and on the sweep", async () => {
		const first = await createActionRequest("org_a", author, request(), NOW);
		await expect(approveAction("org_a", first.id, "admin_1", null, { now: new Date(NOW.getTime() + 73 * HOUR) })).rejects.toMatchObject({ status: 409 });
		expect(store.actions[0].status).toBe("expired");
		await createActionRequest("org_a", author, request(), NOW);
		expect(await sweepManagedActions(new Date(NOW.getTime() + 71 * HOUR))).toEqual({ expired: 0, reverted: 0 });
		expect(await sweepManagedActions(new Date(NOW.getTime() + 72 * HOUR))).toEqual({ expired: 1, reverted: 0 });
		expect(store.actions[1].status).toBe("expired");
		expect(lastWritten("managed.action.expire")![1]).toMatchObject({ actorType: "system" });
		expect(executeAction).not.toHaveBeenCalled();
	});

	it("with a duration is undone on its own when its time is up, as whoever it ran as", async () => {
		const { id } = await createActionRequest("org_a", author, request({ durationMinutes: 60 }), NOW);
		await approveAction("org_a", id, "admin_1", null, { now: NOW });
		expect(store.actions[0].revertAt.getTime()).toBe(NOW.getTime() + HOUR);
		expect(await sweepManagedActions(new Date(NOW.getTime() + 30 * 60_000))).toEqual({ expired: 0, reverted: 0 });
		expect(await sweepManagedActions(new Date(NOW.getTime() + HOUR))).toEqual({ expired: 0, reverted: 1 });
		expect(store.actions[0]).toMatchObject({ status: "reverted", undoneByUserId: null });
		expect(mocked(undoAction).mock.calls[0][0]).toMatchObject({ asUserId: "admin_1" });
		expect(lastWritten("managed.action.revert")![1]).toMatchObject({ actorType: "system" });
	});
});

describe("a playbook", () => {
	const blockInput = { template: "block_address" as const, databaseConfigId: "db_a", name: "Block attackers", maxDurationMinutes: 24 * 60, routes: [], apps: [], layer: null };
	const trigger = (over: Row = {}) => ({ findingId: null, params: { kind: "block_address" as const, address: "203.0.113.9" }, reason: "Confirmed attack", durationMinutes: null, ...over });

	it("is pre-approved only on Guard+, in one of the organisation's environments", async () => {
		mocked(currentGrantTier).mockResolvedValueOnce({ id: "grant_1", providerKey: "shield360", tier: "guard", responseTargets: null });
		await expect(createPlaybook("org_a", "admin_1", blockInput, NOW)).rejects.toMatchObject({ status: 409 });
		await expect(createPlaybook("org_a", "admin_1", { ...blockInput, databaseConfigId: "db_other" }, NOW)).rejects.toMatchObject({ status: 404 });
		const pb = await createPlaybook("org_a", "admin_1", blockInput, NOW);
		expect(pb).toMatchObject({ status: "active", maxDurationMinutes: 1440 });
		expect(audited()).toContain("managed.playbook.create");
	});

	it("runs at once as the admin who pre-approved it, is alerted, and is undone at its longest duration", async () => {
		const pb = await createPlaybook("org_a", "admin_1", blockInput, NOW);
		const row = await triggerPlaybook("org_a", pb.id, author, trigger(), { now: NOW });
		expect(row).toMatchObject({ status: "executed", source: "playbook", playbookName: "Block attackers", durationMinutes: 1440 });
		expect(mocked(executeAction).mock.calls[0][0]).toMatchObject({ asUserId: "admin_1" });
		expect(mocked(emitAlertEvent).mock.calls.pop()![0]).toMatchObject({ kind: "managed.action", attributes: expect.objectContaining({ source: "playbook" }) });
		expect(audited()).toEqual(expect.arrayContaining(["managed.playbook.trigger", "managed.action.execute"]));
		expect(store.actions[0].revertAt.getTime()).toBe(NOW.getTime() + 24 * HOUR);
		expect(await sweepManagedActions(new Date(NOW.getTime() + 24 * HOUR))).toMatchObject({ reverted: 1 });
		expect(store.actions[0].status).toBe("reverted");
	});

	it("refuses anything outside its limits", async () => {
		const pb = await createPlaybook("org_a", "admin_1", blockInput, NOW);
		await expect(triggerPlaybook("org_a", pb.id, author, trigger({ durationMinutes: 48 * 60 }), { now: NOW })).rejects.toMatchObject({ status: 400 });
		const routes = await createPlaybook("org_a", "admin_1", { ...blockInput, template: "route_waf_block", routes: ["checkout"] }, NOW);
		await expect(triggerPlaybook("org_a", routes.id, author, trigger({ params: { kind: "route_waf_block", route: "admin" } }), { now: NOW })).rejects.toMatchObject({ status: 400 });
		await expect(triggerPlaybook("org_a", routes.id, author, trigger({ params: { kind: "block_address", address: "203.0.113.9" } }), { now: NOW })).rejects.toMatchObject({ status: 400 });
		const kev = await createPlaybook("org_a", "admin_1", { ...blockInput, template: "virtual_patch_kev", maxDurationMinutes: null, apps: ["shop"], layer: "edge" }, NOW);
		await expect(triggerPlaybook("org_a", kev.id, author, trigger({ params: { kind: "virtual_patch", advisory: "CVE-2024-0001", asset: "shop", layer: "edge" } }), { now: NOW })).rejects.toMatchObject({ status: 400 });
		await expect(triggerPlaybook("org_a", kev.id, author, trigger({ params: { kind: "virtual_patch", advisory: "CVE-2025-29927", asset: "blog", layer: "edge" } }), { now: NOW })).rejects.toMatchObject({ status: 400 });
		expect(executeAction).not.toHaveBeenCalled();
		const ok = await triggerPlaybook("org_a", kev.id, author, trigger({ params: { kind: "virtual_patch", advisory: "CVE-2025-29927", asset: "shop", layer: "edge" } }), { now: NOW });
		expect(ok).toMatchObject({ status: "executed", revertAt: null });
	});

	it("stops working when revoked, when the grant is no longer Guard+, or for another provider", async () => {
		const pb = await createPlaybook("org_a", "admin_1", blockInput, NOW);
		mocked(currentGrantTier).mockResolvedValueOnce({ id: "grant_1", providerKey: "shield360", tier: "guard", responseTargets: null });
		await expect(triggerPlaybook("org_a", pb.id, author, trigger(), { now: NOW })).rejects.toMatchObject({ status: 403 });
		await expect(triggerPlaybook("org_a", pb.id, { ...author, providerKey: "other" }, trigger(), { now: NOW })).rejects.toMatchObject({ status: 404 });
		expect(await revokePlaybook("org_a", pb.id, "admin_1", NOW)).toMatchObject({ status: "revoked" });
		expect(audited()).toContain("managed.playbook.revoke");
		await expect(triggerPlaybook("org_a", pb.id, author, trigger(), { now: NOW })).rejects.toMatchObject({ status: 409 });
		await expect(revokePlaybook("org_a", pb.id, "admin_1", NOW)).rejects.toMatchObject({ status: 409 });
		expect(executeAction).not.toHaveBeenCalled();
	});

	it("records a run that could not happen because the approver's authority lapsed", async () => {
		const pb = await createPlaybook("org_a", "admin_1", blockInput, NOW);
		mocked(actingPrincipal).mockResolvedValueOnce(null);
		const row = await triggerPlaybook("org_a", pb.id, author, trigger(), { now: NOW });
		expect(row).toMatchObject({ status: "failed", failureReason: "authority_lapsed" });
		expect(executeAction).not.toHaveBeenCalled();
		expect(mocked(emitAlertEvent).mock.calls.pop()![0]).toMatchObject({ severity: "critical" });
	});
});
