/**
 * @jest-environment jsdom
 *
 * SHIELD: change control on screen — the freeze and approval banner, a
 * policy save that asks for a required comment and reads a 202 as
 * "submitted for approval", and the Policy changes list: masked diffs, and
 * approve/reject only for someone else's change, withdraw only for your own.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("sonner", () => ({ toast: { loading: jest.fn(), success: jest.fn(), error: jest.fn() } }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), usePathname: () => "/compliance/change-control" }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import EnforcementTab, { EnforcementPolicyProvider } from "@/components/(playground)/compliance/enforcement";
import PolicyChanges from "@/components/(playground)/compliance/change-control/changes";
import * as m from "@/constants/messages/en";
import { DEFAULT_ENFORCEMENT_SETTINGS } from "@/lib/platform/collector/enforcement-settings";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

type Reply = { status: number; body: unknown };
let routes: Record<string, Reply | ((init?: RequestInit) => Reply)> = {};
const calls: { url: string; init?: RequestInit }[] = [];

const control = (overrides: Record<string, unknown> = {}, freeze: Record<string, unknown> = {}) => ({
	status: 200,
	body: {
		settings: { requireApproval: true, commentMode: "required", freeze: { enabled: false, startsAt: null, endsAt: null, reason: "", exceptionUserIds: [] }, updatedAt: null, ...overrides },
		freeze: { enabled: false, startsAt: null, endsAt: null, reason: "", exceptionUserIds: [], inForce: false, stopsYou: false, ...freeze },
		pendingCount: 2,
		canManage: false,
		canApprove: true,
	},
});

const change = (id: string, own: boolean) => ({
	id,
	targetType: "enforcement_policy",
	targetId: "org-1",
	operation: "update",
	title: "",
	projectId: null,
	databaseConfigId: null,
	status: "pending",
	diff: [
		{ path: "sensitive.all.default", before: "warn", after: "block" },
		{ path: "actions.token", before: null, after: null, redacted: true },
	],
	author: own ? "me@example.com" : "colleague@example.com",
	authorUserId: own ? "me" : "colleague",
	comment: "Tighten",
	decidedBy: null,
	decidedAt: null,
	decisionComment: "",
	appliedAt: null,
	createdAt: new Date(0).toISOString(),
	canDecide: !own,
	canWithdraw: own,
});

beforeEach(() => {
	calls.length = 0;
	jest.clearAllMocks();
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => (selector === getCurrentProject ? { id: "proj_a" } : "staging"));
	routes = {
		"GET /api/compliance/change-control": control(),
		"GET /api/compliance/enforcement-policy": {
			status: 200,
			body: { organisationId: "org-1", settings: { ...DEFAULT_ENFORCEMENT_SETTINGS }, updatedAt: null, canEdit: true, environments: [] },
		},
		"GET /api/compliance/enforcement-policy/environment": { status: 403, body: { err: "no" } },
		"GET /api/compliance/change-control/changes?status=pending": { status: 200, body: { changes: [change("c1", false), change("c2", true)] } },
	};
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url: String(url), init });
		const entry = routes[`${init?.method || "GET"} ${String(url)}`];
		const reply = typeof entry === "function" ? entry(init) : entry || { status: 404, body: {} };
		return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as Response;
	}) as unknown as typeof fetch;
});

describe("the policy screen", () => {
	it("shows that approval is required and how many changes wait", async () => {
		render(
			<EnforcementPolicyProvider>
				<EnforcementTab tab="coding-agents" />
			</EnforcementPolicyProvider>
		);
		expect(await screen.findByText(m.CHANGE_APPROVAL_BANNER)).toBeTruthy();
		expect(screen.getByText(`${m.CHANGE_PENDING_LINK(2)} · ${m.CHANGE_REVIEW}`)).toBeTruthy();
	});

	it("shows a freeze in force with its reason", async () => {
		routes["GET /api/compliance/change-control"] = control({}, { enabled: true, inForce: true, stopsYou: true, reason: "Quarter-end close" });
		render(
			<EnforcementPolicyProvider>
				<EnforcementTab tab="coding-agents" />
			</EnforcementPolicyProvider>
		);
		expect(await screen.findByText(m.CHANGE_FREEZE_BANNER("Quarter-end close", null))).toBeTruthy();
	});

	it("asks for the required comment, sends it, and reads 202 as submitted for approval", async () => {
		routes["PUT /api/compliance/enforcement-policy"] = { status: 202, body: { submittedForApproval: true, pendingChange: change("c3", true) } };
		render(
			<EnforcementPolicyProvider>
				<EnforcementTab tab="coding-agents" />
			</EnforcementPolicyProvider>
		);
		await screen.findByText(m.CHANGE_APPROVAL_BANNER);
		const toggle = (await screen.findAllByRole("switch"))[0];
		fireEvent.click(toggle);
		const save = screen.getByRole("button", { name: m.CENTRAL_POLICY_SAVE });
		const field = await screen.findByLabelText(m.CHANGE_COMMENT_FIELD_REQUIRED_LABEL);
		expect((save as HTMLButtonElement).disabled).toBe(true);
		fireEvent.change(field, { target: { value: "Needed for the audit" } });
		expect((save as HTMLButtonElement).disabled).toBe(false);
		fireEvent.click(save);
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith(m.CHANGE_SUBMITTED_TOAST, expect.anything()));
		const put = calls.find((c) => c.init?.method === "PUT");
		expect(JSON.parse(String(put?.init?.body)).changeComment).toBe("Needed for the audit");
	});
});

describe("Policy changes", () => {
	it("lists changes with masked diffs and offers each person only what they may do", async () => {
		routes["POST /api/compliance/change-control/changes/c1/approve"] = { status: 200, body: { pendingChange: { ...change("c1", false), status: "applied" } } };
		render(<PolicyChanges />);
		expect((await screen.findAllByText(m.CHANGE_DIFF_REDACTED)).length).toBe(2);
		expect(screen.getAllByText("block")).toHaveLength(2);
		// Someone else's change: approve or reject. Your own: withdraw only.
		expect(screen.getAllByRole("button", { name: m.CHANGE_APPROVE })).toHaveLength(1);
		expect(screen.getAllByRole("button", { name: m.CHANGE_WITHDRAW })).toHaveLength(1);
		expect(screen.getByText(m.CHANGE_OWN_CHANGE_NOTE)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.CHANGE_APPROVE }));
		await waitFor(() => expect(calls.some((c) => c.url.endsWith("/changes/c1/approve") && c.init?.method === "POST")).toBe(true));
	});

	it("needs a reason before a rejection is sent", async () => {
		render(<PolicyChanges />);
		fireEvent.click(await screen.findByRole("button", { name: m.CHANGE_REJECT }));
		const confirm = screen.getByRole("button", { name: m.CHANGE_CONFIRM_REJECT }) as HTMLButtonElement;
		expect(confirm.disabled).toBe(true);
		fireEvent.change(screen.getByLabelText(m.CHANGE_REJECT_REASON_PLACEHOLDER), { target: { value: "Too broad" } });
		expect(confirm.disabled).toBe(false);
	});

	it("says when nothing is waiting, and when the list cannot be read", async () => {
		routes["GET /api/compliance/change-control/changes?status=pending"] = { status: 200, body: { changes: [] } };
		const { unmount } = render(<PolicyChanges />);
		expect(await screen.findByText(m.CHANGE_CONTROL_EMPTY_PENDING)).toBeTruthy();
		unmount();
		routes["GET /api/compliance/change-control/changes?status=pending"] = { status: 500, body: { err: m.CHANGE_LOAD_FAILED } };
		render(<PolicyChanges />);
		expect(await screen.findByText(m.CHANGE_LOAD_FAILED)).toBeTruthy();
	});
});
