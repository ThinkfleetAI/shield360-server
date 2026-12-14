/**
 * @jest-environment jsdom
 *
 * SHIELD: invitations with a role — Settings → Team lists members with their
 * roles, invites with the role chosen, changes roles, and offers Owner only
 * to an owner.
 */
const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock("sonner", () => ({
	get toast() {
		return mockToast;
	},
}));

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import TeamManager from "@/components/(playground)/organisation/team-manager";
import * as m from "@/constants/messages/en";

const ROLES = [
	{ id: "r-owner", key: "owner", name: "Owner", isSystem: true },
	{ id: "r-admin", key: "admin", name: "Admin", isSystem: true },
	{ id: "r-member", key: "member", name: "Member", isSystem: true },
	{ id: "r-auditor", key: "auditor", name: "Auditor", isSystem: true },
	{ id: "r-sec", key: "security-reviewer", name: "Security reviewer", isSystem: false },
];
const members = (meRole: string) => [
	{ id: "u-ryan", email: "ryan@example.com", name: "Ryan", role: meRole, roleId: `r-${meRole}`, isCreator: meRole === "owner" },
	{ id: "u-demo", email: "demo@example.com", name: "Demo", role: "member", roleId: "r-member" },
];

let calls: { url: string; init?: RequestInit }[] = [];
const serve = (opts: { meRole?: string; rolesStatus?: number; invites?: unknown[] } = {}) => {
	calls = [];
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url, init });
		const method = init?.method || "GET";
		let status = 200;
		let body: unknown = {};
		if (url === "/api/organisation/org-1/members") body = { members: members(opts.meRole ?? "owner"), pendingInvites: opts.invites ?? [] };
		else if (url === "/api/organisation/roles") {
			status = opts.rolesStatus ?? 200;
			body = status === 200 ? { data: { roles: ROLES, defaults: { defaultRoleId: null } } } : { err: "forbidden" };
		} else if (url === "/api/organisation/org-1/invite" && method === "POST") body = { results: [{ email: "new@example.com", error: null, result: { invited: true } }] };
		else if (url.startsWith("/api/organisation/members/") && method === "PUT") body = { data: {} };
		return { ok: status < 400, status, json: async () => body } as Response;
	}) as unknown as typeof fetch;
};

beforeEach(() => jest.clearAllMocks());

describe("TeamManager", () => {
	it("invites with the role chosen, defaulting to Member", async () => {
		serve();
		render(<TeamManager organisationId="org-1" currentUserId="u-ryan" />);
		const roleSelect = (await screen.findByLabelText(m.TEAM_INVITE_ROLE)) as HTMLSelectElement;
		expect(roleSelect.value).toBe("r-member");
		// The Auditor role has its own invitation and is never offered here.
		expect(within(roleSelect).queryByText("Auditor")).toBeNull();
		fireEvent.change(screen.getByLabelText(m.TEAM_INVITE_LABEL), { target: { value: "new@example.com" } });
		fireEvent.change(roleSelect, { target: { value: "r-sec" } });
		fireEvent.click(screen.getByRole("button", { name: m.TEAM_INVITE_BUTTON }));
		await waitFor(() => expect(calls.some((c) => c.url === "/api/organisation/org-1/invite")).toBe(true));
		const sent = JSON.parse(String(calls.find((c) => c.url === "/api/organisation/org-1/invite")!.init!.body));
		expect(sent).toEqual({ emails: ["new@example.com"], roleId: "r-sec" });
		await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(m.TEAM_INVITED("new@example.com")));
	});

	it("changes a member's role", async () => {
		serve();
		render(<TeamManager organisationId="org-1" currentUserId="u-ryan" />);
		const select = (await screen.findByLabelText(m.TEAM_ROLE_FOR("demo@example.com"))) as HTMLSelectElement;
		expect(select.value).toBe("r-member");
		fireEvent.change(select, { target: { value: "r-admin" } });
		await waitFor(() => expect(calls.some((c) => c.url === "/api/organisation/members/u-demo/role")).toBe(true));
		expect(JSON.parse(String(calls.find((c) => c.url === "/api/organisation/members/u-demo/role")!.init!.body))).toEqual({ roleId: "r-admin" });
	});

	it("offers Owner only to an owner", async () => {
		serve({ meRole: "admin" });
		render(<TeamManager organisationId="org-1" currentUserId="u-ryan" />);
		const roleSelect = (await screen.findByLabelText(m.TEAM_INVITE_ROLE)) as HTMLSelectElement;
		expect(within(roleSelect).queryByText("Owner")).toBeNull();
		expect(within(roleSelect).getByText("Admin")).toBeTruthy();
	});

	it("shows pending invitations with the role they will join with", async () => {
		serve({ invites: [{ id: "inv-1", email: "later@example.com", invitedAt: "2026-10-25", roleId: "r-admin", role: "member" }] });
		render(<TeamManager organisationId="org-1" currentUserId="u-ryan" />);
		const row = (await screen.findAllByTestId("team-invite"))[0];
		expect(within(row).getByText("later@example.com")).toBeTruthy();
		expect(within(row).getByText("Admin")).toBeTruthy();
	});

	it("is read-only for somebody who cannot manage members", async () => {
		serve({ rolesStatus: 403, meRole: "member" });
		render(<TeamManager organisationId="org-1" currentUserId="u-ryan" />);
		expect(await screen.findByText(m.TEAM_READ_ONLY)).toBeTruthy();
		expect(screen.queryByLabelText(m.TEAM_INVITE_LABEL)).toBeNull();
		expect(screen.queryByLabelText(m.TEAM_ROLE_FOR("demo@example.com"))).toBeNull();
	});
});
