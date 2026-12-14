/**
 * @jest-environment jsdom
 *
 * Compliance → Risk register: loading, failed, empty, a register with its
 * tiles, heat map and rows, a risk's evidence in the drawer, and no controls
 * for a role without risk.manage.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
	useSearchParams: () => new URLSearchParams(),
	usePathname: () => "/compliance/risk-register",
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn(), loading: jest.fn() } }));

type Reply = { status: number; body: any };
let routes: Record<string, Reply> = {};
jest.mock("@/utils/api", () => ({
	getRequestHeaders: () => ({}),
	getData: jest.fn(async ({ url }: { url: string }) => {
		const reply = routes[String(url).split("?")[0]] || { status: 404, body: { err: "Not found" } };
		return reply.body;
	}),
}));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import RiskRegister from "@/components/(playground)/compliance/risk-register";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();

const risk = (patch: Record<string, unknown> = {}) => ({
	id: "risk00000001",
	title: "Sensitive data sent to AI through cursor",
	description: "",
	category: "data_leakage",
	likelihood: 5,
	impact: 5,
	score: 25,
	level: "critical",
	status: "open",
	treatment: null,
	treatmentPlan: "",
	owner: "",
	reviewDate: null,
	assetKeys: ["tool:cursor"],
	source: "sensitive_data",
	autoKey: "sensitive_data:cursor",
	evidence: { count: 30, unit: "events", first: "2026-09-20T00:00:00.000Z", last: "2026-09-29T00:00:00.000Z", people: 2, windowDays: 30, link: "/compliance/policies?tab=violations&category=sensitive_data", facts: { tool: "cursor", sent_anyway: 30 } },
	evidenceLastAt: "2026-09-29T00:00:00.000Z",
	acceptedByUserId: null,
	acceptedAt: null,
	acceptanceExpiresAt: null,
	acceptanceRationale: "",
	acceptanceLapsed: false,
	createdByUserId: null,
	updatedByUserId: null,
	createdAt: "2026-09-29T00:00:00.000Z",
	updatedAt: "2026-09-29T00:00:00.000Z",
	closedAt: null,
	...patch,
});

const register = (canManage: boolean, risks: ReturnType<typeof risk>[]) => {
	const grid = Array.from({ length: 5 }, () => [0, 0, 0, 0, 0]);
	for (const r of risks) grid[(r.likelihood as number) - 1][(r.impact as number) - 1] += 1;
	return {
		status: 200,
		body: {
			data: {
				generatedAt: "2026-09-30T00:00:00.000Z",
				summary: { total: risks.length, open: risks.length, treating: 0, accepted: 0, closed: 0, highOrCritical: risks.length, unowned: risks.length, overdueReview: 0, acceptanceExpiringSoon: 0, observed: risks.length },
				heatMap: grid,
				risks,
				owners: [],
				scoreThreshold: 70,
				canManage,
			},
		},
	};
};

beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getCurrentProject) return { id: "proj_a" };
		return "production";
	});
	routes = {};
});

describe("RiskRegister", () => {
	it("shows the register: tiles, heat map, rows, and a manager's controls", async () => {
		routes["/api/governance/risks"] = register(true, [risk()]);
		render(<RiskRegister />);
		expect(await screen.findByText("Sensitive data sent to AI through cursor")).toBeTruthy();
		expect(screen.getByText(m.RISK_TILE_HIGH)).toBeTruthy();
		expect(screen.getByRole("grid", { name: m.RISK_HEAT_TITLE })).toBeTruthy();
		expect(screen.getByLabelText(m.RISK_HEAT_CELL(5, 5, 1))).toBeTruthy();
		expect(screen.getByRole("button", { name: new RegExp(m.RISK_NEW) })).toBeTruthy();
		expect(screen.getByLabelText(m.RISK_THRESHOLD_LABEL)).toBeTruthy();
	});

	it("opens a risk with its evidence, linking within Security & Compliance", async () => {
		routes["/api/governance/risks"] = register(true, [risk()]);
		render(<RiskRegister />);
		fireEvent.click(await screen.findByRole("button", { name: "Sensitive data sent to AI through cursor" }));
		// SHIELD: three-pillar consolidation — violations are in the same workspace now (Security & Compliance).
		expect(await screen.findByText(m.RISK_EVIDENCE_LINK)).toBeTruthy();
		expect(screen.queryByText(m.CONTROLS_EVIDENCE_ELSEWHERE)).toBeNull();
		// SHIELD: the linked asset by name, with its key on hover only.
		expect(screen.getAllByText("Cursor · AI tool").length).toBeGreaterThan(0);
		expect(screen.queryByText("tool:cursor")).toBeNull();
		expect(screen.getAllByTitle("tool:cursor").length).toBeGreaterThan(0);
	});

	it("offers no controls to a role that may only read", async () => {
		routes["/api/governance/risks"] = register(false, [risk()]);
		render(<RiskRegister />);
		await screen.findByText("Sensitive data sent to AI through cursor");
		expect(screen.queryByRole("button", { name: new RegExp(m.RISK_NEW) })).toBeNull();
		expect(screen.getByText(m.RISK_THRESHOLD_READ(70))).toBeTruthy();
	});

	it("explains an empty register", async () => {
		routes["/api/governance/risks"] = register(false, []);
		render(<RiskRegister />);
		expect(await screen.findByText(m.RISK_EMPTY_TITLE)).toBeTruthy();
	});

	it("says when the register could not be loaded, with a retry", async () => {
		routes["/api/governance/risks"] = { status: 500, body: { err: "Something went wrong." } };
		render(<RiskRegister />);
		await waitFor(() => expect(screen.getByText("Something went wrong.")).toBeTruthy());
		expect(screen.getByRole("button", { name: m.INVENTORY_RETRY })).toBeTruthy();
	});
});
