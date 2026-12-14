/**
 * @jest-environment node
 *
 * SHIELD: transports — the status workflow: every legal step, every illegal
 * one refused with 409, separation of duties (nobody approves or rejects
 * their own transport), who may take each step, and what each records.
 */
import { applyStep, nextActions, TRANSITIONS, type Actor } from "@/lib/platform/governance/transports/workflow";
import { TRANSPORT_ACTIONS, TRANSPORT_STATUSES, type TransportAction, type TransportStatus } from "@/lib/platform/governance/transports/types";
import { parseTransportCreate, parseTransportStep } from "@/lib/platform/governance/transports/input";

const NOW = new Date("2026-10-14T09:00:00.000Z");
const requester: Actor = { userId: "u_req", canManage: false, canRequest: true };
const manager: Actor = { userId: "u_mgr", canManage: true, canRequest: false };
const requesterManager: Actor = { userId: "u_req", canManage: true, canRequest: true };
const bystander: Actor = { userId: "u_other", canManage: false, canRequest: true };
const state = (status: TransportStatus, itemCount = 2) => ({ status, requesterUserId: "u_req", itemCount });
const REASON = "Eval regression on refunds";

const actorFor = (action: TransportAction) => (action === "submit" || action === "withdraw" ? requester : manager);

describe("transport workflow", () => {
	it.each(Object.entries(TRANSITIONS))("%s moves %o", (action, { from, to }) => {
		const [refused, step] = applyStep(state(from), { action: action as TransportAction, reason: REASON }, actorFor(action as TransportAction), NOW);
		expect(refused).toBeNull();
		expect(step).toMatchObject({ from, to, patch: { status: to } });
	});

	it("refuses every step from a status it does not start from, with 409", () => {
		for (const action of TRANSPORT_ACTIONS) {
			for (const status of TRANSPORT_STATUSES) {
				if (TRANSITIONS[action].from === status) continue;
				const [refused, step] = applyStep(state(status), { action, reason: REASON }, actorFor(action), NOW);
				expect([action, status, refused?.status, step]).toEqual([action, status, 409, null]);
			}
		}
	});

	it("keeps rejected and rolled back final", () => {
		for (const status of ["rejected", "rolled_back"] as TransportStatus[]) {
			expect(nextActions(status, "u_req", requesterManager)).toEqual([]);
			expect(nextActions(status, "u_req", manager)).toEqual([]);
		}
	});

	it("never lets the requester approve or reject their own transport, even with the permission", () => {
		for (const action of ["approve", "reject"] as TransportAction[]) {
			const [refused] = applyStep(state("submitted"), { action, reason: REASON }, requesterManager, NOW);
			expect(refused?.status).toBe(403);
		}
		expect(nextActions("submitted", "u_req", requesterManager)).toEqual(["withdraw"]);
	});

	it("lets a requester holding the permission release what someone else approved", () => {
		const [refused, step] = applyStep(state("approved"), { action: "release" }, requesterManager, NOW);
		expect(refused).toBeNull();
		expect(step?.patch).toMatchObject({ releasedByUserId: "u_req", releasedAt: NOW });
	});

	it("needs the manage permission for approve, reject, release and rollback", () => {
		for (const [action, status] of [["approve", "submitted"], ["reject", "submitted"], ["release", "approved"], ["rollback", "released"]] as [TransportAction, TransportStatus][]) {
			const [refused] = applyStep(state(status), { action, reason: REASON }, bystander, NOW);
			expect([action, refused?.status]).toEqual([action, 403]);
		}
	});

	it("lets only the requester submit or withdraw", () => {
		expect(applyStep(state("draft"), { action: "submit" }, manager, NOW)[0]?.status).toBe(403);
		expect(applyStep(state("submitted"), { action: "withdraw" }, bystander, NOW)[0]?.status).toBe(403);
		expect(nextActions("draft", "u_req", requester)).toEqual(["submit"]);
		expect(nextActions("draft", "u_req", manager)).toEqual([]);
	});

	it("needs a reason to reject or roll back, and items to submit", () => {
		expect(applyStep(state("submitted"), { action: "reject", reason: " no " }, manager, NOW)[0]?.status).toBe(400);
		expect(applyStep(state("released"), { action: "rollback" }, manager, NOW)[0]?.status).toBe(400);
		expect(applyStep(state("draft", 0), { action: "submit" }, requester, NOW)[0]?.status).toBe(400);
		const [, rolled] = applyStep(state("released"), { action: "rollback", reason: REASON }, manager, NOW);
		expect(rolled?.patch).toMatchObject({ rollbackReason: REASON, rolledBackByUserId: "u_mgr" });
		const [, approved] = applyStep(state("submitted"), { action: "approve" }, manager, NOW);
		expect(approved?.patch).toMatchObject({ approverUserId: "u_mgr", decidedAt: NOW, decisionReason: "" });
	});

	it("offers a manager the steps of each status", () => {
		expect(nextActions("submitted", "u_req", manager)).toEqual(["approve", "reject"]);
		expect(nextActions("approved", "u_req", manager)).toEqual(["release"]);
		expect(nextActions("released", "u_req", manager)).toEqual(["rollback"]);
		expect(nextActions("submitted", "u_req", null)).toEqual([]);
	});
});

describe("transport input", () => {
	const ok = { title: "v8", sourceDatabaseConfigId: "cfg_dev", targetDatabaseConfigId: "cfg_prod", items: [{ artifactType: "prompt", artifactKey: "support-assistant" }] };

	it("reads a create body, and fixes the singleton keys", () => {
		const [err, input] = parseTransportCreate({ ...ok, items: [...ok.items, { artifactType: "approved_models", artifactKey: "anything" }], submit: true });
		expect(err).toBeNull();
		expect(input?.items).toEqual([
			{ artifactType: "prompt", artifactKey: "support-assistant" },
			{ artifactType: "approved_models", artifactKey: "approved-models" },
		]);
		expect(input?.submit).toBe(true);
	});

	it("refuses a body without a title, items, two environments or with a duplicate or unknown item", () => {
		expect(parseTransportCreate({ ...ok, title: "" })[0]).toBeTruthy();
		expect(parseTransportCreate({ ...ok, items: [] })[0]).toBeTruthy();
		expect(parseTransportCreate({ ...ok, targetDatabaseConfigId: "cfg_dev" })[0]).toBeTruthy();
		expect(parseTransportCreate({ ...ok, sourceDatabaseConfigId: "bad id!" })[0]).toBeTruthy();
		expect(parseTransportCreate({ ...ok, items: [ok.items[0], ok.items[0]] })[0]).toBeTruthy();
		expect(parseTransportCreate({ ...ok, items: [{ artifactType: "agent", artifactKey: "x" }] })[0]).toBeTruthy();
		expect(parseTransportCreate([ok])[0]).toBeTruthy();
	});

	it("reads a step, and refuses an unknown action", () => {
		expect(parseTransportStep({ action: "approve", reason: "fine" })).toEqual([null, { action: "approve", reason: "fine" }]);
		expect(parseTransportStep({ action: "delete" })[0]).toBeTruthy();
		expect(parseTransportStep({ action: "reject", reason: 5 })[0]).toBeTruthy();
	});
});
