/**
 * @jest-environment jsdom
 *
 * SHIELD: inbound agents — Agent authorization → Inbound agents: loading,
 * error with retry, the empty state, the policy editor disabled without the
 * manage permission and saving with it, operators seen, the decision log, the
 * export only for someone who may export, and the setup snippet.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import InboundAgents from "@/components/(playground)/agent-authorization/inbound-agents";
import getMessage from "@/constants/messages";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/components/(playground)/demo/demo-read-only", () => ({ useDemoReadOnly: () => false }));

const m = getMessage();
const POLICY = { mode: "observe", requireAgent: false, operators: [], requireOnBehalfOf: false, online: false, minAssurance: "none" };

const overview = (patch: Record<string, unknown> = {}) => ({
	policy: POLICY,
	updatedAt: null,
	summary: { total: 0, verified: 0, absent: 0, invalid: 0, denied: 0, blocked: 0 },
	operators: [],
	summaryDays: 30,
	retentionDays: 400,
	canManage: false,
	canExport: false,
	...patch,
});
const emptyLog = { records: [], total: 0, page: 1, pageSize: 25, operators: [], agents: [], canExport: false };

function serve(over: unknown, log: unknown = emptyLog, failOverview = false) {
	(global as any).fetch = jest.fn(async (path: string, init?: RequestInit) => {
		if (path.startsWith("/api/inbound-agents/log")) return { ok: true, json: async () => ({ data: log }) };
		if (init?.method === "PUT") return { ok: true, json: async () => ({ data: { policy: JSON.parse(String(init.body)) } }) };
		return failOverview ? { ok: false, json: async () => ({ err: "Nope" }) } : { ok: true, json: async () => ({ data: over }) };
	});
}

async function renderIt() {
	await act(async () => {
		render(<InboundAgents />);
	});
}

it("shows an error with retry", async () => {
	serve(null, emptyLog, true);
	await renderIt();
	expect(screen.getByRole("alert").textContent).toContain("Nope");
	serve(overview());
	await act(async () => fireEvent.click(screen.getByText(m.AGENT_AUTHZ_RETRY)));
	await waitFor(() => expect(screen.getByText(m.INBOUND_AGENTS_EMPTY)).toBeTruthy());
});

it("shows the empty state, a read-only policy and the setup snippet", async () => {
	serve(overview());
	await renderIt();
	expect(screen.getByText(m.INBOUND_AGENTS_EMPTY)).toBeTruthy();
	expect(screen.getByText(m.INBOUND_AGENTS_READ_ONLY)).toBeTruthy();
	expect((screen.getByText(m.INBOUND_AGENTS_SAVE) as HTMLButtonElement).closest("button")!.disabled).toBe(true);
	await waitFor(() => expect(screen.getByText(m.INBOUND_AGENTS_LOG_EMPTY)).toBeTruthy());
	expect(screen.getByText(/agentVerifier/).textContent).toContain("policyFrom");
	expect(screen.queryByText(m.INBOUND_AGENTS_EXPORT_CSV)).toBeNull();
});

it("saves the policy for someone who may manage", async () => {
	serve(overview({ canManage: true }));
	await renderIt();
	fireEvent.change(screen.getByDisplayValue(m.INBOUND_AGENTS_MODE_LABELS.observe), { target: { value: "enforce" } });
	fireEvent.change(screen.getByDisplayValue(m.INBOUND_AGENTS_MIN_ASSURANCE_LABELS.none), { target: { value: "named" } });
	expect(screen.getByText(m.INBOUND_AGENTS_ASSURANCE_HINTS.delegated, { exact: false })).toBeTruthy();
	fireEvent.change(document.querySelector("textarea")!, { target: { value: "acme.com\norg_1" } });
	await act(async () => fireEvent.click(screen.getByText(m.INBOUND_AGENTS_SAVE)));
	const put = (global as any).fetch.mock.calls.find((c: [string, RequestInit?]) => c[1]?.method === "PUT");
	expect(put[0]).toBe("/api/inbound-agents");
	expect(JSON.parse(put[1].body)).toEqual({ ...POLICY, mode: "enforce", operators: ["acme.com", "org_1"], minAssurance: "named" });
});

it("lists operators seen and the log, with export for someone who may export", async () => {
	const record = {
		id: "d1",
		checkedAt: "2026-10-27T10:00:00.000Z",
		status: "verified",
		decision: "deny",
		blocked: true,
		reason: "operator_not_allowed",
		agentId: "a1",
		agentName: "Booking agent",
		operatorId: "org_other",
		operatorName: "Other Co",
		operatorDomain: "other.example",
		onBehalfOfId: "Zm9vYmFy",
		onBehalfOfDomain: "other.example",
		assurance: "delegated",
		mandateId: "mandate_1",
		mandateExpiresAt: null,
		agentStatus: "enrolled",
		agentEnvironment: "production",
		agentRisk: "high",
		agentOwnerDomain: "",
		agentReviewedAt: null,
		agentEnrolledAt: null,
		scopes: ["jobs.read"],
		issuer: "https://app.shield360.ai",
		passportId: "p1",
		expiresAt: null,
		route: "/v1/jobs",
		method: "GET",
		receiver: "api.servflo.ai",
	};
	serve(
		overview({
			policy: { ...POLICY, operators: ["acme.com"] },
			summary: { total: 1, verified: 1, absent: 0, invalid: 0, denied: 1, blocked: 1 },
			operators: [{ id: "org_other", name: "Other Co", domain: "other.example", checks: 1, denied: 1, assurance: { delegated: 1, named: 0, unverified: 0 }, lastSeenAt: "2026-10-27T10:00:00.000Z" }],
			canExport: true,
		}),
		{ ...emptyLog, records: [record], total: 1, operators: [{ id: "org_other", name: "Other Co" }], agents: [{ id: "a1", name: "Booking agent" }], canExport: true }
	);
	await renderIt();
	expect(screen.getByText(m.INBOUND_AGENTS_NOT_ALLOWED)).toBeTruthy();
	await waitFor(() => expect(screen.getByText("Booking agent", { selector: "td" })).toBeTruthy());
	expect(screen.getByText("operator_not_allowed")).toBeTruthy();
	expect(screen.getByText(m.INBOUND_AGENTS_ASSURANCE_LABELS.delegated, { selector: "span[title]" })).toBeTruthy();
	expect(screen.getByText(m.INBOUND_AGENTS_MANDATE("mandate_1", ""))).toBeTruthy();
	expect(screen.getByText(m.INBOUND_AGENTS_ASSURANCE_COUNTS(1, 0, 0))).toBeTruthy();
	expect((screen.getByText(m.INBOUND_AGENTS_EXPORT_CSV).closest("a") as HTMLAnchorElement).getAttribute("href")).toContain("/api/inbound-agents/log/export?format=csv");
});
