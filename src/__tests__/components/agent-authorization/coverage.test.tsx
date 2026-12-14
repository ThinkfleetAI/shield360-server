/**
 * @jest-environment jsdom
 *
 * SHIELD: agent identity coverage — Agent authorization → Coverage: loading,
 * error with retry, empty, a partial read, every agent with its source, owner
 * state, permissions ("not governed by the gateway" when it is not) and
 * flags, and the owner controls only for someone who may manage: reassign
 * for a gateway agent, assign for an inventory agent, enrol for an unenrolled
 * gateway agent.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Coverage from "@/components/(playground)/agent-authorization/coverage";
import getMessage from "@/constants/messages";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const m = getMessage();

const row = (patch: Record<string, unknown>) => ({
	agentId: null,
	permissions: { governed: false },
	lastSeen: "2026-10-13T00:00:00.000Z",
	overPrivilege: [],
	reviewOverdue: false,
	...patch,
});

const view = (patch: Record<string, unknown> = {}) => ({
	rows: [
		row({ key: "gateway:ag1", agentId: "ag1", name: "triage-bot", source: "gateway", owner: { state: "orphaned", userId: "u_gone", text: "" }, permissions: { governed: true, enrolled: true, grants: 2, dataAuthorizations: 0 }, overPrivilege: ["unused-grant"] }),
		row({ key: "gateway:ag2", agentId: "ag2", name: "loose-bot", source: "gateway", owner: { state: "none", userId: null, text: "" }, permissions: { governed: true, enrolled: false, grants: 1, dataAuthorizations: 0 } }),
		row({ key: "tool:claudecode", name: "Claude Code", source: "coding_agent", owner: { state: "unlinked", userId: null, text: "Platform team" } }),
		row({ key: "otel:support", name: "support-agent", source: "telemetry_agent", owner: { state: "active", userId: "u_dana", text: "Dana" } }),
	],
	summary: { agents: 4, owned: 2, ownerless: 1, orphaned: 1, unlinked: 1, overPrivileged: 1, reviewOverdue: 0, bySource: { gateway: 2, coding_agent: 1, telemetry_agent: 1, copilot: 0 } },
	people: { u_dana: { id: "u_dana", name: "Dana Active", email: "dana@northwind.example" } },
	unavailable: [],
	owners: [{ id: "u_dana", name: "Dana Active", email: "dana@northwind.example" }],
	canManage: true,
	...patch,
});

function respond(body: unknown, ok = true) {
	(global as any).fetch = jest.fn(async () => ({ ok, json: async () => body }));
}

/** The list for reads; `changed` for the change, after which the list is read again. */
function respondChange(list: unknown, changed: unknown) {
	(global as any).fetch = jest.fn(async (_path: string, init?: RequestInit) => ({ ok: true, json: async () => (init?.method ? { data: changed } : { data: list }) }));
}
const changeCall = () => (global as any).fetch.mock.calls.find((c: [string, RequestInit?]) => c[1]?.method);

async function renderCoverage(onOpenAgent = jest.fn()) {
	await act(async () => {
		render(<Coverage onOpenAgent={onOpenAgent} onChanged={jest.fn()} />);
	});
	return onOpenAgent;
}

it("shows loading, then every agent with its source, owner state, permissions and flags", async () => {
	let resolve: (v: unknown) => void = () => undefined;
	(global as any).fetch = jest.fn(() => new Promise((r) => (resolve = r)));
	await renderCoverage();
	expect(screen.getByText(m.AGENT_AUTHZ_COVERAGE_LOADING)).toBeTruthy();
	await act(async () => resolve({ ok: true, json: async () => ({ data: view() }) }));
	expect(screen.getByText("triage-bot")).toBeTruthy();
	expect(screen.getByText(m.AGENT_AUTHZ_FORMER_MEMBER)).toBeTruthy();
	expect(screen.getAllByText(m.AGENT_AUTHZ_OWNER_STATES.orphaned).length).toBeGreaterThan(0);
	expect(screen.getAllByText(m.AGENT_AUTHZ_OWNER_STATES.none).length).toBeGreaterThan(0);
	expect(screen.getByText("Platform team")).toBeTruthy();
	expect(screen.getAllByText("Dana Active", { selector: "span" })).toHaveLength(1);
	expect(screen.getAllByText(m.AGENT_AUTHZ_COVERAGE_NOT_GOVERNED)).toHaveLength(2);
	expect(screen.getByText(m.AGENT_AUTHZ_COVERAGE_GRANTS(2, 0))).toBeTruthy();
	expect(screen.getAllByText(m.AGENT_AUTHZ_FLAG_OVER_PRIVILEGED).length).toBeGreaterThan(0);
	expect(screen.getByText(m.AGENT_AUTHZ_COVERAGE_SOURCES.coding_agent)).toBeTruthy();
});

it("offers reassign, assign and enroll to someone who may manage, and sends the chosen member", async () => {
	respond({ data: view() });
	const onOpen = await renderCoverage();
	expect(screen.getAllByRole("button", { name: m.AGENT_AUTHZ_REASSIGN_OWNER })).toHaveLength(3);
	fireEvent.click(screen.getByRole("button", { name: m.AGENT_AUTHZ_ENROL_TO_OWN }));
	expect(onOpen).toHaveBeenCalledWith("ag2");
	respondChange(view(), { id: "ag1", ownerUserId: "u_dana" });
	fireEvent.change(screen.getAllByLabelText(m.AGENT_AUTHZ_REASSIGN_OWNER)[0], { target: { value: "u_dana" } });
	await act(async () => {
		fireEvent.click(screen.getAllByRole("button", { name: m.AGENT_AUTHZ_REASSIGN_OWNER })[0]);
	});
	const [path, init] = changeCall();
	expect(path).toBe("/api/agent-authorization/agents/ag1/owner");
	expect(init).toMatchObject({ method: "POST" });
	expect(JSON.parse(init.body)).toEqual({ ownerUserId: "u_dana" });
});

it("assigns an inventory agent's owner by its key", async () => {
	respond({ data: view({ rows: [row({ key: "tool:codex", name: "Codex", source: "coding_agent", owner: { state: "none", userId: null, text: "" } })] }) });
	await renderCoverage();
	respondChange(view({ rows: [] }), { key: "tool:codex", ownerUserId: "u_dana" });
	fireEvent.change(screen.getByLabelText(m.AGENT_AUTHZ_ASSIGN_OWNER), { target: { value: "u_dana" } });
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: m.AGENT_AUTHZ_ASSIGN_OWNER }));
	});
	const [path, init] = changeCall();
	expect(path).toBe("/api/agent-authorization/coverage");
	expect(init).toMatchObject({ method: "PUT" });
	expect(JSON.parse(init.body)).toEqual({ key: "tool:codex", ownerUserId: "u_dana" });
});

it("is read-only without the manage permission", async () => {
	respond({ data: view({ canManage: false, owners: [] }) });
	await renderCoverage();
	expect(screen.getByText("triage-bot")).toBeTruthy();
	expect(screen.queryByRole("button", { name: m.AGENT_AUTHZ_REASSIGN_OWNER })).toBeNull();
	expect(screen.queryByRole("button", { name: m.AGENT_AUTHZ_ENROL_TO_OWN })).toBeNull();
});

it("says when nothing is seen, and when a source could not be read", async () => {
	respond({ data: view({ rows: [], unavailable: ["inventory"], summary: { ...view().summary, agents: 0 } }) });
	await renderCoverage();
	expect(screen.getByText(m.AGENT_AUTHZ_COVERAGE_EMPTY)).toBeTruthy();
	expect(screen.getByText(m.AGENT_AUTHZ_COVERAGE_PARTIAL.inventory)).toBeTruthy();
});

it("shows the error with a retry that loads again", async () => {
	respond({ err: "Nope" }, false);
	await renderCoverage();
	expect(screen.getByRole("alert").textContent).toContain("Nope");
	respond({ data: view() });
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: m.AGENT_AUTHZ_RETRY }));
	});
	await waitFor(() => expect(screen.getByText("triage-bot")).toBeTruthy());
});
