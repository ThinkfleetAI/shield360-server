/**
 * @jest-environment jsdom
 *
 * Costs → Budgets: loading, forbidden, failed (with retry), empty for a
 * manager and for a reader, a measured budget with its progress, status and
 * forecast, one not measured yet, and no controls for a role without
 * budgets.manage.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import Budgets from "@/components/(playground)/costs/budgets";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();

type Reply = { status: number; body: unknown };
let routes: Record<string, Reply | (() => Reply)> = {};

const forecast = (point: number) => ({
	point,
	low: point - 100,
	high: point + 200,
	daily: [],
	method: {
		kind: "run_rate",
		historyDays: 28,
		dailyRate: 100,
		weekendFactor: 0.2,
		recentRate: 100,
		windowRate: 100,
		trendPerDay: null,
		remainingDays: 15,
		seatsRemaining: 300,
		history: "own",
	},
});

const PROJECT = {
	status: 200,
	body: {
		data: {
			periodKey: "2026-09",
			periodStart: "2026-09-01T00:00:00Z",
			periodEnd: "2026-10-01T00:00:00Z",
			timeZone: "UTC",
			spent: { charged: 1500, total: 1800 },
			forecast: { charged: forecast(3000), total: forecast(3600) },
		},
	},
};

const BUDGET = {
	id: "b1",
	name: "Engineering AI",
	scopeType: "tool",
	scopeValue: "Claude Code",
	scopeLabel: null,
	period: "monthly",
	amountUsd: 2000,
	basis: "charged",
	thresholds: [50, 80, 100],
	ownerUserId: "u1",
	ownerEmail: "owner@a.example",
	enabled: true,
	status: "at_risk",
	snapshot: {
		periodKey: "2026-09",
		periodStart: "2026-09-01T00:00:00Z",
		periodEnd: "2026-10-01T00:00:00Z",
		timeZone: "UTC",
		spent: 1500,
		amount: 2000,
		percent: 75,
		forecast: forecast(3000),
		approximate: false,
		measuredAt: "2026-09-16T00:00:00Z",
	},
	lastEvaluatedAt: "2026-09-16T00:00:00Z",
	lastError: null,
	createdAt: "2026-09-01T00:00:00Z",
	updatedAt: "2026-09-01T00:00:00Z",
};

const list = (canManage: boolean, budgets: unknown[]) => ({ status: 200, body: { data: { canManage, timeZone: "UTC", budgets } } });

beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getCurrentProject) return { id: "proj_a" };
		return "production";
	});
	routes = { "/api/budgets/forecast": PROJECT };
	global.fetch = jest.fn(async (url: string) => {
		const path = String(url).split("?")[0];
		const entry = routes[path];
		const reply = typeof entry === "function" ? entry() : entry || { status: 404, body: {} };
		return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as Response;
	}) as unknown as typeof fetch;
});

describe("Budgets", () => {
	it("shows a loading state first", () => {
		routes["/api/budgets"] = list(true, []);
		render(<Budgets />);
		expect(screen.getAllByText(m.ALERTS_LOADING).length).toBeGreaterThan(0);
	});

	it("says so when the role does not include budgets", async () => {
		routes["/api/budgets"] = { status: 403, body: { err: "Your role does not allow this: view budgets. Ask an administrator." } };
		render(<Budgets />);
		expect(await screen.findByText(/view budgets/)).toBeTruthy();
	});

	it("says it failed, and retries", async () => {
		let calls = 0;
		routes["/api/budgets"] = () => (++calls === 1 ? { status: 500, body: { err: m.BUDGET_REQUEST_FAILED } } : list(true, []));
		render(<Budgets />);
		fireEvent.click(await screen.findByText(m.ALERTS_RETRY));
		expect(await screen.findByText(m.BUDGETS_EMPTY)).toBeTruthy();
	});

	it("an empty list invites a manager to add one, and tells a reader none are set", async () => {
		routes["/api/budgets"] = list(true, []);
		const { unmount } = render(<Budgets />);
		expect(await screen.findByText(m.BUDGETS_EMPTY)).toBeTruthy();
		expect(screen.getByText(m.BUDGETS_NEW)).toBeTruthy();
		unmount();
		routes["/api/budgets"] = list(false, []);
		render(<Budgets />);
		expect(await screen.findByText(m.BUDGETS_EMPTY_READ_ONLY)).toBeTruthy();
		expect(screen.queryByText(m.BUDGETS_NEW)).toBeNull();
	});

	it("shows a budget's spend, forecast, status and owner, and the project's month with the method", async () => {
		routes["/api/budgets"] = list(true, [BUDGET]);
		render(<Budgets />);
		expect(await screen.findByText("Engineering AI")).toBeTruthy();
		expect(screen.getByText(m.BUDGETS_STATUS_AT_RISK)).toBeTruthy();
		expect(screen.getByText(m.BUDGETS_SPENT_OF("$1,500", "$2,000", 75))).toBeTruthy();
		expect(screen.getByText(m.BUDGETS_FORECAST_LINE("$3,000", "$2,900", "$3,200"))).toBeTruthy();
		expect(screen.getByText(/owner@a\.example/)).toBeTruthy();
		expect(screen.getByRole("img", { name: /Spent \$1,500/ })).toBeTruthy();
		expect(await screen.findByText(m.BUDGETS_PROJECT_FORECAST_TITLE)).toBeTruthy();
		expect(screen.getByText(m.BUDGETS_METHOD_WEEKEND(20))).toBeTruthy();
		expect(screen.getByText(m.BUDGETS_METHOD_SEATS("$300.00"))).toBeTruthy();
		expect(screen.getByText(m.BUDGETS_RECALCULATE)).toBeTruthy();
		expect(screen.getByLabelText(`${m.BUDGETS_EDIT} Engineering AI`)).toBeTruthy();
	});

	it("a reader sees budgets without any controls, and the zone in words", async () => {
		routes["/api/budgets"] = list(false, [BUDGET]);
		render(<Budgets />);
		expect(await screen.findByText("Engineering AI")).toBeTruthy();
		expect(screen.getByText(m.BUDGETS_READ_ONLY)).toBeTruthy();
		expect(screen.getByText(m.BUDGETS_ZONE("UTC"))).toBeTruthy();
		expect(screen.queryByText(m.BUDGETS_RECALCULATE)).toBeNull();
		expect(screen.queryByLabelText(`${m.BUDGETS_EDIT} Engineering AI`)).toBeNull();
	});

	it("a budget not measured yet says so instead of $0, and shows its error", async () => {
		routes["/api/budgets"] = list(true, [{ ...BUDGET, status: "no_data", snapshot: null, lastError: m.BUDGET_TEAM_UNAVAILABLE }]);
		render(<Budgets />);
		expect(await screen.findByText(m.BUDGETS_NOT_MEASURED)).toBeTruthy();
		expect(screen.getByText(m.BUDGET_TEAM_UNAVAILABLE)).toBeTruthy();
		expect(screen.queryByText(/\$0/)).toBeNull();
	});
});
