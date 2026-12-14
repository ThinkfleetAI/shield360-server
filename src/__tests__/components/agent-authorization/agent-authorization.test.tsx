/**
 * @jest-environment jsdom
 *
 * SHIELD: agent authorization — Security → Agent authorization: loading,
 * error with retry, empty, the agent list with owner, purpose, risk, review
 * and status, the kill switch for someone who may manage, and the read-only
 * state (no manage permission, or the demo with its "Read-only demo" hint).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import AgentAuthorization from "@/components/(playground)/agent-authorization/agent-authorization";
import { DemoProvider } from "@/components/(playground)/demo/demo-banner";
import getMessage from "@/constants/messages";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/agent-authorization" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const m = getMessage();

const agent = (patch: Record<string, unknown> = {}) => ({
	id: "ag1",
	name: "release-notes-writer",
	description: "",
	tokenRevoked: false,
	lastUsedAt: null,
	grants: 1,
	dataAuthorizations: 0,
	profile: {
		agentId: "ag1",
		ownerUserId: "u_owner",
		purpose: "Drafts release notes from merged pull requests.",
		riskTier: "low",
		models: [],
		destinations: [],
		dailySpendUsd: 5,
		monthlySpendUsd: 60,
		environments: ["production"],
		requireKnownDelegator: false,
		elevationAllowed: true,
		reviewIntervalDays: 90,
		lastReviewedAt: "2026-07-01T00:00:00.000Z",
		killedAt: null,
		killedByUserId: null,
		killReason: "",
		createdAt: "2026-06-01T00:00:00.000Z",
		updatedAt: "2026-06-01T00:00:00.000Z",
	},
	reviewDueAt: "2026-09-29T00:00:00.000Z",
	reviewOverdue: true,
	pendingElevations: 1,
	decisions7d: { allow: 3, deny: 1, needs_approval: 1 },
	...patch,
});

const overview = (patch: Record<string, unknown> = {}) => ({
	agents: [agent(), agent({ id: "ag2", name: "support-triage-bot", profile: null, reviewOverdue: false, pendingElevations: 0 })],
	summary: { agents: 2, enrolled: 1, overdue: 1, pending: 1, killed: 0, denied7d: 2 },
	people: { u_owner: { id: "u_owner", name: "Dana Owner", email: "dana@northwind.example" } },
	elevations: [],
	decisions: [],
	owners: [],
	services: [],
	userId: "u_admin",
	canManage: true,
	canReview: true,
	canApprove: true,
	...patch,
});

function respond(body: unknown, ok = true) {
	(global as any).fetch = jest.fn(async () => ({ ok, json: async () => body }));
}

async function renderPage(node = <AgentAuthorization />) {
	await act(async () => {
		render(node);
	});
}

it("shows loading, then the list with owners, purposes, review state and kill switches", async () => {
	let resolve: (v: unknown) => void = () => undefined;
	(global as any).fetch = jest.fn(() => new Promise((r) => (resolve = r)));
	render(<AgentAuthorization />);
	expect(screen.getByText(m.AGENT_AUTHZ_LOADING)).toBeTruthy();
	await act(async () => resolve({ ok: true, json: async () => ({ data: overview() }) }));
	expect(screen.getByText("release-notes-writer")).toBeTruthy();
	expect(screen.getByText("Dana Owner")).toBeTruthy();
	expect(screen.getByText(m.AGENT_AUTHZ_STATUS_OVERDUE)).toBeTruthy();
	expect(screen.getAllByText(m.AGENT_AUTHZ_STATUS_NOT_ENROLLED).length).toBeGreaterThan(0);
	expect(screen.getAllByRole("button", { name: m.AGENT_AUTHZ_KILL })).toHaveLength(2);
	expect(screen.queryByText(m.AGENT_AUTHZ_READ_ONLY)).toBeNull();
});

it("asks for a reason before pulling the kill switch", async () => {
	respond({ data: overview() });
	await renderPage();
	fireEvent.click(screen.getAllByRole("button", { name: m.AGENT_AUTHZ_KILL })[0]);
	expect(screen.getByRole("alertdialog")).toBeTruthy();
	const confirm = screen.getAllByRole("button", { name: m.AGENT_AUTHZ_KILL }).find((b) => b.closest("[role=alertdialog]"))!;
	expect(confirm).toHaveProperty("disabled", true);
});

it("is read-only without the manage permission: no kill switch, and says so", async () => {
	respond({ data: overview({ canManage: false, canReview: false, canApprove: false }) });
	await renderPage();
	expect(screen.getByText(m.AGENT_AUTHZ_READ_ONLY)).toBeTruthy();
	expect(screen.queryByRole("button", { name: m.AGENT_AUTHZ_KILL })).toBeNull();
});

it("disables every change in the read-only demo", async () => {
	respond({ data: overview() });
	await renderPage(
		<DemoProvider snapshot={{ signUpUrl: "https://example.test/sign-up" }}>
			<AgentAuthorization />
		</DemoProvider>
	);
	expect(screen.getByText(m.AGENT_AUTHZ_READ_ONLY)).toBeTruthy();
	for (const button of screen.getAllByRole("button", { name: m.AGENT_AUTHZ_KILL })) expect(button).toHaveProperty("disabled", true);
	expect(screen.getAllByTestId("demo-read-only").length).toBeGreaterThan(0);
});

it("shows the empty state", async () => {
	respond({ data: overview({ agents: [], summary: { agents: 0, enrolled: 0, overdue: 0, pending: 0, killed: 0, denied7d: 0 } }) });
	await renderPage();
	expect(screen.getByText(m.AGENT_AUTHZ_EMPTY)).toBeTruthy();
});

it("shows the error with a retry that loads again", async () => {
	respond({ err: "Database unavailable" }, false);
	await renderPage();
	expect(screen.getByRole("alert").textContent).toContain("Database unavailable");
	respond({ data: overview() });
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: m.AGENT_AUTHZ_RETRY }));
	});
	await waitFor(() => expect(screen.getByText("release-notes-writer")).toBeTruthy());
});

it("flags an agent whose owner left the organization, without naming them, and counts it", async () => {
	respond({ data: overview({ agents: [agent({ ownerOrphaned: true })], summary: { agents: 1, enrolled: 1, overdue: 1, orphaned: 1, pending: 1, killed: 0, denied7d: 2 } }) });
	await renderPage();
	expect(screen.getByText(m.AGENT_AUTHZ_FORMER_MEMBER)).toBeTruthy();
	expect(screen.queryByText("Dana Owner")).toBeNull();
	expect(screen.getByTitle(m.AGENT_AUTHZ_ORPHANED_HINT).textContent).toBe(m.AGENT_AUTHZ_STATUS_ORPHANED);
	expect(screen.getByText(`${m.AGENT_AUTHZ_SUMMARY_ORPHANED}: 1`)).toBeTruthy();
	expect(screen.getByRole("tab", { name: m.AGENT_AUTHZ_TAB_COVERAGE })).toBeTruthy();
});
