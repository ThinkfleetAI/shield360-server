/**
 * @jest-environment jsdom
 *
 * SHIELD: customer portal — Settings → Super admin → Portal customers →
 * Access requests: loading, forbidden, failed (with retry) and empty states;
 * approving pre-fills a new customer from the request or picks an existing
 * one; the invite link shows when email is not set up; declining asks first.
 * Presentation only: the routes enforce everything
 * (__tests__/app/api/portal/access-requests.test.ts).
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import PortalAccessRequests, { suggestSlug } from "@/components/(playground)/settings/super-admin/portal-access-requests";
import * as m from "@/constants/messages/en";
import type { PortalAccessRequestView } from "@/lib/portal/types";

type Reply = { status: number; body: unknown } | "pending";
let routes: Record<string, Reply> = {};
const calls: { url: string; init?: RequestInit }[] = [];

const REQUEST: PortalAccessRequestView = {
	id: "ar1",
	name: "Ada Lovelace",
	email: "ada@prospect.test",
	company: "Prospect Ltd.",
	message: "Evaluating for 200 people.",
	status: "pending",
	customerId: null,
	decidedAt: null,
	createdAt: "2026-10-15T09:00:00.000Z",
};
const CUSTOMERS = [{ id: "c1", name: "Acme", slug: "acme" }];

beforeEach(() => {
	routes = {
		"/api/admin/portal/access-requests?status=pending": { status: 200, body: { data: [REQUEST] } },
		"/api/admin/portal/customers": { status: 200, body: { data: CUSTOMERS } },
	};
	calls.length = 0;
	(globalThis as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url, init });
		const reply = routes[url] ?? { status: 404, body: { err: "not found" } };
		if (reply === "pending") return new Promise(() => undefined);
		return { ok: reply.status < 400, status: reply.status, json: async () => reply.body };
	});
});

describe("Access requests", () => {
	it("shows loading", () => {
		routes["/api/admin/portal/access-requests?status=pending"] = "pending";
		render(<PortalAccessRequests />);
		expect(screen.getByText(m.ALERTS_LOADING)).toBeInTheDocument();
	});

	it("shows forbidden for a non-platform administrator", async () => {
		routes["/api/admin/portal/access-requests?status=pending"] = { status: 403, body: { err: m.LICENSE_ISSUER_PLATFORM_ADMIN_ONLY } };
		render(<PortalAccessRequests />);
		expect(await screen.findByText(m.LICENSE_ISSUER_PLATFORM_ADMIN_ONLY)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: m.PORTAL_ADMIN_REQUEST_APPROVE })).toBeNull();
	});

	it("shows a failure with a retry, then the empty state", async () => {
		routes["/api/admin/portal/access-requests?status=pending"] = { status: 500, body: { err: "Boom" } };
		render(<PortalAccessRequests />);
		expect(await screen.findByText("Boom")).toBeInTheDocument();
		routes["/api/admin/portal/access-requests?status=pending"] = { status: 200, body: { data: [] } };
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: /try again|retry/i }));
		});
		expect(await screen.findByText(m.PORTAL_ADMIN_REQUESTS_EMPTY)).toBeInTheDocument();
	});

	it("lists a request and switches to all requests", async () => {
		routes["/api/admin/portal/access-requests?status=all"] = { status: 200, body: { data: [{ ...REQUEST, id: "ar2", status: "declined" }] } };
		render(<PortalAccessRequests />);
		expect(await screen.findByText(REQUEST.message as string)).toBeInTheDocument();
		fireEvent.change(screen.getByLabelText(m.PORTAL_ADMIN_STATUS), { target: { value: "all" } });
		expect(await screen.findByText(new RegExp(m.PORTAL_ADMIN_REQUEST_STATUS("declined")))).toBeInTheDocument();
		// A decided request has no actions.
		expect(screen.queryByRole("button", { name: m.PORTAL_ADMIN_REQUEST_APPROVE })).toBeNull();
	});

	it("pre-fills a new customer from the request and approves it", async () => {
		const onChanged = jest.fn();
		routes["/api/admin/portal/access-requests/ar1"] = { status: 200, body: { data: { request: { ...REQUEST, status: "approved" }, emailed: true } } };
		render(<PortalAccessRequests onChanged={onChanged} />);
		fireEvent.click(await screen.findByRole("button", { name: m.PORTAL_ADMIN_REQUEST_APPROVE }));
		expect(screen.getByLabelText(m.PORTAL_ADMIN_CUSTOMER_NAME)).toHaveValue("Prospect Ltd.");
		expect(screen.getByLabelText(m.PORTAL_ADMIN_CUSTOMER_SLUG)).toHaveValue("prospect-ltd");
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.PORTAL_ADMIN_REQUEST_APPROVE_SUBMIT }));
		});
		const post = calls.find((call) => call.url === "/api/admin/portal/access-requests/ar1");
		expect(JSON.parse(String(post?.init?.body))).toEqual({ action: "approve", role: "owner", newCustomer: { name: "Prospect Ltd.", slug: "prospect-ltd" } });
		await waitFor(() => expect(onChanged).toHaveBeenCalled());
	});

	it("approves into an existing customer chosen from the list, and shows the invite link when it was not emailed", async () => {
		routes["/api/admin/portal/access-requests/ar1"] = { status: 200, body: { data: { request: { ...REQUEST, status: "approved" }, emailed: false, inviteLink: "https://portal.test/accept-invite?token=t" } } };
		render(<PortalAccessRequests />);
		fireEvent.click(await screen.findByRole("button", { name: m.PORTAL_ADMIN_REQUEST_APPROVE }));
		fireEvent.click(screen.getByLabelText(m.PORTAL_ADMIN_REQUEST_TARGET_EXISTING));
		const submit = screen.getByRole("button", { name: m.PORTAL_ADMIN_REQUEST_APPROVE_SUBMIT });
		expect(submit).toBeDisabled();
		fireEvent.change(screen.getByLabelText(m.PORTAL_ADMIN_CUSTOMER), { target: { value: "c1" } });
		fireEvent.change(screen.getByLabelText(m.PORTAL_TEAM_ROLE), { target: { value: "member" } });
		await act(async () => {
			fireEvent.click(submit);
		});
		const post = calls.find((call) => call.url === "/api/admin/portal/access-requests/ar1");
		expect(JSON.parse(String(post?.init?.body))).toEqual({ action: "approve", role: "member", customerId: "c1" });
		expect(await screen.findByLabelText(m.PORTAL_ADMIN_INVITE_LINK)).toHaveValue("https://portal.test/accept-invite?token=t");
	});

	it("says when there are no customers to add to", async () => {
		routes["/api/admin/portal/customers"] = { status: 200, body: { data: [] } };
		render(<PortalAccessRequests />);
		fireEvent.click(await screen.findByRole("button", { name: m.PORTAL_ADMIN_REQUEST_APPROVE }));
		fireEvent.click(screen.getByLabelText(m.PORTAL_ADMIN_REQUEST_TARGET_EXISTING));
		expect(screen.getByText(m.PORTAL_ADMIN_REQUEST_NO_CUSTOMERS)).toBeInTheDocument();
	});

	it("asks before declining, and does nothing when canceled", async () => {
		routes["/api/admin/portal/access-requests/ar1"] = { status: 200, body: { data: { request: { ...REQUEST, status: "declined" } } } };
		const confirm = jest.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
		render(<PortalAccessRequests />);
		fireEvent.click(await screen.findByRole("button", { name: m.PORTAL_ADMIN_REQUEST_DECLINE }));
		expect(calls.some((call) => call.url === "/api/admin/portal/access-requests/ar1")).toBe(false);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.PORTAL_ADMIN_REQUEST_DECLINE }));
		});
		expect(confirm).toHaveBeenCalledWith(m.PORTAL_ADMIN_REQUEST_DECLINE_CONFIRM("Ada Lovelace"));
		const post = calls.find((call) => call.url === "/api/admin/portal/access-requests/ar1");
		expect(JSON.parse(String(post?.init?.body))).toEqual({ action: "decline" });
		confirm.mockRestore();
	});

	it("suggests a customer id from the company name", () => {
		expect(suggestSlug("Acme, Inc.")).toBe("acme-inc");
		expect(suggestSlug("  Café Société  ")).toBe("cafe-societe");
		expect(suggestSlug("x".repeat(80))).toHaveLength(63);
	});
});
