/**
 * @jest-environment jsdom
 *
 * SHIELD: managed tiers — the action requests list (loading, empty, error with
 * retry, read-only for members without the approve permission and for the
 * provider, Approve / Decline / Undo for an approver), the "due in / overdue"
 * badge on findings, and the playbooks section (Guard+ note, read-only list).
 */
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("") }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ManagedActions, { paramsFor } from "@/components/(playground)/managed/managed-actions";
import ManagedPlaybooks, { scopeLine } from "@/components/(playground)/managed/managed-playbooks";
import { dueLabel } from "@/components/(playground)/managed/provider-findings";
import * as m from "@/constants/messages/en";

const action = (over: Record<string, unknown> = {}) => ({
	id: "act_1",
	databaseConfigId: "db_a",
	findingId: "f1",
	source: "request",
	playbookName: null,
	kind: "block_address",
	what: "Block 203.0.113.7 at Edge",
	reason: "Credential stuffing",
	impact: null,
	impactDefault: m.MANAGED_ACTION_IMPACT.block_address,
	undoHow: m.MANAGED_ACTION_UNDO_HOW.block_address,
	durationMinutes: null,
	status: "pending",
	providerName: "Shield360 Managed Services",
	requestedByName: "Ana",
	decisionNote: null,
	executedAt: null,
	revertAt: null,
	failureReason: null,
	expiresAt: "2026-11-26T12:00:00.000Z",
	createdAt: "2026-11-23T12:00:00.000Z",
	canUndo: false,
	...over,
});
const view = (over: Record<string, unknown> = {}) => ({ actions: [action()], kinds: ["block_address"], tier: "guard", canPropose: false, canTrigger: false, canApprove: true, ...over });

type Reply = { status: number; body: unknown };
function stubFetch(...replies: Reply[]) {
	const queue = [...replies];
	const fn = jest.fn(async () => {
		const next = queue.length > 1 ? queue.shift()! : queue[0];
		return { status: next.status, ok: next.status < 400, json: async () => next.body };
	});
	(global as unknown as { fetch: jest.Mock }).fetch = fn;
	return fn;
}

beforeEach(() => jest.clearAllMocks());

describe("action requests", () => {
	it("shows loading, then what, why, impact and how to undo, with Approve and Decline for an approver", async () => {
		let release: (v: unknown) => void = () => undefined;
		(global as unknown as { fetch: jest.Mock }).fetch = jest.fn(() => new Promise((r) => (release = r)));
		render(<ManagedActions />);
		expect(screen.getByText(m.MANAGED_ACTIONS_LOADING)).toBeTruthy();
		await act(async () => release({ status: 200, ok: true, json: async () => ({ data: view() }) }));
		expect(screen.getByText("Block 203.0.113.7 at Edge")).toBeTruthy();
		expect(screen.getByText("Credential stuffing")).toBeTruthy();
		expect(screen.getByText(m.MANAGED_ACTION_UNDO_HOW.block_address)).toBeTruthy();
		expect(screen.getByText(m.MANAGED_ACTION_APPROVE)).toBeTruthy();
		expect(screen.getByText(m.MANAGED_ACTION_DECLINE)).toBeTruthy();
		expect(screen.getByText(m.MANAGED_ACTIONS_PENDING(1))).toBeTruthy();
	});

	it("approves with one click, posting the note", async () => {
		const fetchMock = stubFetch({ status: 200, body: { data: view() } });
		render(<ManagedActions />);
		await screen.findByText(m.MANAGED_ACTION_APPROVE);
		fetchMock.mockImplementationOnce(async () => ({ status: 200, ok: true, json: async () => ({ data: { status: "executed" } }) }));
		await act(async () => {
			fireEvent.click(screen.getByText(m.MANAGED_ACTION_APPROVE));
		});
		const call = (fetchMock.mock.calls as unknown[][]).find((c) => String(c[0]).endsWith("/approve"));
		expect(call).toBeTruthy();
		expect((call as unknown as [string, { method: string }])[1].method).toBe("POST");
	});

	it("offers Undo for an action that ran", async () => {
		stubFetch({ status: 200, body: { data: view({ actions: [action({ status: "executed", canUndo: true })] }) } });
		render(<ManagedActions />);
		expect(await screen.findByText(m.MANAGED_ACTION_UNDO)).toBeTruthy();
		expect(screen.queryByText(m.MANAGED_ACTION_APPROVE)).toBeNull();
	});

	it("is read-only for a member without the permission, and for the provider", async () => {
		stubFetch({ status: 200, body: { data: view({ canApprove: false }) } });
		const { unmount } = render(<ManagedActions />);
		expect(await screen.findByText(m.MANAGED_ACTIONS_READ_ONLY)).toBeTruthy();
		expect(screen.queryByText(m.MANAGED_ACTION_APPROVE)).toBeNull();
		unmount();
		stubFetch({ status: 200, body: { data: view({ canApprove: false, canPropose: true }) } });
		render(<ManagedActions />);
		expect(await screen.findByText(m.MANAGED_ACTIONS_PROVIDER_READ_ONLY)).toBeTruthy();
		expect(screen.queryByText(m.MANAGED_ACTION_UNDO)).toBeNull();
	});

	it("says when there is nothing yet", async () => {
		stubFetch({ status: 200, body: { data: view({ actions: [] }) } });
		render(<ManagedActions />);
		expect(await screen.findByText(m.MANAGED_ACTIONS_NONE)).toBeTruthy();
	});

	it("shows an error with a retry that loads again", async () => {
		const fetchMock = stubFetch({ status: 500, body: { err: "boom" } });
		render(<ManagedActions />);
		expect(await screen.findByText(m.MANAGED_ACTIONS_LOAD_FAILED)).toBeTruthy();
		fetchMock.mockImplementation(async () => ({ status: 200, ok: true, json: async () => ({ data: view({ actions: [] }) }) }));
		await act(async () => {
			fireEvent.click(screen.getByText(m.CONTROLS_RETRY));
		});
		await waitFor(() => expect(screen.getByText(m.MANAGED_ACTIONS_NONE)).toBeTruthy());
	});

	it("builds each action's params from the form, or nothing while incomplete", () => {
		const blank = { address: "", advisory: "", asset: "", layer: "edge", route: "", kid: "" };
		expect(paramsFor("block_address", { ...blank, address: " 203.0.113.7 " })).toEqual({ address: "203.0.113.7" });
		expect(paramsFor("virtual_patch", { ...blank, advisory: "CVE-1-2", asset: "" })).toBeNull();
		expect(paramsFor("route_waf_block", { ...blank, route: "checkout" })).toEqual({ route: "checkout" });
		expect(paramsFor("revoke_device", blank)).toBeNull();
	});
});

describe("findings against their targets", () => {
	it("say due in, overdue by, or how fast they were answered", () => {
		expect(dueLabel({ kind: "due", minutes: 90 })).toBe(m.MANAGED_DUE_IN("1 h 30 min"));
		expect(dueLabel({ kind: "overdue", minutes: 20 })).toBe(m.MANAGED_OVERDUE("20 min"));
		expect(dueLabel({ kind: "responded", minutes: 12, met: true })).toBe(m.MANAGED_RESPONDED_IN("12 min", true));
		expect(dueLabel({ kind: "none" })).toBeNull();
		expect(dueLabel(undefined)).toBeNull();
	});
});

describe("playbooks", () => {
	const pbView = (over: Record<string, unknown> = {}) => ({
		playbooks: [{ id: "pb_1", databaseConfigId: "db_a", template: "block_address", name: "Block attackers", maxDurationMinutes: 1440, routes: [], apps: [], layer: null, status: "active", lastTriggeredAt: null }],
		templates: ["block_address", "virtual_patch_kev", "route_waf_block"],
		environments: [{ id: "db_a", name: "Shop / production" }],
		tier: "guard",
		defaultDurationMinutes: 1440,
		maxDurationMinutes: 10080,
		canManage: false,
		canTrigger: false,
		...over,
	});

	it("say they need Guard+, and list read-only without the form", async () => {
		stubFetch({ status: 200, body: { data: pbView() } });
		render(<ManagedPlaybooks />);
		expect(await screen.findByText(m.MANAGED_PLAYBOOKS_TIER_NOTE)).toBeTruthy();
		expect(screen.getByText("Block attackers")).toBeTruthy();
		expect(screen.queryByText(m.MANAGED_PLAYBOOK_CREATE)).toBeNull();
		expect(screen.queryByText(m.MANAGED_PLAYBOOK_REVOKE)).toBeNull();
	});

	it("offer pre-approving and revoking on Guard+ to whoever may approve", async () => {
		stubFetch({ status: 200, body: { data: pbView({ tier: "guard_plus", canManage: true }) } });
		render(<ManagedPlaybooks />);
		expect(await screen.findByText(m.MANAGED_PLAYBOOK_CREATE)).toBeTruthy();
		expect(screen.getByText(m.MANAGED_PLAYBOOK_REVOKE)).toBeTruthy();
		expect(screen.queryByText(m.MANAGED_PLAYBOOKS_TIER_NOTE)).toBeNull();
	});

	it("show an error with a retry, and their limits in a line", async () => {
		stubFetch({ status: 500, body: {} });
		render(<ManagedPlaybooks />);
		expect(await screen.findByText(m.MANAGED_PLAYBOOKS_LOAD_FAILED)).toBeTruthy();
		expect(screen.getByText(m.CONTROLS_RETRY)).toBeTruthy();
		expect(scopeLine({ template: "route_waf_block", maxDurationMinutes: 240, routes: ["checkout"], apps: [], layer: null })).toBe("up to 4 h · routes: checkout");
	});
});
