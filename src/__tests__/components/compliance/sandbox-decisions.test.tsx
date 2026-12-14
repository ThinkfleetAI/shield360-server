/**
 * @jest-environment jsdom
 *
 * SHIELD: NVIDIA OpenShell — Detections → Sandbox decisions: the counts, the
 * decisions with what they were about, a sandbox filter, and the empty,
 * forbidden and error states.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import SandboxDecisions, { decisionSubject } from "@/components/(playground)/compliance/sandbox-decisions";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import type { OpenShellDecisionRow } from "@/lib/platform/openshell/queries";

const m = getMessage();
const FILTER = { timeLimit: { start: "2026-10-23T00:00:00.000Z", end: "2026-10-24T00:00:00.000Z" } };
const row = (over: Partial<OpenShellDecisionRow>): OpenShellDecisionRow => ({
	time: "2026-10-23 19:29:51.563000000",
	spanName: "openshell.http",
	cls: "http",
	decision: "deny",
	severity: "medium",
	reason: "",
	destinationHost: "api.github.com",
	destinationPort: 443,
	httpMethod: "POST",
	httpPath: "",
	executable: "/usr/bin/curl",
	agent: "claude",
	policyRule: "github_readonly",
	policyEngine: "l7",
	policyHash: "",
	policyChanged: false,
	sandboxId: "6b285808-0c37-403b-afc2-aebbf29481a0",
	sandboxName: "agent1",
	hostName: "dev-laptop",
	version: "0.1.5",
	ocsfVersion: "1.8.0",
	...over,
});
const ROWS = [
	row({}),
	row({ spanName: "openshell.network", cls: "network", decision: "deny", destinationHost: "httpbin.org", httpMethod: "", policyRule: "", policyEngine: "", reason: "transparent_tcp_policy_denied" }),
	row({ spanName: "openshell.config", cls: "config", decision: "", destinationHost: "", destinationPort: 0, httpMethod: "", executable: "", policyRule: "", policyEngine: "", policyHash: "c6cf5c5e97b5fe52", policyChanged: true }),
];
const SUMMARY = { total: 30, allowed: 18, denied: 10, policyChanges: 1, sandboxes: 1, topDenied: [{ destination: "httpbin.org:443", count: 3 }] };

let reply: (url: string) => { status: number; body: unknown };

beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getFilterDetails) return FILTER;
		return undefined;
	});
	reply = () => ({ status: 200, body: { data: { rows: ROWS, summary: SUMMARY } } });
	global.fetch = jest.fn(async (url: string) => {
		const r = reply(String(url));
		return { ok: r.status < 400, status: r.status, json: async () => r.body, headers: new Headers() } as Response;
	}) as unknown as typeof fetch;
});

const calls = () => (global.fetch as jest.Mock).mock.calls.map(([u]) => String(u));

it("shows the counts and each decision with what it was about", async () => {
	render(<SandboxDecisions />);
	await waitFor(() => expect(screen.getByText("POST api.github.com:443")).toBeInTheDocument());
	expect(screen.getByText(m.OPENSHELL_TILE_POLICY_CHANGES)).toBeInTheDocument();
	expect(screen.getByText("10")).toBeInTheDocument();
	expect(screen.getAllByText("httpbin.org:443").length).toBeGreaterThan(0);
	// The Denied tile and the two denied rows.
	expect(screen.getAllByText(m.OPENSHELL_DECISION_LABELS.deny).length).toBe(3);
	expect(screen.getByText(m.OPENSHELL_SUBJECT_POLICY_CHANGED("c6cf5c5e97b5"))).toBeInTheDocument();
	expect(screen.getByText(/transparent_tcp_policy_denied/)).toBeInTheDocument();
	expect(screen.getAllByText(m.OPENSHELL_AGENT("claude")).length).toBeGreaterThan(0);
	expect(calls()[0]).toContain("/api/openshell/decisions?start=2026-10-23T00%3A00%3A00.000Z");
	expect(screen.getByText(m.OPENSHELL_PRIVACY_NOTE)).toBeInTheDocument();
});

it("filters to a sandbox when one is chosen", async () => {
	render(<SandboxDecisions />);
	await waitFor(() => expect(screen.getAllByText("agent1").length).toBeGreaterThan(0));
	fireEvent.click(screen.getAllByText("agent1")[0]);
	await waitFor(() => expect(calls().some((u) => u.includes("sandbox=agent1"))).toBe(true));
});

it("says how to start when there is nothing yet", async () => {
	reply = () => ({ status: 200, body: { data: { rows: [], summary: { ...SUMMARY, total: 0, denied: 0, allowed: 0, topDenied: [] } } } });
	render(<SandboxDecisions />);
	await waitFor(() => expect(screen.getByText(m.OPENSHELL_EMPTY_TITLE)).toBeInTheDocument());
	expect(screen.getByText(m.OPENSHELL_EMPTY_BODY)).toBeInTheDocument();
});

it("says when the role cannot read it, and offers a retry on failure", async () => {
	reply = () => ({ status: 403, body: {} });
	const { unmount } = render(<SandboxDecisions />);
	await waitFor(() => expect(screen.getByText(m.OPENSHELL_FORBIDDEN)).toBeInTheDocument());
	unmount();
	reply = () => ({ status: 500, body: {} });
	render(<SandboxDecisions />);
	await waitFor(() => expect(screen.getByText(m.OPENSHELL_DECISIONS_LOAD_FAILED)).toBeInTheDocument());
	reply = () => ({ status: 200, body: { data: { rows: ROWS, summary: SUMMARY } } });
	fireEvent.click(screen.getByText(m.OPENSHELL_RETRY));
	await waitFor(() => expect(screen.getByText("POST api.github.com:443")).toBeInTheDocument());
});

it("still loads, and offers a retry, when the database ping failed", async () => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "failure";
		if (selector === getFilterDetails) return FILTER;
		return undefined;
	});
	reply = () => ({ status: 500, body: {} });
	render(<SandboxDecisions />);
	await waitFor(() => expect(screen.getByText(m.OPENSHELL_DECISIONS_LOAD_FAILED)).toBeInTheDocument());
	reply = () => ({ status: 200, body: { data: { rows: ROWS, summary: SUMMARY } } });
	fireEvent.click(screen.getByRole("button", { name: m.OPENSHELL_RETRY }));
	await waitFor(() => expect(screen.getByText("POST api.github.com:443")).toBeInTheDocument());
});

it("waits while the database ping is pending", async () => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "pending";
		if (selector === getFilterDetails) return FILTER;
		return undefined;
	});
	render(<SandboxDecisions />);
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(global.fetch).not.toHaveBeenCalled();
});

it("names a process launch and shows a path only when one was kept", () => {
	expect(decisionSubject(row({ cls: "process", executable: "claude", destinationHost: "" }))).toBe(m.OPENSHELL_SUBJECT_PROCESS("claude"));
	expect(decisionSubject(row({ httpPath: "/repos/x/y/issues" }))).toBe("POST api.github.com:443/repos/x/y/issues");
});
