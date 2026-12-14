/**
 * @jest-environment jsdom
 *
 * SHIELD: workspace detail drawers — a name that used to link into another
 * workspace's page opens a read-only side panel on the same page instead:
 * it reads only its narrow route, shows the loading, refused, missing and
 * error states, and shows the fields its workspace is entitled to. The page
 * gate refuses a page outside the person's workspaces without an upsell.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import RuleDetailLink from "@/components/(playground)/workspaces/drawers/rule-detail";
import { LinkedFindingLink, SourceCaseLink } from "@/components/(playground)/workspaces/drawers/governance-records";
import { SessionCostSheet, TraceCostLink } from "@/components/(playground)/workspaces/drawers/finance-records";
import { ProblemDetailSheet } from "@/components/(playground)/workspaces/drawers/engineering-records";
import { EnterpriseFeatureAccessProvider, EnterpriseFeatureRouteGate } from "@/components/enterprise-feature-access-provider";
import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";

const mockPath = { value: "/context/c1" };
jest.mock("next/navigation", () => ({ usePathname: () => mockPath.value, useRouter: () => ({ push: jest.fn() }) }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

type Reply = { status: number; body: unknown };
const mockFetch = jest.fn<Promise<Response>, [string, RequestInit?]>();
const reply = ({ status, body }: Reply) => mockFetch.mockResolvedValueOnce({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);

beforeEach(() => {
	mockFetch.mockReset();
	(global as any).fetch = mockFetch;
});

const urls = () => mockFetch.mock.calls.map(([url]) => url);

describe("Engineering's rule panel", () => {
	it("reads nothing until opened, then shows the rule and its conditions read-only", async () => {
		reply({
			status: 200,
			body: {
				id: "r1",
				name: "Block card numbers",
				description: "Stops card numbers reaching a model",
				status: "ACTIVE",
				group_operator: "AND",
				updated_at: "2026-11-10T10:00:00Z",
				condition_groups: [{ id: "g1", condition_operator: "OR", conditions: [{ id: "c1", field: "gen_ai.request.model", operator: "equals", value: "gpt-4o" }] }],
			},
		});
		render(<RuleDetailLink ruleId="r1" name="Block card numbers" />);
		expect(mockFetch).not.toHaveBeenCalled();
		expect(screen.queryByRole("link")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Block card numbers" }));
		await screen.findByText("Stops card numbers reaching a model");
		expect(urls()).toEqual(["/api/rule-engine/rules/r1"]);
		expect(screen.getByText("gen_ai.request.model equals gpt-4o")).toBeTruthy();
		expect(screen.queryByRole("button", { name: /save|delete|edit/i })).toBeNull();
	});

	it("says so when the person's access does not include the rule", async () => {
		reply({ status: 403, body: { err: "no" } });
		render(<RuleDetailLink ruleId="r1" name="R" />);
		fireEvent.click(screen.getByRole("button", { name: "R" }));
		await screen.findByText("Your access does not include this detail.");
	});

	it("offers a retry when the read fails, and reads again", async () => {
		reply({ status: 500, body: {} });
		reply({ status: 404, body: {} });
		render(<RuleDetailLink ruleId="r1" name="R" />);
		fireEvent.click(screen.getByRole("button", { name: "R" }));
		await screen.findByText("The detail could not be loaded.");
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		});
		await screen.findByText("This record is no longer there.");
		expect(urls()).toEqual(["/api/rule-engine/rules/r1", "/api/rule-engine/rules/r1"]);
	});
});

describe("the case and finding panels", () => {
	it("Compliance reads a finding's case through the finding, and shows its state", async () => {
		reply({ status: 200, body: { data: { id: "ca1", title: "Repeated blocks", severity: "high", status: "escalated", source: "manual", slaDueAt: "2026-11-20T00:00:00Z", breached: true, evidenceCount: 3, createdAt: "2026-11-10T00:00:00Z", closedAt: null } } });
		render(<SourceCaseLink findingId="cofinding1">Security case</SourceCaseLink>);
		fireEvent.click(screen.getByRole("button", { name: "Security case" }));
		await screen.findByText("Repeated blocks");
		expect(urls()).toEqual(["/api/governance/findings/cofinding1/source-case"]);
		expect(screen.getByText("Escalated")).toBeTruthy();
		expect(screen.getAllByText("Past its due date").length).toBeGreaterThan(0);
	});

	it("Security reads a case's finding through the case", async () => {
		reply({ status: 200, body: { data: { id: "f1", title: "Sensitive data to AI", severity: "high", status: "open", source: "security_case", framework: "iso42001", controlIds: ["A.6.2.6", "A.8.2"], dueDate: "2026-12-01", actionDoneAt: null, createdAt: "2026-11-10T00:00:00Z", closedAt: null } } });
		render(<LinkedFindingLink caseId="cacase1">Linked finding</LinkedFindingLink>);
		fireEvent.click(screen.getByRole("button", { name: "Linked finding" }));
		await screen.findByText("Sensitive data to AI");
		expect(urls()).toEqual(["/api/cases/cacase1/finding"]);
		expect(screen.getByText("A.6.2.6, A.8.2")).toBeTruthy();
	});
});

describe("Finance's panels", () => {
	it("shows a session's cost and who paid, from the digest", async () => {
		reply({
			status: 200,
			body: {
				data: { session_id: "s1", tool: "claude-code", model: "claude-sonnet", duration_ms: 3_600_000, input_tokens: 12000, output_tokens: 3000, cache_read_tokens: 50000, cost_usd: 4.2, repo_url: "github.com/acme/api", branch: "main", lines_added: 120, lines_removed: 10, commit_count: 2, pr_count: 1 },
				coverage: { apiEquivalentUsd: 4.2, priceBasis: "exact", coverage: "subscription", chargedUsd: 0, subscription: { id: "sub", name: "Claude Team", plan: "team", seatUser: "jane" }, billingMode: "subscription", billingPlan: "team", overageEnabled: false, seatUser: "jane" },
			},
		});
		render(<SessionCostSheet sessionId="s1" label="Nov 17, 10:00" open onOpenChange={() => undefined} />);
		await screen.findByText("$4.20");
		// SHIELD: drill-down (F2) — the digest, and the session's usage lines beside it.
		expect(urls()).toEqual(["/api/coding-agents/sessions/s1/digest", "/api/coding-agents/sessions/s1/usage"]);
		expect(screen.getByText("A subscription seat")).toBeTruthy();
		expect(screen.getByText("Claude Team · team")).toBeTruthy();
		expect(screen.getByText("$0.00")).toBeTruthy();
	});

	it("reads a cost-of-code example's cost with its trace and span ids bound in the query", async () => {
		reply({ status: 200, body: { data: { traceId: "t", service: "api", entry: "POST /chat", example: null, startedAt: null, durationMs: 0, calls: 2, cost: 0.5, inputTokens: 10, outputTokens: 5, models: [{ model: "gpt-4o", calls: 2, cost: 0.5, inputTokens: 10, outputTokens: 5 }] } } });
		render(
			<TraceCostLink traceId="0123456789abcdef0123456789abcdef" spanId="0123456789abcdef" label="Example 1">
				Example 1
			</TraceCostLink>
		);
		fireEvent.click(screen.getByRole("button", { name: "Example 1" }));
		await screen.findByText("POST /chat");
		expect(urls()).toEqual(["/api/costs/code/trace?traceId=0123456789abcdef0123456789abcdef&spanId=0123456789abcdef"]);
		expect(screen.getByText("gpt-4o")).toBeTruthy();
	});
});

describe("Security's problem panel", () => {
	it("reads the problem by id", async () => {
		reply({ status: 200, body: { data: { id: "p1", title: "Errors on checkout", status: "open", severity: "critical", rootLabel: "checkout", rootCause: null, startedAt: "2026-11-17T10:00:00Z", lastSignalAt: "2026-11-17T10:05:00Z", closedAt: null, affectedServices: 2, failedRequests: 40, signalCount: 3, incident: null, summary: null } } });
		render(<ProblemDetailSheet id="p1" label="Errors on checkout" open onOpenChange={() => undefined} />);
		await screen.findByText("Critical");
		expect(urls()).toEqual(["/api/telemetry/problems/p1"]);
	});
});

describe("the page gate", () => {
	const snapshot = (modules: Partial<ModuleAccessSnapshot>) => ({
		accounts: [],
		selectedAccountId: "",
		accessByAccountId: {},
		modules: { enforced: true, granted: ["observability", "developer", "security"], channel: "hosted", auditor: false, grants: [], discover: [], seatWarnings: [], ...modules } as ModuleAccessSnapshot,
	});

	it("refuses Security's logs to an Engineering-only role whose plan holds Security, without an upsell", async () => {
		mockPath.value = "/security/logs";
		render(
			<EnterpriseFeatureAccessProvider snapshot={snapshot({ workspaces: ["engineering"] })}>
				<EnterpriseFeatureRouteGate>
					<p>page</p>
				</EnterpriseFeatureRouteGate>
			</EnterpriseFeatureAccessProvider>
		);
		expect(screen.queryByText("page")).toBeNull();
		expect(screen.getByTestId("workspace-refused")).toBeTruthy();
		expect(screen.queryByRole("link", { name: /billing|upgrade/i })).toBeNull();
		await waitFor(() => expect(screen.getByText("Security is outside your workspaces")).toBeTruthy());
	});

	it("opens the page for someone given Security", () => {
		mockPath.value = "/security/traces";
		render(
			<EnterpriseFeatureAccessProvider snapshot={snapshot({ workspaces: ["engineering", "security"] })}>
				<EnterpriseFeatureRouteGate>
					<p>page</p>
				</EnterpriseFeatureRouteGate>
			</EnterpriseFeatureAccessProvider>
		);
		expect(screen.getByText("page")).toBeTruthy();
	});
});
