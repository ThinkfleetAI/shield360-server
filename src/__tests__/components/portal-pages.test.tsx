/** @jest-environment jsdom */

// SHIELD: customer portal — the portal pages' states: loading, empty, failed
// (with retry), the docs-only downloads state, the registry-login states, the
// member's read-only team, and sign-in's two modes. Presentation only; the
// routes enforce everything (__tests__/app/api/portal/*).

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as m from "@/constants/messages/en";
import PortalOverview from "@/components/portal/overview";
import PortalDeployments from "@/components/portal/deployments";
import PortalDownloads from "@/components/portal/downloads";
import PortalTeam from "@/components/portal/team";
import { PortalSupportList, PortalTicketThread } from "@/components/portal/support";
import { SignInForm, RedeemForm } from "@/components/portal/auth-forms";
import { RequestAccessForm } from "@/components/portal/request-access";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn() } }));

type Answer = { status?: number; body: unknown } | "pending";
let answers: Record<string, Answer> = {};

const fetchMock = jest.fn(async (url: string) => {
	const path = String(url).split("?")[0];
	const answer = answers[path] ?? { status: 404, body: { err: "not found" } };
	if (answer === "pending") return new Promise(() => undefined);
	return {
		ok: (answer.status ?? 200) < 400,
		status: answer.status ?? 200,
		json: async () => answer.body,
	};
});

beforeEach(() => {
	answers = {};
	fetchMock.mockClear();
	(globalThis as unknown as { fetch: unknown }).fetch = fetchMock;
});

const ME = {
	user: { id: "pu1", email: "owner@acme.test", name: null, role: "owner" },
	customer: { id: "c1", name: "Acme", slug: "acme" },
	deploymentsUsed: 1,
	entitlement: {
		id: "e1",
		modules: [{ id: "compliance" }, { id: "finance", seats: 40 }],
		seats: 100,
		startsAt: "2026-01-01T00:00:00.000Z",
		endsAt: "2027-01-01T00:00:00.000Z",
		maxDeployments: 3,
		maxCollectors: 25,
		features: [],
		registryAccess: true,
		supersededAt: null,
		createdAt: "2026-01-01T00:00:00.000Z",
		status: "active",
		daysLeft: 78,
	},
};

describe("Overview", () => {
	it("shows loading, then the entitlement summary", async () => {
		answers["/api/portal/me"] = "pending";
		const { unmount } = render(<PortalOverview />);
		expect(screen.getByRole("status")).toHaveTextContent(m.PORTAL_LOADING);
		unmount();
		answers["/api/portal/me"] = { body: { data: ME } };
		render(<PortalOverview />);
		expect(await screen.findByText(m.PORTAL_OVERVIEW_TITLE("Acme"))).toBeInTheDocument();
		expect(screen.getByText(m.PORTAL_DEPLOYMENTS_USED(1, 3))).toBeInTheDocument();
		expect(screen.getByText(m.PORTAL_DAYS_LEFT(78))).toBeInTheDocument();
		expect(screen.getByText(m.PORTAL_STAT_COLLECTORS)).toBeInTheDocument();
		expect(screen.getByText("25")).toBeInTheDocument();
	});

	it("says there is no collector limit when the entitlement has none", async () => {
		answers["/api/portal/me"] = { body: { data: { ...ME, entitlement: { ...ME.entitlement, maxCollectors: null } } } };
		render(<PortalOverview />);
		expect(await screen.findByText(m.PORTAL_COLLECTORS_UNLIMITED)).toBeInTheDocument();
	});

	it("says so when there is no entitlement", async () => {
		answers["/api/portal/me"] = { body: { data: { ...ME, entitlement: null } } };
		render(<PortalOverview />);
		expect(await screen.findByText(m.PORTAL_ENTITLEMENT_NONE)).toBeInTheDocument();
	});

	it("shows the error with a retry that loads again", async () => {
		answers["/api/portal/me"] = { status: 500, body: { err: "Boom" } };
		render(<PortalOverview />);
		expect(await screen.findByRole("alert")).toHaveTextContent("Boom");
		answers["/api/portal/me"] = { body: { data: ME } };
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.PORTAL_RETRY }));
		});
		expect(await screen.findByText(m.PORTAL_OVERVIEW_TITLE("Acme"))).toBeInTheDocument();
	});
});

describe("Deployments", () => {
	it("shows the empty state and the register form", async () => {
		answers["/api/portal/deployments"] = { body: { data: [] } };
		render(<PortalDeployments />);
		expect(await screen.findByText(m.PORTAL_DEPLOYMENTS_EMPTY)).toBeInTheDocument();
		expect(screen.getByLabelText(m.PORTAL_DEPLOYMENT_ID_LABEL)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: m.PORTAL_DEPLOYMENT_REGISTER })).toBeDisabled();
	});

	it("shows a failed load", async () => {
		answers["/api/portal/deployments"] = { status: 500, body: { err: "Nope" } };
		render(<PortalDeployments />);
		expect(await screen.findByRole("alert")).toHaveTextContent("Nope");
	});
});

describe("Downloads", () => {
	it("shows the docs-only state and why a registry login is unavailable", async () => {
		answers["/api/portal/downloads"] = { body: { data: { state: "unavailable", registry: "r", repository: "x", registryLogin: "not_configured" } } };
		render(<PortalDownloads />);
		expect(await screen.findByText(m.PORTAL_RELEASES_UNAVAILABLE)).toBeInTheDocument();
		expect(screen.getByText(m.PORTAL_REGISTRY_STATE("not_configured"))).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: m.PORTAL_REGISTRY_GET })).toBeNull();
		expect(screen.getByRole("link", { name: m.PORTAL_DOCS_LINK })).toHaveAttribute("href", expect.stringContaining("docs.shield360.ai"));
	});

	it("lists releases with both variants' commands and offers a registry login", async () => {
		answers["/api/portal/downloads"] = {
			body: {
				data: {
					state: "ready",
					registry: "123456789012.dkr.ecr.us-east-2.amazonaws.com",
					repository: "shield360-selfhosted",
					registryLogin: "available",
					releases: [{ version: "2.1.0", aliases: ["stable"], platform: { tag: "2.1.0", pushedAt: null, sizeBytes: null }, allInOne: { tag: "2.1.0-allinone", pushedAt: null, sizeBytes: null } }],
				},
			},
		};
		render(<PortalDownloads />);
		expect(await screen.findByText(m.PORTAL_RELEASE_VERSION("2.1.0"))).toBeInTheDocument();
		expect(screen.getByText("docker pull 123456789012.dkr.ecr.us-east-2.amazonaws.com/shield360-selfhosted:2.1.0-allinone")).toBeInTheDocument();
		expect(screen.getByText("docker pull 123456789012.dkr.ecr.us-east-2.amazonaws.com/shield360-selfhosted:2.1.0")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: m.PORTAL_REGISTRY_GET })).toBeEnabled();
	});

	it("shows an empty release list", async () => {
		answers["/api/portal/downloads"] = { body: { data: { state: "ready", registry: "r", repository: "x", registryLogin: "no_registry_access", releases: [] } } };
		render(<PortalDownloads />);
		expect(await screen.findByText(m.PORTAL_RELEASES_EMPTY)).toBeInTheDocument();
		expect(screen.getByText(m.PORTAL_REGISTRY_STATE("no_registry_access"))).toBeInTheDocument();
	});
});

describe("Support", () => {
	it("shows the empty state and opens the new-ticket form", async () => {
		answers["/api/portal/tickets"] = { body: { data: [] } };
		answers["/api/portal/deployments"] = { body: { data: [] } };
		render(<PortalSupportList />);
		expect(await screen.findByText(m.PORTAL_TICKETS_EMPTY)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.PORTAL_TICKET_NEW }));
		expect(await screen.findByLabelText(m.PORTAL_TICKET_SUBJECT)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: m.PORTAL_TICKET_SUBMIT })).toBeDisabled();
	});

	it("shows a ticket's thread and a failed one", async () => {
		answers["/api/portal/tickets/t1"] = {
			body: {
				data: {
					id: "t1", number: 1001, subject: "Help", status: "waiting_on_customer", priority: "normal", category: "install", deploymentId: null, deploymentName: null,
					createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z", resolvedAt: null, createdBy: "owner@acme.test",
					messages: [{ id: "m1", authorType: "staff", authorName: m.PORTAL_SUPPORT_STAFF_NAME, body: "Try this.", createdAt: "2026-10-01T00:00:00.000Z" }],
				},
			},
		};
		const { unmount } = render(<PortalTicketThread ticketId="t1" />);
		expect(await screen.findByText("Try this.")).toBeInTheDocument();
		expect(screen.getByText(m.PORTAL_TICKET_STATUS("waiting_on_customer"))).toBeInTheDocument();
		unmount();
		answers["/api/portal/tickets/t2"] = { status: 404, body: { err: m.PORTAL_NOT_FOUND } };
		render(<PortalTicketThread ticketId="t2" />);
		expect(await screen.findByRole("alert")).toHaveTextContent(m.PORTAL_NOT_FOUND);
	});
});

describe("Team", () => {
	const people = [
		{ id: "pu1", email: "owner@acme.test", name: null, role: "owner", status: "active", lastLoginAt: null, createdAt: "2026-01-01T00:00:00.000Z" },
		{ id: "pu2", email: "member@acme.test", name: null, role: "member", status: "invited", lastLoginAt: null, createdAt: "2026-01-01T00:00:00.000Z" },
	];

	it("gives a member the list only", async () => {
		answers["/api/portal/team"] = { body: { data: people } };
		render(<PortalTeam owner={false} selfId="pu2" />);
		expect(await screen.findByText("owner@acme.test")).toBeInTheDocument();
		expect(screen.queryByText(m.PORTAL_TEAM_INVITE_TITLE)).toBeNull();
		expect(screen.queryByRole("button", { name: m.PORTAL_TEAM_DISABLE })).toBeNull();
	});

	it("gives an owner the invite form and controls for others, not themself", async () => {
		answers["/api/portal/team"] = { body: { data: people } };
		render(<PortalTeam owner selfId="pu1" />);
		expect(await screen.findByText(m.PORTAL_TEAM_INVITE_TITLE)).toBeInTheDocument();
		await waitFor(() => expect(screen.getAllByRole("button", { name: m.PORTAL_TEAM_DISABLE })).toHaveLength(1));
	});
});

describe("Signing in", () => {
	it("switches between password and an emailed link, and confirms a link was sent", async () => {
		answers["/api/portal/auth/magic-link"] = { body: { data: { sent: true } } };
		render(<SignInForm />);
		expect(screen.getByLabelText(m.PORTAL_PASSWORD_LABEL)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.PORTAL_USE_LINK }));
		expect(screen.queryByLabelText(m.PORTAL_PASSWORD_LABEL)).toBeNull();
		fireEvent.change(screen.getByLabelText(m.PORTAL_EMAIL_LABEL), { target: { value: "owner@acme.test" } });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.PORTAL_SEND_LINK }));
		});
		expect(await screen.findByText(m.PORTAL_LINK_SENT)).toBeInTheDocument();
	});

	it("shows the refusal on a failed sign-in", async () => {
		answers["/api/portal/auth/login"] = { status: 401, body: { err: m.PORTAL_SIGN_IN_FAILED } };
		render(<SignInForm />);
		fireEvent.change(screen.getByLabelText(m.PORTAL_EMAIL_LABEL), { target: { value: "owner@acme.test" } });
		fireEvent.change(screen.getByLabelText(m.PORTAL_PASSWORD_LABEL), { target: { value: "x".repeat(12) } });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.PORTAL_SIGN_IN_SUBMIT }));
		});
		expect(await screen.findByRole("alert")).toHaveTextContent(m.PORTAL_SIGN_IN_FAILED);
	});

	it("waits for a click before spending an emailed link, and handles a missing token", () => {
		render(<RedeemForm purpose="magic_link" token="abc" />);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: m.PORTAL_MAGIC_SUBMIT })).toBeEnabled();
	});

	it("shows an invalid-link state without a token", () => {
		render(<RedeemForm purpose="password_reset" token={null} />);
		expect(screen.getByRole("alert")).toHaveTextContent(m.PORTAL_LINK_INVALID);
	});
});

describe("Request access", () => {
	const fill = () => {
		fireEvent.change(screen.getByLabelText(m.PORTAL_NAME_LABEL), { target: { value: "Ada" } });
		fireEvent.change(screen.getByLabelText(m.PORTAL_REQUEST_WORK_EMAIL_LABEL), { target: { value: "ada@prospect.test" } });
		fireEvent.change(screen.getByLabelText(m.PORTAL_REQUEST_COMPANY_LABEL), { target: { value: "Prospect" } });
	};

	it("is linked from sign-in", () => {
		render(<SignInForm />);
		expect(screen.getByRole("link", { name: m.PORTAL_REQUEST_ACCESS_LINK })).toHaveAttribute("href", "/request-access");
	});

	it("keeps submit disabled until name, email and company are given", () => {
		render(<RequestAccessForm />);
		const submit = screen.getByRole("button", { name: m.PORTAL_REQUEST_SUBMIT });
		expect(submit).toBeDisabled();
		fill();
		expect(submit).toBeEnabled();
	});

	it("shows working, then the uniform thanks, and sends the honeypot field empty", async () => {
		answers["/api/portal/auth/request-access"] = "pending";
		render(<RequestAccessForm />);
		fill();
		fireEvent.click(screen.getByRole("button", { name: m.PORTAL_REQUEST_SUBMIT }));
		expect(await screen.findByRole("button", { name: m.PORTAL_WORKING })).toBeDisabled();
		const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(JSON.parse(String(init.body))).toEqual({ name: "Ada", email: "ada@prospect.test", company: "Prospect", message: "", website: "" });
	});

	it("shows the thanks once sent", async () => {
		answers["/api/portal/auth/request-access"] = { body: { data: { received: true } } };
		render(<RequestAccessForm />);
		fill();
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.PORTAL_REQUEST_SUBMIT }));
		});
		expect(await screen.findByText(m.PORTAL_REQUEST_THANKS)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: m.PORTAL_REQUEST_SUBMIT })).toBeNull();
	});

	it("shows a validation error from the server and keeps the form", async () => {
		answers["/api/portal/auth/request-access"] = { status: 400, body: { err: m.PORTAL_INVALID_EMAIL } };
		render(<RequestAccessForm />);
		fill();
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.PORTAL_REQUEST_SUBMIT }));
		});
		expect(await screen.findByRole("alert")).toHaveTextContent(m.PORTAL_INVALID_EMAIL);
		expect(screen.getByRole("button", { name: m.PORTAL_REQUEST_SUBMIT })).toBeEnabled();
	});

	it("hides the honeypot from people and the tab order", () => {
		render(<RequestAccessForm />);
		const trap = document.getElementById("portal-request-website") as HTMLInputElement;
		expect(trap.tabIndex).toBe(-1);
		expect(trap.closest("[aria-hidden=true]")).not.toBeNull();
	});
});
