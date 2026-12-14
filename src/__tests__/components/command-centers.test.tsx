/**
 * @jest-environment jsdom
 *
 * SHIELD: business command centers — the Finance and Compliance & Risk
 * homes. Every figure carries its label (billed or estimated, window, scope);
 * what needs attention offers its actions only to someone who may take them
 * (an Auditor sees none); a new account sees its setup steps; the loading and
 * error states show; and no link leaves the workspace.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn(() => undefined) }));
jest.mock("@/components/(playground)/feature-page-header", () => ({ __esModule: true, default: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (<div><h1>{title}</h1>{actions}</div>) }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => h ?? {} }));

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import FinanceCommandCenter, { FinanceCommandCenterView } from "@/components/(playground)/finance/command-center/finance-command-center";
import ComplianceCommandCenter, { ComplianceCommandCenterView } from "@/components/(playground)/compliance/command-center/compliance-command-center";
import * as m from "@/constants/messages/en";
import type { ComplianceCommandCenter as ComplianceData, FinanceCommandCenter as FinanceData } from "@/lib/platform/command-center/types";
import { workspaceOfRoute } from "@/lib/workspaces/routes";

const W = { start: "2026-11-01T00:00:00.000Z", end: "2026-11-17T12:00:00.000Z" };

const FINANCE: FinanceData = {
	generatedAt: W.end,
	currency: "USD",
	zone: "UTC",
	period: { key: "2026-11", start: W.start, end: W.end, monthEnd: "2026-12-01T00:00:00.000Z", daysElapsed: 17, daysInMonth: 30 },
	previousWindow: { start: "2026-10-15T12:00:00.000Z", end: W.start },
	ai: { total: { amount: 1000, basis: "mixed", window: W }, billed: 750, estimated: 250, billedShare: 0.75, previousTotal: 800, reconciles: true, vendors: [{ key: "openai", label: "openai", amount: 1000, trend: null, basis: "billed" }] },
	forecast: { amount: 1600, low: 1400, high: 1900, basis: "forecast", window: { start: W.start, end: "2026-12-01T00:00:00.000Z" } },
	budget: { id: "b1", name: "Project", scopeLabel: "", amount: 1500, spent: 900, forecast: 1600, percent: 60, status: "at_risk", basis: "total", thresholds: [80, 100], capped: false, rules: [], ownerEmail: null },
	cloud: { connected: true, total: { amount: 5000, basis: "billed", window: W }, ai: 600, infrastructure: 4400, providers: [], services: [{ key: "aws:EC2", label: "EC2", amount: 3000, ai: false }], daily: [] },
	code: { available: true, window: W, modelCalls: 75, compute: 300, computeMonthly: 1290, savings: { low: 15, high: 25 }, findings: 1, services: [] },
	projects: { available: false, reason: "no_permission", rows: [], total: 0, skipped: 0 },
	attention: {
		budgets: [{ id: "b1", name: "Project", scopeLabel: "", amount: 1500, spent: 900, forecast: 1600, percent: 60, status: "at_risk", basis: "total", thresholds: [80, 100], capped: false, rules: [], ownerEmail: null }],
		spikes: [{ key: "model:gpt-4o", dimension: "model", name: "gpt-4o", current: 300, previous: 40, ratio: 7.5 }],
		expected: 0,
		unowned: [{ kind: "department", value: "R&D", label: "R&D", amount: 200 }],
		unownedTotal: 400,
		unassignedSeats: 120,
		unapprovedTools: [{ name: "ChatGPT Plus", vendor: "openai", people: 2, value: 10 }],
	},
	drivers: { apps: [], models: [], teams: [] },
	costCentres: [{ id: "cc1", name: "Sales", code: "CC-1" }],
	budgets: { total: 1, atRisk: 1, over: 0 },
	setup: { spend: true, budget: true, cloud: true, costCentres: true, apps: true },
	can: { manageBudgets: true, manageCosts: true, markExpected: true, export: true },
	unavailable: [],
};

const COMPLIANCE: ComplianceData = {
	generatedAt: W.end,
	window: W,
	frameworks: [{ id: "iso_42001", name: "ISO/IEC 42001", readiness: 0.5, met: 2, gap: 1, noEvidence: 1, notApplicable: 0, day: "2026-11-16" }],
	posture: { highRisks: 1, activeHolds: 1, auditsDue: 1, overdueFindings: 1 },
	usage: { people: 4, tools: 2, agents: 1, apps: 1, models: 2, mcpServers: 1, top: [] },
	behavior: { dataBlocked: 3, dataRedacted: 2, dataWarned: 1, injectionBlocked: 4, policyViolations: 5, agentDenied7d: 6, blueprintDrift: 2 },
	access: { agents: 4, overPrivileged: 2, ownerless: 1, reviewOverdue: 1, pendingElevations: 2, newConnectors: [] },
	accounts: { total: 3, company: 1, personal: 1, otherOrg: 1, unknown: 0, riskPeople: 1, tools: [] },
	attention: {
		apps: [{ key: "tool:cursor", name: "Cursor", type: "tool", vendor: "anysphere", status: "not_approved", people: 3, isNew: true }],
		findings: [{ id: "f1", title: "Late one", severity: "high", owner: "", dueDate: "2026-11-01", overdue: true, framework: "iso_42001", status: "open" }],
		reviewDue: 0,
		audits: [{ id: "au1", title: "Q4 audit", framework: "iso_42001", frameworkName: "ISO/IEC 42001", plannedDate: "2026-12-01", status: "planned", gaps: 2, gapControls: ["A.2", "A.3"] }],
		risks: [],
		pendingRequests: 0,
	},
	holds: [{ id: "h1", name: "Matter A", reference: "LIT-1", createdAt: "2026-10-01T00:00:00.000Z", custodians: 1 }],
	setup: { inventory: true, frameworks: true, findings: true, audits: true },
	can: { decideApps: true, manageFindings: true, placeHold: true, releaseHold: true, exportEvidence: true, readOnly: false },
	unavailable: [],
};

const fetchMock = jest.fn();
beforeEach(() => {
	fetchMock.mockReset();
	(global as unknown as { fetch: unknown }).fetch = fetchMock;
});
const respond = (status: number, body: unknown) => fetchMock.mockResolvedValue({ ok: status < 400, status, json: async () => body });

describe("Finance command center", () => {
	it("labels every figure: billed and estimated, the forecast, the budget's basis, the comparison window", () => {
		render(<FinanceCommandCenterView data={FINANCE} refresh={jest.fn()} />);
		expect(screen.getAllByText("$1,000").length).toBeGreaterThan(0);
		expect(screen.getByText(m.CC_FIN_TILE_SPEND_CAPTION("$750.00", "$250.00"))).toBeTruthy();
		expect(screen.getByText(m.CC_FIN_TILE_FORECAST_CAPTION("$1,400", "$1,900"))).toBeTruthy();
		expect(screen.getByText(m.CC_FIN_TILE_BUDGET_CAPTION(60, m.CC_FIN_BUDGET_BASIS.total))).toBeTruthy();
		expect(screen.getByText(m.CC_FIN_Q_AI_CAPTION)).toBeTruthy();
		expect(screen.getByText(m.CC_FIN_Q_CLOUD_CAPTION)).toBeTruthy();
		expect(screen.getByText(m.CC_FIN_Q_PROJECTS_NO_PERMISSION)).toBeTruthy();
	});

	it("puts what needs attention first, with its actions", () => {
		render(<FinanceCommandCenterView data={FINANCE} refresh={jest.fn()} />);
		expect(screen.getByText(m.CC_FIN_ATTN_SPIKE(m.CC_FIN_SPIKE_DIMENSIONS.model, "gpt-4o"))).toBeTruthy();
		expect(screen.getByText(m.CC_FIN_ACT_EXPECTED)).toBeTruthy();
		expect(screen.getByText(m.CC_FIN_ACT_CAP)).toBeTruthy();
		expect(screen.getByText(m.CC_FIN_ACT_ASSIGN)).toBeTruthy();
		expect(screen.getByText(m.CC_FIN_ATTN_TOOL_DETAIL)).toBeTruthy();
	});

	it("marks a spike expected through its route and reloads", async () => {
		respond(200, { data: { created: true } });
		const refresh = jest.fn();
		render(<FinanceCommandCenterView data={FINANCE} refresh={refresh} />);
		await act(async () => {
			fireEvent.click(screen.getByText(m.CC_FIN_ACT_EXPECTED));
		});
		await waitFor(() => expect(refresh).toHaveBeenCalled());
		expect(fetchMock).toHaveBeenCalledWith("/api/finance/command-center/expected", expect.objectContaining({ method: "POST", body: JSON.stringify({ key: "model:gpt-4o" }) }));
	});

	it("caps a budget by adding a block rule at 100%", async () => {
		respond(200, { data: {} });
		render(<FinanceCommandCenterView data={FINANCE} refresh={jest.fn()} />);
		await act(async () => {
			fireEvent.click(screen.getByText(m.CC_FIN_ACT_CAP));
		});
		await waitFor(() => expect(fetchMock).toHaveBeenCalled());
		expect(fetchMock).toHaveBeenCalledWith("/api/budgets/b1", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ enforcement: { rules: [{ atPercent: 100, action: "block" }] } }) }));
	});

	it("offers no actions to someone who cannot change anything", () => {
		render(<FinanceCommandCenterView data={{ ...FINANCE, can: { manageBudgets: false, manageCosts: false, markExpected: false, export: true } }} refresh={jest.fn()} />);
		expect(screen.queryByText(m.CC_FIN_ACT_EXPECTED)).toBeNull();
		expect(screen.queryByText(m.CC_FIN_ACT_CAP)).toBeNull();
		expect(screen.getByText(m.CC_READ_ONLY_NOTE)).toBeTruthy();
	});

	it("shows a new account its setup steps and the all-clear", () => {
		const empty = { ...FINANCE, setup: { spend: false, budget: false, cloud: false, costCentres: false, apps: false }, attention: { ...FINANCE.attention, budgets: [], spikes: [], unowned: [], unassignedSeats: 0, unapprovedTools: [] } };
		render(<FinanceCommandCenterView data={empty} refresh={jest.fn()} />);
		expect(screen.getByText(m.CC_SETUP_TITLE)).toBeTruthy();
		expect(screen.getByText(m.CC_FIN_SETUP_BUDGET)).toBeTruthy();
		expect(screen.getByText(m.CC_ALL_CLEAR)).toBeTruthy();
	});

	it("shows loading, then the error with a retry", async () => {
		respond(500, { err: "boom" });
		render(<FinanceCommandCenter />);
		expect(screen.getByTestId("cc-loading")).toBeTruthy();
		await waitFor(() => expect(screen.getByText(m.CC_LOAD_FAILED)).toBeTruthy());
	});

	it("links only to Finance's own pages", () => {
		const { container } = render(<FinanceCommandCenterView data={FINANCE} refresh={jest.fn()} />);
		const hrefs = Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href") || "");
		expect(hrefs.length).toBeGreaterThan(3);
		for (const href of hrefs) expect([href, workspaceOfRoute(href)]).toEqual([href, "finance"]);
	});
});

describe("Compliance & Risk command center", () => {
	it("shows readiness, posture and the four questions, labelled", () => {
		render(<ComplianceCommandCenterView data={COMPLIANCE} refresh={jest.fn()} />);
		expect(screen.getByText(m.CC_CMP_TILE_READINESS_CAPTION("Nov 16"))).toBeTruthy();
		expect(screen.getByText(m.CC_CMP_Q_WHO_ANSWER(4))).toBeTruthy();
		expect(screen.getByText(m.CC_CMP_Q_DOING_ANSWER(9))).toBeTruthy();
		expect(screen.getByText(m.CC_CMP_Q_ACCESS_ANSWER(2))).toBeTruthy();
		expect(screen.getByText(m.CC_CMP_Q_ACCOUNTS_ANSWER(1))).toBeTruthy();
	});

	it("approves an AI app through the inventory route", async () => {
		respond(200, { data: {} });
		const refresh = jest.fn();
		render(<ComplianceCommandCenterView data={COMPLIANCE} refresh={refresh} />);
		await act(async () => {
			fireEvent.click(screen.getByText(m.CC_CMP_ACT_APPROVE));
		});
		await waitFor(() => expect(refresh).toHaveBeenCalled());
		expect(fetchMock).toHaveBeenCalledWith("/api/governance/inventory/asset", expect.objectContaining({ method: "PUT", body: JSON.stringify({ key: "tool:cursor", statusOverride: "exception" }) }));
	});

	it("requests evidence for an audit's gaps as a finding with an owner and a due date", async () => {
		respond(201, { data: {} });
		render(<ComplianceCommandCenterView data={COMPLIANCE} refresh={jest.fn()} />);
		fireEvent.click(screen.getAllByText(m.CC_CMP_ACT_REQUEST)[0]);
		await act(async () => {
			fireEvent.submit(screen.getByText(m.CC_CMP_ACT_OWNER).closest("form")!);
		});
		await waitFor(() => expect(fetchMock).toHaveBeenCalled());
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe("/api/governance/findings");
		expect(JSON.parse(init.body)).toEqual(expect.objectContaining({ framework: "iso_42001", controlIds: ["A.2", "A.3"], dueDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }));
	});

	it("shows an Auditor everything and no actions", () => {
		const auditor = { ...COMPLIANCE, holds: null, can: { decideApps: false, manageFindings: false, placeHold: false, releaseHold: false, exportEvidence: true, readOnly: true } };
		render(<ComplianceCommandCenterView data={auditor} refresh={jest.fn()} />);
		expect(screen.queryByText(m.CC_CMP_ACT_APPROVE)).toBeNull();
		expect(screen.queryByText(m.CC_CMP_ACT_REQUEST)).toBeNull();
		expect(screen.queryByText(m.CC_CMP_ACT_PLACE)).toBeNull();
		expect(screen.queryByText(m.CC_SETUP_TITLE)).toBeNull();
		expect(screen.getAllByText(m.CC_READ_ONLY_NOTE).length).toBeGreaterThan(0);
	});

	it("places and releases holds for someone who may", () => {
		render(<ComplianceCommandCenterView data={COMPLIANCE} refresh={jest.fn()} />);
		expect(screen.getByText("Matter A")).toBeTruthy();
		expect(screen.getByText(m.CC_CMP_ACT_RELEASE)).toBeTruthy();
		expect(screen.getByText(m.CC_CMP_ACT_PLACE)).toBeTruthy();
	});

	it("shows a new account its setup steps", () => {
		render(<ComplianceCommandCenterView data={{ ...COMPLIANCE, setup: { inventory: false, frameworks: false, findings: false, audits: false } }} refresh={jest.fn()} />);
		expect(screen.getByText(m.CC_CMP_SETUP_INVENTORY)).toBeTruthy();
	});

	it("loads its one endpoint", async () => {
		respond(200, { data: COMPLIANCE });
		render(<ComplianceCommandCenter />);
		await waitFor(() => expect(screen.getByText(m.CC_CMP_Q_WHO_ANSWER(4))).toBeTruthy());
		expect(fetchMock).toHaveBeenCalledWith("/api/compliance/command-center", expect.objectContaining({ method: "GET" }));
	});

	it("links only to Security & Compliance pages, or downloads", () => {
		const { container } = render(<ComplianceCommandCenterView data={COMPLIANCE} refresh={jest.fn()} />);
		const hrefs = Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href") || "");
		expect(hrefs.length).toBeGreaterThan(3);
		for (const href of hrefs) expect([href, workspaceOfRoute(href)]).toEqual([href, "security"]);
	});
});
